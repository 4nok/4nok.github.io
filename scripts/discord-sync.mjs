// 4NOK 디코 서버 명단을 읽어서 구글 시트(Apps Script)로 보냄 - GitHub Actions에서 매일 실행
// 필요한 저장소 Secrets: DISCORD_BOT_TOKEN (디코 봇 토큰), ADMIN_KEY (홈페이지 관리자 비밀번호)
const TOKEN = (process.env.DISCORD_BOT_TOKEN || '').trim();
const ADMIN_KEY = (process.env.ADMIN_KEY || '').trim();
const BACKEND = process.env.BACKEND_URL;
const API = 'https://discord.com/api/v10';
const headers = { Authorization: 'Bot ' + TOKEN, 'User-Agent': 'DiscordBot (https://4nok.github.io, 1.0)' };

async function dget(path) {
  for (let i = 0; i < 5; i++) {
    const res = await fetch(API + path, { headers });
    if (res.status === 429) {
      const j = await res.json().catch(() => ({}));
      await new Promise(r => setTimeout(r, (j.retry_after || 1) * 1000 + 200));
      continue;
    }
    if (!res.ok) throw new Error('Discord API ' + res.status + ': ' + (await res.text()));
    return res.json();
  }
  throw new Error('Discord API 요청 한도 초과');
}

if (!TOKEN || !ADMIN_KEY) {
  console.error('저장소 Secrets에 DISCORD_BOT_TOKEN, ADMIN_KEY 를 넣어주세요.');
  process.exit(1);
}

const guilds = await dget('/users/@me/guilds');
if (!guilds.length) throw new Error('봇이 들어간 디코 서버가 없습니다.');
const guild = guilds[0];

// 봇의 서버 닉네임을 '4NOK 안내봇'으로 맞춤 (다르면 변경)
const BOT_NICK = '4NOK 안내봇';
try {
  const meU = await dget('/users/@me');
  const meG = await dget('/guilds/' + guild.id + '/members/' + meU.id);
  if ((meG.nick || '') !== BOT_NICK) {
    const r = await fetch(API + '/guilds/' + guild.id + '/members/@me', { method: 'PATCH', headers: Object.assign({ 'Content-Type': 'application/json' }, headers), body: JSON.stringify({ nick: BOT_NICK }) });
    console.log('봇 닉네임 변경: ' + (meG.nick || meU.username) + ' → ' + BOT_NICK + ' (' + r.status + ')');
  }
} catch (e) { console.log('봇 닉네임 변경 실패: ' + e.message); }

// 서버 멤버의 표시 이름 (서버 닉네임 우선, 봇 제외)
const names = [];
const allMembers = [];
let after = '0';
for (let page = 0; page < 20; page++) {
  const list = await dget('/guilds/' + guild.id + '/members?limit=1000&after=' + after);
  for (const m of list) {
    if (m.user && m.user.bot) continue;
    allMembers.push(m);
    names.push(m.nick || (m.user && (m.user.global_name || m.user.username)) || '');
  }
  if (list.length < 1000) break;
  after = list[list.length - 1].user.id;
}
console.log('디코 서버: ' + guild.name + ' / 멤버 ' + names.length + '명');

// ── 손님 → 신입 자동 매칭 ──
// 디코 표시 이름이 시트 닉네임과 딱 맞지 않아도, 아래 중 하나가 한 명에게만 맞으면 같은 사람으로 봄
//  ① 디코 계정 이름(global_name / username)이 시트 닉네임과 같음
//  ④ 디코 계정 이름·표시 이름이 가입신청서의 '디스코드 아이디'와 같음 (시트 '디코아이디' 열)
//  ③ 디코 닉네임·계정 이름이 시트의 인게임 아이디와 같음 (예: 디코 'VSSMGS' = 아이디 VSSMGS → 브스스/89)
//  ② 디코 이름에 년생(숫자)이 없고, '/' 뒤 년생을 뺀 시트 이름이 한 명뿐이고 같음 (예: 디코 '멍게' = 시트 '멍게/90')
// 매칭되면 닉네임을 시트 기준(멍게_90)으로 바꾸고 티어·배치·대기 역할을 붙임
const normA = (s) => String(s || '').replace(/\[[^\]]*\]|\([^)]*\)/g, '').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
const stripYear = (k) => k.replace(/\d+$/, '');
const ALIAS = new Map();
try {
  const pre = JSON.parse(await (await fetch(BACKEND + '?t=' + Date.now(), { redirect: 'follow' })).text());
  const sheetNicks = (pre.data || []).map(r => String(r.nickname || '').trim()).filter(Boolean);
  const sheetKey = new Map();
  sheetNicks.forEach(n => { const k = normA(n); if (k) sheetKey.set(k, sheetKey.has(k) ? 'DUP' : n); });
  const byBase = new Map();
  sheetNicks.forEach(n => { const b = stripYear(normA(n)); if (b) byBase.set(b, byBase.has(b) ? 'DUP' : n); });
  const idKey = new Map(); // 인게임 아이디 → 시트 닉네임 (디코 이름을 게임 아이디로 쓰는 신입)
  (pre.data || []).forEach(r => { const k = normA(r.id), n = String(r.nickname || '').trim(); if (k && n) idKey.set(k, idKey.has(k) ? 'DUP' : n); });
  const dcKey = new Map(); // 가입신청서 '디스코드 아이디' → 시트 닉네임 (가장 확실한 연결)
  (pre.data || []).forEach(r => { if (r.idStatus === '아이디 없음') return; const k = normA(r.discordId), n = String(r.nickname || '').trim(); if (k && n) dcKey.set(k, dcKey.has(k) ? 'DUP' : n); }); // 아이디 오타 줄(중복 가입)은 제외
  const prevKey = new Map(); // 닉변신청서로 바뀐 과거 닉네임 → 현재 시트 닉네임
    (pre.data || []).forEach(r => (r.nickHist || []).forEach(h => {
      if (h.kind !== '닉네임') return;
      const k = normA(h.from), cur = String(r.nickname || '').trim();
      if (!k || !cur || sheetKey.has(k)) return;
      prevKey.set(k, prevKey.has(k) && prevKey.get(k) !== cur ? 'DUP' : cur);
    }));
    // [디코아이디] 자동 정정 (곰 12/28): 시트 닉네임과 디코 닉네임이 정확히 같은데 시트 디코아이디가 실제 디코 아이디(username)와 다르면 시트·가입신청서를 고침
    //  - 시트 닉네임이 겹치거나, 디코에서 같은 이름이 2명 이상이면 건너뜀
    //  - 시트에 적힌 값이 서버의 다른 멤버 아이디면(부캐 등) 건너뜀
    try {
      const want = new Map();
      (pre.data || []).forEach(r => { const n = String(r.nickname || '').trim(), k = normA(n); if (k) want.set(k, want.has(k) ? 'DUP' : { nick: n, cur: String(r.discordId || '').trim() }); });
      const dispCnt = new Map();
      allMembers.forEach(m => { const d = normA(m.nick || m.user.global_name || m.user.username); if (d) dispCnt.set(d, (dispCnt.get(d) || 0) + 1); });
      const userSet = new Set(allMembers.map(m => String(m.user.username || '').toLowerCase()));
      const fix = [];
      for (const m of allMembers) {
        const disp = normA(m.nick || m.user.global_name || m.user.username);
        const w = want.get(disp);
        if (!w || w === 'DUP' || dispCnt.get(disp) !== 1) continue;
        const un = String(m.user.username || '').trim();
        if (!un || w.cur.toLowerCase() === un.toLowerCase()) continue;
        if (w.cur && userSet.has(w.cur.toLowerCase())) { console.log('[디코아이디] 건너뜀: ' + w.nick + ' (시트 ' + w.cur + '도 서버 멤버)'); continue; }
        fix.push({ nick: w.nick, id: un });
      }
      if (fix.length) {
        const fr = await fetch(BACKEND, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'dcIdFix', adminKey: ADMIN_KEY, list: fix }), redirect: 'follow' });
        const fo = JSON.parse(await fr.text());
        if (fo.status === 'success') console.log('[디코아이디] 시트 정정 ' + fo.changed.length + '명' + (fo.changed.length ? ': ' + fo.changed.join(', ') : ''));
        else console.log('[디코아이디] 정정 실패: ' + (fo.message || ''));
      } else console.log('[디코아이디] 정정할 사람 없음');
    } catch (e) { console.log('[디코아이디] 정정 오류: ' + e); }
    const dispKeys = new Set(allMembers.map(m => normA(m.nick || m.user.global_name || m.user.username)));
  const cand = new Map(); // 시트 닉네임 → 후보 디코 멤버들
  for (const m of allMembers) {
    const disp = normA(m.nick || m.user.global_name || m.user.username);
    if (!disp || sheetKey.has(disp)) continue; // 이미 정확히 맞음
    let hit = null;
    const pv = prevKey.get(disp); // 디코에 아직 과거 닉네임이 남아 있는 닉변자
      if (pv && pv !== 'DUP' && !dispKeys.has(normA(pv))) hit = pv;
      if (!hit) for (const alt of [m.user.global_name, m.user.username]) {
      const k = normA(alt);
      const n = sheetKey.get(k);
      if (k && n && n !== 'DUP' && !dispKeys.has(k)) { hit = n; break; }
    }
    if (!hit) for (const alt of [m.user.username, m.user.global_name, m.nick]) { // ④ 가입신청서에 적은 디스코드 아이디
      const k = normA(alt);
      const n = k ? dcKey.get(k) : null;
      if (n && n !== 'DUP' && !dispKeys.has(normA(n))) { hit = n; break; }
    }
    if (!hit) for (const alt of [m.nick, m.user.global_name, m.user.username]) { // ③ 디코 이름 = 인게임 아이디
      const k = normA(alt);
      const n = k ? idKey.get(k) : null;
      if (n && n !== 'DUP' && !dispKeys.has(normA(n))) { hit = n; break; }
    }
    if (!hit && !/\d/.test(disp)) {
      const n = byBase.get(disp);
      if (n && n !== 'DUP' && !dispKeys.has(normA(n))) hit = n;
    }
    if (hit) { if (!cand.has(hit)) cand.set(hit, []); cand.get(hit).push(m.user.id); }
  }
  for (const [n, ids] of cand) if (ids.length === 1) ALIAS.set(ids[0], n);
  if (ALIAS.size) console.log('손님→클랜원 자동 매칭 ' + ALIAS.size + '명: ' + [...ALIAS.values()].join(', '));
  for (const n of ALIAS.values()) names.push(n); // 시트 '디코' 열 O 표시
  // 곰 12/24: 가입신청서 디코아이디로 못 찾은 사람 → 서버에 비슷한 계정이 있는지 진단 로그
  try {
    const matchedNicks = new Set([...ALIAS.values()].map(normA));
    for (const m of allMembers) matchedNicks.add(normA(m.nick || m.user.global_name || m.user.username));
    for (const r of (pre.data || [])) {
      const want = normA(r.discordId); if (!want || matchedNicks.has(normA(r.nickname))) continue;
      const near = allMembers.filter(m => [m.user.username, m.user.global_name, m.nick].some(x => { const k = normA(x); return k && (k === want || k.includes(want) || want.includes(k) && k.length >= 3); }));
      console.log('[디코진단] ' + r.nickname + ' (가입신청서 디코아이디 ' + r.discordId + ') → 서버 후보 ' + (near.length ? near.map(m => '@' + m.user.username + ' / ' + (m.user.global_name || '-') + ' / ' + (m.nick || '-')).join(' ; ') : '없음 (서버 미입장 또는 아이디 다름)'));
    }
  } catch (e) { console.log('[디코진단] 오류 ' + e.message); }
} catch (e) { console.log('자동 매칭 실패: ' + e.message); }
const dispOf = (m) => ALIAS.has(m.user.id) ? ALIAS.get(m.user.id).replace(/\//g, '_') : (m.nick || m.user.global_name || m.user.username || '');

// 구글 시트로 전송 (시트의 '디코' 열에 O / X 기록)
const res = await fetch(BACKEND, {
  method: 'POST',
  headers: { 'Content-Type': 'text/plain;charset=utf-8' },
  body: JSON.stringify({ action: 'discordSync', adminKey: ADMIN_KEY, names }),
  redirect: 'follow'
});
const text = await res.text();
let out;
try { out = JSON.parse(text); } catch (e) { throw new Error('시트 응답 오류: ' + text.slice(0, 300)); }
if (out.status !== 'success') throw new Error('시트 기록 실패: ' + (out.message || text));
console.log('시트 반영 완료: 디코에서 찾은 클랜원 ' + out.matched + '명');
if (out.discordOnly && out.discordOnly.length) console.log('디코에만 있고 시트에 없는 닉네임: ' + out.discordOnly.join(', '));

// ── 디코 활동(채팅) 기록 (곰 결정 12/20) ──
// 최근 16일 채팅 작성자와 디코↔클랜원 연결을 시트 '_디코활동'으로 보냄 (음성방은 discord-voice.yml이 30분마다 기록)
// → 채팅·음성 둘 다 2주 넘게 없으면 강퇴 후보 '디코 2주 미활동' + 디코 [대기]
try {
  const SINCE = Date.now() - 16 * 86400000;
  const tsOf = (id) => Number((BigInt(id) >> 22n) + 1420070400000n);
  const chans = await dget('/guilds/' + guild.id + '/channels');
  let threads = [];
  try { threads = (await dget('/guilds/' + guild.id + '/threads/active')).threads || []; } catch (e) {}
  const chat = {};
  let read = 0, msgs = 0;
  const noAccess = [];
  for (const c of chans.concat(threads)) {
    if (![0, 2, 5, 10, 11, 12, 13].includes(c.type) || !c.last_message_id || tsOf(c.last_message_id) < SINCE) continue;
    try {
      let before = '';
      for (let page = 0; page < 40; page++) {
        const list = await dget('/channels/' + c.id + '/messages?limit=100' + (before ? '&before=' + before : ''));
        let stop = list.length < 100;
        for (const m of list) {
          const t = Date.parse(m.timestamp);
          if (t < SINCE) { stop = true; break; }
          msgs++;
          if (!m.author || m.author.bot || m.webhook_id) continue;
          const iso = new Date(t).toISOString();
          if (!chat[m.author.id] || chat[m.author.id] < iso) chat[m.author.id] = iso;
        }
        if (stop || !list.length) break;
        before = list[list.length - 1].id;
      }
      read++;
    } catch (e) { noAccess.push(c.name); }
  }
  // 디코 멤버 ↔ 시트 클랜원 연결 (닉네임 기준, 같은 닉네임이 2명 이상이면 연결 안 함 → 판정 안 함)
  const pre2 = JSON.parse(await (await fetch(BACKEND + '?t=' + Date.now(), { redirect: 'follow' })).text());
  const idByKey = new Map();
  for (const r of pre2.data || []) { const k = normA(r.nickname); if (k && r.id) idByKey.set(k, idByKey.has(k) ? 'DUP' : r.id); }
  const link = {};
  for (const m of allMembers) {
    const disp = dispOf(m);
    const id = idByKey.get(normA(disp));
    if (id && id !== 'DUP') link[m.user.id] = [disp, id];
  }
  const ar = await fetch(BACKEND, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'dcActivity', adminKey: ADMIN_KEY, chat, link }),
    redirect: 'follow'
  });
  const aj = JSON.parse(await ar.text());
  console.log('[디코활동] 채널 ' + read + '개 · 채팅 ' + msgs + '개 · 작성자 ' + Object.keys(chat).length + '명 · 클랜원 연결 ' + Object.keys(link).length + '명 → 시트 ' + (aj.status === 'success' ? '기록 (음성 기록 시작 ' + (aj.trackStart || '아직') + ')' : '실패 ' + aj.message));
  if (noAccess.length) console.log('[디코활동] 봇이 못 읽는 채널: ' + noAccess.join(', '));
} catch (e) { console.log('[디코활동] 실패: ' + e.message); }

// ==========================================
// 사녹티어를 디코 닉네임 앞에 붙이기  예) [ 1서 ] 희운/97 · [ 8브 ] 마요/96
//  1서 서바이버 · 2마 마스터 · 3다 다이아몬드 · 4크 크리스탈 · 5플 플래티넘 · 6골 골드 · 7실 실버 · 8브 브론즈
//  배치(100판 미만)·손님·대기는 닉네임을 건드리지 않음
//  시트 닉네임(E열)과 디코 닉네임이 정확히 같은 사람만 변경 (봇보다 높은 역할 / 서버 주인은 디코 규칙상 변경 불가)
// ==========================================
// ─────────────────────────────────────────────
// 클랜원 분류 (홈페이지·시트 규칙과 같게)
// - 티어: 사녹티어가 있는 클랜원 (서바이버~브론즈)
// - 배치: 클랜원인데 아직 100판이 안 된 사람
// - 대기: 시트 B열이 '대기'이거나 강퇴 기준에 해당하는 사람
//         (인게임 클랜 탈퇴 / PUBG 아이디 없음 / 2주 이상 미접속 / 디코 2주 미활동, 가입 2주 이내는 접속·디코 기준 제외)
// - 손님: 시트 B열이 '손님'이거나, 시트에 없고 디코에만 있는 사람
// - 일반: 시트 B열이 '일반' (가입신청서 '2. 일반즐겜 신청') → [9일반], '일반' 역할(빡겜방 불가). 강퇴 기준에 걸리면 대기
// ─────────────────────────────────────────────
const TIER_CODE = { '서바이버': '1서', '마스터': '2마', '다이아몬드': '3다', '크리스탈': '4크', '플래티넘': '5플', '골드': '6골', '실버': '7실', '브론즈': '8브' };
const KICK_DAYS = 14;
const daysSince = (d) => {
  if (!d) return null;
  const t = Date.parse(String(d).slice(0, 10) + 'T00:00:00+09:00');
  return isNaN(t) ? null : Math.floor((Date.now() - t) / 86400000);
};
// 곰 결정(12/21): 2녹은 인게임 인원이 80명이 될 때까지 강퇴 후보·대기에서 제외 (인원 모으는 중)
const TWO_NOK_HOLD = 80;
function twoNokHold(r, clans) {
  const c2 = (clans || []).find(c => c.label === '2녹');
  return !!(c2 && r.ingame === c2.name && (Number(c2.memberCount) || 0) < TWO_NOK_HOLD);
}
function kickReasons(r, clans) {
  const cell = String(r.tier ?? '').trim();
  if (cell === '손님') return [];
  if (twoNokHold(r, clans)) return [];
  const out = [];
  const list = clans || [];
  if (list.length && r.ingame) {
    const ours = list.some(c => c.name === r.ingame);
    if (cell === '대기' && ours) out.push('인게임 미추방');
    if (cell !== '대기' && !ours) {
      // 가입 7일 이내 신입은 인게임 가입 대기 중으로 보고 대기 처리하지 않음 (7일이 지나도 미가입이면 정리 대상)
      const jd = daysSince(r.joinDate);
      if (jd === null || jd >= 7) out.push(jd !== null && jd < KICK_DAYS ? '신입 1주 인게임 미가입' : '인게임 탈퇴');
    }
  }
  if (r.idStatus === '아이디 없음') { out.push('아이디 없음'); return out; }
  const isNew = (daysSince(r.joinDate) ?? 999) < KICK_DAYS;
  const days = daysSince(r.lastLogin);
  if (!isNew && (days === null || days >= KICK_DAYS)) out.push('2주 미접속');
  // 곰 결정(12/20): 디코 채팅·음성 둘 다 2주 넘게 없음 (시트가 판정, 음성 기록 2주 쌓인 뒤부터)
  if (!isNew && r.dcIdle && String(r.discord || '').trim() === 'O') out.push('디코 2주 미활동');
  // '2주 동반 0판'은 강퇴 기준이 아님 → 디코 [대기]에 쓰지 않음 (운영자 확인 보드의 동반 독려 대상으로만 봄)
  return out;
}
function targetOf(r, clans) {
  const tierName = String(r.sanhokTier || '').split(' ')[0];
  const cell = String(r.tier ?? '').trim();
  if (cell === '손님' || tierName === '손님') return { code: '손님', role: '손님' };
  if (cell === '일반' && kickReasons(r, clans).length) return { code: '대기', role: '대기' };
  if (cell === '일반') return { code: '9일반', role: '일반' }; // 일반즐겜: 티어 없음, 빡겜방 불가
  if (cell === '대기' || tierName === '대기' || kickReasons(r, clans).length) return { code: '대기', role: '대기' };
  if (TIER_CODE[tierName]) return { code: TIER_CODE[tierName], role: tierName };
  if (cell === '배치' || tierName === '배치') return { code: '9배치', role: '배치' }; // 닉네임 표시: [1서]~[8브] → [9배치] → [대기] → [손님]
  return { code: '', role: '' };
}

if ((process.env.RENAME_NICKS || 'on') !== 'off') {
  const TIER_NO = { '서바이버': '1서', '마스터': '2마', '다이아몬드': '3다', '크리스탈': '4크', '플래티넘': '5플', '골드': '6골', '실버': '7실', '브론즈': '8브' };
  const norm = (s) => String(s || '').replace(/\[[^\]]*\]|\([^)]*\)/g, '').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
  const PREFIX = /^\s*(?:\[[^\]]*\]\s*)+/; // 맨 앞의 [ 2군 ], [ 1군_A ], [ 3 ] 같은 대괄호 표시를 떼고 새 번호로 교체

  const sheetRes = await fetch(BACKEND + '?t=' + Date.now(), { redirect: 'follow' });
  const sheet = JSON.parse(await sheetRes.text());
  const rows = (sheet && sheet.data) || [];
  if (!rows.some(r => r.sanhokTier)) {
    console.log('시트에 사녹티어가 아직 없어 닉네임 변경을 건너뜁니다.');
  } else {
    const TREES = /[\u{1F333}\u{1F384}\u{1F332}\u{1F334}\u{1F331}\u{1FAB4}\u{1F38B}\u{1F33F}]\uFE0F?/gu; // 나무 이모지 🌳🎄🌲🌴🌱🪴🎋🌿
    const byNick = new Map();
    const aimByNick = new Map();
    // 교관 (곰 12/22): 디코 닉네임 끝에 ⛑️ — 파고·고기·비니 (설 제외 12/23)
    const INSTRUCTOR_IDS = new Set(['4nok_pago', '4nok_9o9i-__-', '4nok_vinee']);
    const INSTRUCTOR_MARK = '\u26D1\uFE0F';
    const instByNick = new Map();
    const dcIdByKey = new Map(); // 곰 12/23: 같은 닉네임 디코 계정이 여럿이면 가입신청서 '디코아이디'와 맞는 계정만 클랜원
    const normU = (s) => String(s || '').trim().toLowerCase().replace(/^@/, '');
      const prevByKey = new Map(), oldByKey = new Map(); // 닉변 30일 (과거닉) 표시용 // 에임스코어 기준 [AIM] (C열 55↑ + E열 40↑)
    for (const r of rows) {
      const key = norm(r.nickname);
      if (!key) continue;
      const t0 = targetOf(r, sheet.clans).code;
            const no = t0; // 브리핑 등급은 닉네임에 붙이지 않음 (티어만)
      byNick.set(key, byNick.has(key) ? 'DUP' : no);
        prevByKey.set(key, (r.prevNick && !earlyNickChange(r)) ? String(r.prevNick).split('/')[0].replace(/[_\s]*\d+$/, '').trim() : ''); // 과거닉은 년생 빼고 닉만 · 가입 1달 안 닉변은 표시 안 함 (곰 12/23)
        oldByKey.set(key, new Set((r.nickHist || []).filter(h => h.kind === '닉네임').flatMap(h => [norm(h.from), norm(String(h.from).split('/')[0].replace(/[_\s]*\d+$/, ''))])));
      aimByNick.set(key, !!r.aim); // 같은 닉네임이 2명 이상이면 건너뜀
      instByNick.set(key, INSTRUCTOR_IDS.has(String(r.id || '').trim().toLowerCase()));
      if (r.discordId) dcIdByKey.set(key, normU(r.discordId));
    }

    async function dpatch(path, body) {
      for (let i = 0; i < 5; i++) {
        const res = await fetch(API + path, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (res.status === 429) {
          const j = await res.json().catch(() => ({}));
          await new Promise(r => setTimeout(r, (j.retry_after || 1) * 1000 + 200));
          continue;
        }
        return res;
      }
      throw new Error('Discord API 요청 한도 초과');
    }

    const gInfo = await dget('/guilds/' + guild.id);
    const meUser = await dget('/users/@me');
    const meM = await dget('/guilds/' + guild.id + '/members/' + meUser.id);
    const topRole = (ids) => ids.map(id => gInfo.roles.find(x => x.id === id)).filter(Boolean).sort((a, b) => b.position - a.position)[0];
    const botTopRole = topRole(meM.roles);
    console.log('봇 최고 역할: ' + (botTopRole ? botTopRole.name + ' (위치 ' + botTopRole.position + ')' : '없음'));
    const STAFF_IDS = new Set(gInfo.roles.filter(x => x.name === '관리자' || x.name === '디코관리자').map(x => x.id));
    const dcCount = new Map(); // 같은 닉네임 디코 계정 수
    for (const m of allMembers) { const k = norm(dispOf(m)); if (k) dcCount.set(k, (dcCount.get(k) || 0) + 1); }
    let changed = 0, same = 0, denied = 0;
    const deniedNames = [];
    for (const m of allMembers) {
      const display = dispOf(m);
      const key = norm(display);
      let no = byNick.has(key) ? byNick.get(key) : '';
      if (!byNick.has(key) && !m.roles.some(id => STAFF_IDS.has(id))) no = '손님'; // 시트에 없고 디코에만 있는 사람 = 손님
      if (no && no !== 'DUP' && no !== '손님' && (dcCount.get(key) || 0) > 1 && dcIdByKey.get(key) && normU(m.user.username) !== dcIdByKey.get(key)) {
        console.log('같은 닉네임 다른 계정 → 손님: ' + display + ' (@' + m.user.username + ', 가입신청서 디코아이디 ' + dcIdByKey.get(key) + ')');
        no = m.roles.some(id => STAFF_IDS.has(id)) ? '' : '손님';
      }
      let next;
      if (no && no !== 'DUP') {
        // 클랜원: [ 티어 ] + 이름 (나무 이모지·기존 [AIM] 제거) — [AIM] 표시는 폐지 (곰 12/22, 시트 기록은 유지)
        const head = '[' + no + '] '; // 대괄호 안 공백 없음
        const tail = instByNick.get(key) ? ' ' + INSTRUCTOR_MARK : ''; // 교관 ⛑️
        let base = display.replace(PREFIX, '').replace(TREES, '').replace(/\[\s*AIM\s*\]/gi, '').replace(/\u26D1\uFE0F?/gu, '').replace(/\s{2,}/g, ' ').trim();
        const olds = oldByKey.get(key);
        base = base.replace(/\s*\(([^)]*)\)\s*$/, (s0, inner) => (olds && olds.has(norm(inner))) ? '' : s0).trim(); // 지난 (과거닉) 표시 떼기
        const pvTag = prevByKey.get(key) ? ' (' + prevByKey.get(key) + ')' : ''; // 닉변 후 30일은 (과거닉)
        if ((head + base + pvTag + tail).length > 32) base = base.slice(0, Math.max(1, 32 - head.length - pvTag.length - tail.length)).trim();
        next = head + base + pvTag + tail;
      } else {
        // 손님·중복 닉네임 등: 나무 이모지만 정리
        if (!TREES.test(display)) continue;
        TREES.lastIndex = 0;
        next = display.replace(TREES, '').replace(/\s{2,}/g, ' ').trim();
        if (!next) continue;
      }
      TREES.lastIndex = 0;
      if (next === display) { same++; continue; }
      const res = await dpatch('/guilds/' + guild.id + '/members/' + m.user.id, { nick: next });
      if (res.ok) { changed++; console.log('닉네임 변경: ' + display + ' → ' + next); }
      else {
        denied++;
        const tr = topRole(m.roles);
        deniedNames.push(display + ' (' + res.status + (m.user.id === gInfo.owner_id ? ', 서버 주인' : tr ? ', 최고 역할 ' + tr.name + ' 위치 ' + tr.position : '') + ')');
      }
      await new Promise(r => setTimeout(r, 300));
    }
    console.log('닉네임 변경 ' + changed + '명 / 이미 최신 ' + same + '명 / 변경 불가 ' + denied + '명');
    if (deniedNames.length) console.log('변경 불가(봇 권한·역할 순서·서버 주인): ' + deniedNames.join(', '));
  }
}

// ─────────────────────────────────────────────
// 사녹티어 디코 역할
// - 서바이버~브론즈 8개 역할(아이콘: scripts/tier-icons.json)과 '대기' 역할이 없으면 만듦
// - 채널 권한: 8티어 모두 기존 '3군'과 같게, '대기'는 기존 '4군'과 같게 복사 (처음 만들 때 한 번)
// - '군 배정 대기' 역할은 이름만 '배치'로 변경
// - 시트에서 찾은 클랜원에게 맞는 역할 1개만 붙이고, 1~4군·다른 티어 역할은 뺌 (역할 자체는 지우지 않음)
// - 손님·시트에 없는 사람·중복 닉네임은 건드리지 않음
// ─────────────────────────────────────────────
if ((process.env.SYNC_ROLES || 'on') !== 'off') {
  try {
    const fs = await import('node:fs');
    const ICONS = JSON.parse(fs.readFileSync(new URL('./tier-icons.json', import.meta.url), 'utf8'));
    const TIERS = [
      { no: '1서', name: '서바이버', key: 'survivor', color: 0xf55c28 },
      { no: '2마', name: '마스터', key: 'master', color: 0xd62e7b },
      { no: '3다', name: '다이아몬드', key: 'diamond', color: 0x458ee8 },
      { no: '4크', name: '크리스탈', key: 'crystal', color: 0x8a6fe6 },
      { no: '5플', name: '플래티넘', key: 'platinum', color: 0x16c4b8 },
      { no: '6골', name: '골드', key: 'gold', color: 0xf6b20a },
      { no: '7실', name: '실버', key: 'silver', color: 0x8b96a4 },
      { no: '8브', name: '브론즈', key: 'bronze', color: 0xc9773c }
    ];
    // 디코 역할 이름은 '1.서바이버' ~ '8.브론즈' (운영진이 정한 이름)
    for (const [i, t] of TIERS.entries()) { t.plain = t.name; t.name = (i + 1) + '.' + t.plain; }
    const ROLE_OF = Object.fromEntries(TIERS.map(t => [t.plain, t.name]));
    const OLD_NAMES = ['1군', '2군', '3군', '4군'];

    async function dreq(method, path, body) {
      for (let i = 0; i < 6; i++) {
        const res = await fetch(API + path, { method, headers: { ...headers, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
        if (res.status === 429) {
          const j = await res.json().catch(() => ({}));
          await new Promise(r => setTimeout(r, (j.retry_after || 1) * 1000 + 300));
          continue;
        }
        return res;
      }
      throw new Error('Discord API 요청 한도 초과');
    }
    const loadRoles = async () => (await dget('/guilds/' + guild.id)).roles;

    let roles = await loadRoles();
    const byName = (n) => roles.find(x => x.name === n);
    const chans = await dget('/guilds/' + guild.id + '/channels');
    const copyOverwrites = async (fromId, toId) => {
      let n = 0;
      for (const c of chans) {
        const o = (c.permission_overwrites || []).find(x => x.type === 0 && x.id === fromId);
        if (!o) continue;
        await dreq('PUT', '/channels/' + c.id + '/permissions/' + toId, { type: 0, allow: o.allow, deny: o.deny });
        n++;
      }
      return n;
    };
    const createRole = async (name, color, icon, template) => {
      const body = { name, color, hoist: template ? template.hoist : true, mentionable: false, permissions: template ? template.permissions : '0' };
      let res = await dreq('POST', '/guilds/' + guild.id + '/roles', icon ? { ...body, icon } : body);
      if (!res.ok && icon) res = await dreq('POST', '/guilds/' + guild.id + '/roles', body); // 아이콘이 거부되면 아이콘 없이
      if (!res.ok) throw new Error(name + ' 역할 생성 실패 ' + res.status + ' ' + (await res.text()));
      const role = await res.json();
      const n = template ? await copyOverwrites(template.id, role.id) : 0;
      console.log('[역할] 새로 만듦: ' + name + (icon ? ' (아이콘)' : '') + ' / 채널 권한 ' + n + '개 복사');
      return role;
    };

    // 1) 역할 준비
    const t3 = byName('3군'), t4 = byName('4군');
    let created = false;
    for (const t of TIERS) {
      const ex = byName(t.name);
      if (!ex) { await createRole(t.name, t.color, ICONS[t.key], t3); created = true; }
      else {
        const patch = {};
        if (!ex.icon && ICONS[t.key]) patch.icon = ICONS[t.key];
        if (ex.color !== t.color) patch.color = t.color; // 티어 색상 맞추기
        if (Object.keys(patch).length) { const res = await dreq('PATCH', '/guilds/' + guild.id + '/roles/' + ex.id, patch); console.log('[역할] ' + t.name + ' 수정(' + Object.keys(patch).join(',') + ') ' + (res.ok ? '완료' : '실패 ' + res.status)); }
      }
    }
    if (!byName('배치') && byName('군 배정 대기')) {
      const res = await dreq('PATCH', '/guilds/' + guild.id + '/roles/' + byName('군 배정 대기').id, { name: '배치' });
      console.log('[역할] 이름 변경: 군 배정 대기 → 배치 ' + (res.ok ? '완료' : '실패 ' + res.status));
      created = true;
    }
    if (!byName('대기')) { await createRole('대기', 0x95a5a6, null, t4); created = true; }
    if (!byName('일반')) { await createRole('일반', 0x7f8c8d, null, byName('배치') || t4); } // 일반즐겜: 배치와 같은 채널 권한에서 시작
    roles = await loadRoles();
    // 일반즐겜 역할은 이름에 '빡겜'(예전 '경쟁')이 들어간 채널·카테고리를 못 보고 못 들어가게 (매번 확인)
    {
      const ir = byName('일반');
      const comp = chans.filter(c => /빡겜|경쟁/.test(c.name || ''));
      if (ir) for (const c of comp) {
        const BLOCK = 1024n | 1048576n; // 채널 보기 · 음성 연결
        const o = (c.permission_overwrites || []).find(x => x.type === 0 && x.id === ir.id);
        const allow = BigInt(o ? o.allow : '0') & ~BLOCK, deny = BigInt(o ? o.deny : '0') | BLOCK;
        if (o && BigInt(o.allow) === allow && BigInt(o.deny) === deny) continue;
        const res = await dreq('PUT', '/channels/' + c.id + '/permissions/' + ir.id, { type: 0, allow: String(allow), deny: String(deny) });
        console.log('[일반] 빡겜방 막음: ' + c.name + ' ' + (res.ok ? '완료' : '실패 ' + res.status));
      }
      console.log('[일반] 이름에 \'빡겜\'이 들어간 채널: ' + (comp.map(c => c.name).join(', ') || '없음 (빡겜방 이름 확인 필요)'));
    }

    // 2) 순서: 새 역할을 기존 1군 바로 위에 서바이버 → 브론즈 → 배치 → 대기 순으로 정렬
    if (created) {
      const me = await dget('/users/@me');
      const meMember = await dget('/guilds/' + guild.id + '/members/' + me.id);
      const botTop = Math.max(0, ...meMember.roles.map(id => (roles.find(x => x.id === id) || {}).position || 0));
      const newNames = [...TIERS.map(t => t.name), '배치', '대기'];
      const below = roles.filter(x => x.id !== guild.id && x.position < botTop).sort((a, b) => b.position - a.position);
      const rest = below.filter(x => !newNames.includes(x.name));
      const news = newNames.map(n => byName(n)).filter(Boolean);
      let at = rest.findIndex(x => x.name === '1군');
      if (at < 0) at = rest.findIndex(x => x.name === '손님');
      if (at < 0) at = 0;
      const ordered = [...rest.slice(0, at), ...news, ...rest.slice(at)];
      const top = Math.max(...below.map(x => x.position));
      const payload = ordered.map((x, i) => ({ id: x.id, position: top - i })).filter(p => p.position >= 1);
      const res = await dreq('PATCH', '/guilds/' + guild.id + '/roles', payload);
      console.log('[역할] 순서 정리 ' + (res.ok ? '완료' : '실패 ' + res.status + ' ' + (await res.text())));
      roles = await loadRoles();
    }

    // 3) 클랜원 역할 붙이기
    const norm2 = (s) => String(s || '').replace(/\[[^\]]*\]|\([^)]*\)/g, '').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
    const NO_TO_NAME = Object.fromEntries(TIERS.map(t => [t.name, t.name]));
    const sheetRes2 = await fetch(BACKEND + '?t=' + Date.now(), { redirect: 'follow' });
    const sheet2 = JSON.parse(await sheetRes2.text());
    const rows2 = sheet2.data || [];
    const want = new Map();
    for (const r of rows2) {
      const key = norm2(r.nickname);
      if (!key) continue;
      const target = targetOf(r, sheet2.clans).role;
      want.set(key, want.has(key) ? 'DUP' : target);
    }
    const managed = new Set([...TIERS.map(t => t.name), ...TIERS.map(t => t.plain), '배치', '대기', '손님', '일반', ...OLD_NAMES].map(n => (byName(n) || {}).id).filter(Boolean));
    const STAFF = new Set(['관리자', '디코관리자'].map(n => (byName(n) || {}).id).filter(Boolean));
    const counts = {};
    const newGuests = [];
    let added = 0, removed = 0, ok = 0, fail = 0;
    const failNames = [];
    const done = new Set();
    for (const m of allMembers) {
      const display = dispOf(m);
      let target = want.get(norm2(display));
      if (target === 'DUP') continue;
      if (target === undefined) {
        if (m.roles.some(id => STAFF.has(id))) continue; // 운영진 역할이 있는 사람은 손님으로 바꾸지 않음
        target = '손님'; // 시트에 없고 디코에만 있는 사람
      }
      if (!target) continue;
      const targetRole = byName(ROLE_OF[target] || target);
      if (!targetRole) continue;
      done.add(m.user.id);
      counts[target] = (counts[target] || 0) + 1;
      if (target === '손님' && !m.roles.includes(targetRole.id)) newGuests.push(display);
      let bad = false;
      if (!m.roles.includes(targetRole.id)) {
        const res = await dreq('PUT', '/guilds/' + guild.id + '/members/' + m.user.id + '/roles/' + targetRole.id);
        if (res.ok) added++; else bad = true;
      }
      for (const rid of m.roles) {
        if (rid === targetRole.id || !managed.has(rid)) continue;
        const res = await dreq('DELETE', '/guilds/' + guild.id + '/members/' + m.user.id + '/roles/' + rid);
        if (res.ok) removed++; else bad = true;
      }
      if (bad) { fail++; failNames.push(display); } else ok++;
    }
    console.log('[역할] 클랜원 ' + ok + '명 정리 (역할 추가 ' + added + ' / 예전 역할 제거 ' + removed + ')' + (fail ? ' / 실패 ' + fail + '명: ' + failNames.join(', ') : ''));
    // 이름 없는 번호의 중복 역할(예: '골드')이 '6.골드'와 같이 있으면, 채널 권한이 없는 경우에만 삭제
    for (const t of TIERS) {
      const dup = byName(t.plain);
      if (!dup || !byName(t.name)) continue;
      if (chans.some(c => (c.permission_overwrites || []).some(o => o.id === dup.id))) continue;
      const res = await dreq('DELETE', '/guilds/' + guild.id + '/roles/' + dup.id);
      console.log('[역할] 중복 역할 삭제: ' + t.plain + ' ' + (res.ok ? '완료' : '실패 ' + res.status));
    }
    console.log('[역할] 분류: ' + Object.entries(counts).map(([k, v]) => k + ' ' + v).join(', '));
    if (newGuests.length) console.log('[역할] 새로 손님이 된 사람(시트에 없음): ' + newGuests.join(', '));
    const daegi = rows2.filter(r => targetOf(r, sheet2.clans).role === '대기').map(r => (r.nickname || r.id) + '(' + (kickReasons(r, sheet2.clans).join('·') || '시트 대기') + ')');
    if (daegi.length) console.log('[역할] 대기 대상: ' + daegi.join(', '));
    const leftover = allMembers.filter(m => !done.has(m.user.id) && OLD_NAMES.some(n => byName(n) && m.roles.includes(byName(n).id))).map(m => m.nick || m.user.global_name || m.user.username);
    if (leftover.length) console.log('[역할] 아직 1~4군 역할이 남은 사람(시트에서 못 찾음): ' + leftover.join(', '));
  } catch (e) {
    console.log('[역할] 실패: ' + e.message);
  }
}

// 역할 목록 기록 (읽기 전용)
if ((process.env.ROLE_REPORT || 'on') !== 'off') {
  try {
    const g = await dget('/guilds/' + guild.id);
    const mem = await (async () => { const out = []; let after = '0'; for (let p = 0; p < 20; p++) { const l = await dget('/guilds/' + guild.id + '/members?limit=1000&after=' + after); out.push(...l); if (l.length < 1000) break; after = l[l.length - 1].user.id; } return out; })();
    const cnt = {};
    for (const m of mem) for (const id of m.roles) cnt[id] = (cnt[id] || 0) + 1;
    const chans = await dget('/guilds/' + guild.id + '/channels');
    const ch = {};
    for (const c of chans) for (const o of (c.permission_overwrites || [])) if (o.type === 0) ch[o.id] = (ch[o.id] || 0) + 1;
    for (const x of g.roles.slice().sort((a, b) => b.position - a.position)) {
      console.log('[역할목록] ' + x.position + ' | ' + x.name + ' | id ' + x.id + ' | 인원 ' + (cnt[x.id] || 0) + ' | 채널권한 ' + (ch[x.id] || 0) + ' | 아이콘 ' + (x.icon ? 'O' : (x.unicode_emoji || 'X')) + (x.managed ? ' | 봇역할' : ''));
    }
  } catch (e) { console.log('[역할목록] 실패: ' + e.message); }
}

// 가입 후 1달(30일) 안에 닉네임을 바꾼 사람은 (과거닉) 표시를 하지 않음 (곰 12/23)
function earlyNickChange(r) {
  const day = (x) => { const t = String(x || '').trim(); let m = t.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/); if (m) return Date.UTC(+m[1], m[2] - 1, +m[3]); m = t.match(/^(\d{1,2})[-./](\d{1,2})/); if (m) return Date.UTC(new Date().getUTCFullYear(), m[1] - 1, +m[2]); return NaN; };
  const join = day(r.joinDate);
  const h = (r.nickHist || []).filter(x => x.kind === '닉네임').slice(-1)[0];
  const ch = h ? day(h.date) : NaN;
  return !isNaN(join) && !isNaN(ch) && ch - join <= 30 * 86400000;
}
