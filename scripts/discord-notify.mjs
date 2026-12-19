// 4NOK 디코 알림 - GitHub Actions(discord-notify.yml)에서 매일 19시(한국) 실행
// 1) 티어업 축하: 오늘 05시 정기 업데이트 직전 티어(기준티어)보다 사녹티어가 오른 클랜원
//    → 이름에 '티어알림'이 들어간 채널이 있으면 그 채널에, 없으면 본인 DM
// 2) 심사위원 알림: 디코 닉네임(맨 앞 [..] 표시·[AIM] 제외)이 심사위원 닉네임과 정확히 일치하는 경우에만,
//    그 심사위원이 심사할 수 있는 티어 범위 안의 심사요망 인원을 DM
// 3) 브리핑 피드백: 심사위원이 남긴 잘한 점·고칠 점을 본인에게 DM (심사위원 이름은 알리지 않음)
// 필요한 저장소 Secrets: DISCORD_BOT_TOKEN, ADMIN_KEY
const TOKEN = (process.env.DISCORD_BOT_TOKEN || '').trim();
const ADMIN_KEY = (process.env.ADMIN_KEY || '').trim();
const BACKEND = process.env.BACKEND_URL;
const SITE = 'https://4nok.github.io/';
const API = 'https://discord.com/api/v10';
const headers = { Authorization: 'Bot ' + TOKEN, 'User-Agent': 'DiscordBot (https://4nok.github.io, 1.0)', 'Content-Type': 'application/json' };
if (!TOKEN || !ADMIN_KEY) {
  console.error('저장소 Secrets에 DISCORD_BOT_TOKEN, ADMIN_KEY 를 넣어주세요.');
  process.exit(1);
}
const DRY = process.env.DRY_RUN === 'true'; // 수동 실행 기본값: 보내지 않고 로그로만 미리보기
if (DRY) console.log('★ 미리보기 모드: 실제로 보내지 않음');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function dreq(method, path, body) {
  for (let i = 0; i < 5; i++) {
    const res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (res.status === 429) {
      const j = await res.json().catch(() => ({}));
      await sleep((j.retry_after || 1) * 1000 + 300);
      continue;
    }
    return res;
  }
  throw new Error('Discord API 요청 한도 초과');
}
async function dget(path) {
  const res = await dreq('GET', path);
  if (!res.ok) throw new Error('Discord API ' + res.status + ': ' + (await res.text()));
  return res.json();
}
async function post(body) {
  const res = await fetch(BACKEND, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(Object.assign({ adminKey: ADMIN_KEY }, body)), redirect: 'follow' });
  const text = await res.text();
  try { return JSON.parse(text); } catch (e) { throw new Error('시트 응답 오류: ' + text.slice(0, 200)); }
}
async function dm(userId, content) {
  if (DRY) { console.log('[DM 미리보기 → ' + userId + ']\n' + content); return true; }
  const ch = await dreq('POST', '/users/@me/channels', { recipient_id: userId });
  if (!ch.ok) return false;
  const c = await ch.json();
  const r = await dreq('POST', '/channels/' + c.id + '/messages', { content: content.slice(0, 1990) });
  await sleep(600);
  return r.ok;
}
async function say(channelId, content) {
  if (DRY) { console.log('[채널 미리보기]\n' + content); return true; }
  const r = await dreq('POST', '/channels/' + channelId + '/messages', { content: content.slice(0, 1990) });
  await sleep(600);
  return r.ok;
}

const norm = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
// 닉네임 비교는 discord-sync와 같은 규칙: [..]·(..) 표시를 빼고 숫자·영문·한글만 비교 (곰/89 = 곰_89)
const nickKey = (s) => String(s || '').replace(/\[[^\]]*\]|\([^)]*\)/g, '').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
const baseNick = (s) => String(s || '').replace(/^\s*(?:\[[^\]]*\]\s*)+/, '').replace(/\[\s*AIM\s*\]/gi, '').trim();
const TIERS = ['서바이버', '마스터', '다이아몬드', '크리스탈', '플래티넘', '골드', '실버', '브론즈'];
const MINS = [6000, 5100, 4300, 3550, 3000, 2700, 2400, 0]; // 홈페이지·시트 티어 기준과 같게 (v4.3)
const LETTER = { '서바이버': 'S', '마스터': 'S', '다이아몬드': 'A', '크리스탈': 'B', '플래티넘': 'C', '골드': 'D', '실버': 'E', '브론즈': 'F' };
const tierName = (t) => String(t || '').trim().split(' ')[0];
const tierIdx = (t) => TIERS.indexOf(tierName(t));
const tierFromRp = (rp) => TIERS[MINS.findIndex(x => rp >= x)];
const JUDGE_OF_JUDGES = '4nok_xeol'; // 심사위원 점수는 설/89만 반영

// ---- 디코 서버 멤버 (표시 이름 기준)
const guilds = await dget('/users/@me/guilds');
if (!guilds.length) throw new Error('봇이 들어간 디코 서버가 없습니다.');
const guild = guilds[0];
const byNick = new Map();
let after = '0';
for (let page = 0; page < 20; page++) {
  const list = await dget('/guilds/' + guild.id + '/members?limit=1000&after=' + after);
  for (const m of list) {
    if (m.user && m.user.bot) continue;
    const key = nickKey(m.nick || m.user.global_name || m.user.username);
    if (!key) continue;
    if (!byNick.has(key)) byNick.set(key, []);
    byNick.get(key).push(m);
  }
  if (list.length < 1000) break;
  after = list[list.length - 1].user.id;
}
const findMember = (nick) => {
  const l = byNick.get(nickKey(nick)) || [];
  if (l.length > 1) console.log('같은 닉네임이 여러 명이라 건너뜀: ' + nick);
  return l.length === 1 ? l[0] : null;
};

// ---- 시트 데이터
const sheet = JSON.parse(await (await fetch(BACKEND + '?t=' + Date.now(), { redirect: 'follow' })).text());
const rows = (sheet && sheet.data) || [];
const info = await post({ action: 'botNotify' });
if (info.status !== 'success') throw new Error('알림 정보 실패: ' + (info.message || ''));
const active = (r) => { const t = String(r.tier || ''); return t !== '손님' && !t.startsWith('탈퇴'); };

// ---- 1) 티어업 축하
const ups = rows.filter(r => active(r) && String(r.tier) !== '대기' && tierIdx(r.baseTier) >= 0 && tierIdx(r.sanhokTier) >= 0 && tierIdx(r.sanhokTier) < tierIdx(r.baseTier));
const chans = await dget('/guilds/' + guild.id + '/channels');
const tierCh = chans.find(c => c.type === 0 && String(c.name).includes('티어알림'));
console.log('티어업 ' + ups.length + '명' + (tierCh ? ' → #' + tierCh.name : ' → 본인 DM (티어알림 채널 없음)'));
if (ups.length && tierCh) {
  const lines = ups.map(r => '🎉 **' + (r.nickname || r.id) + '** ' + tierName(r.baseTier) + ' → **' + r.sanhokTier + '** 승급!');
  let buf = '🏝️ **오늘의 사녹티어 승급** 축하해요!\n';
  for (const l of lines) {
    if ((buf + l).length > 1900) { await say(tierCh.id, buf); buf = ''; }
    buf += l + '\n';
  }
  if (buf.trim()) await say(tierCh.id, buf);
} else if (ups.length) {
  // 곰 결정(12/7): 사녹티어가 올랐을 때만 본인에게 축하 DM (내려갈 때·브리핑 등급 변동은 DM 없음)
  for (const r of ups) {
    const m = findMember(r.nickname);
    if (!m) { console.log('티어업 DM 대상 디코 닉네임 불일치: ' + r.nickname); continue; }
    await dm(m.user.id, '🎉 축하해요! 사녹티어가 ' + tierName(r.baseTier) + ' → **' + r.sanhokTier + '**(으)로 올랐어요.\n' + SITE);
  }
}

// ---- 2) 심사위원 알림 (닉네임 일치 + 심사 범위 안 심사요망 인원만)
const judgeIds = new Set((info.judges || []).map(j => norm(j.id)));
for (const j of info.judges || []) {
  const member = findMember(j.nick);
  if (!member) { console.log('심사위원 디코 닉네임 불일치 → 알림 안 보냄: ' + j.nick); continue; }
  const a = TIERS.indexOf(j.top), b = TIERS.indexOf(j.bottom);
  let lo = Math.min(a < 0 ? 0 : a, b < 0 ? 7 : b), hi = Math.max(a < 0 ? 0 : a, b < 0 ? 7 : b);
  const isXeol = norm(j.id) === JUDGE_OF_JUDGES;
  // 곰 결정(12/7): 심사 범위(권한)는 그대로, 심사요망 DM 목록만 심사위원 본인 사녹티어 ±1 단계 위주 (예: 골드 → 실버~플래티넘). 본인 티어를 모르면 설정된 범위 사용
  const self = rows.find(r => norm(r.id) === norm(j.id));
  const selfIdx = self ? tierIdx(self.sanhokTier) : -1;
  if (!isXeol && selfIdx >= 0) { lo = Math.max(0, selfIdx - 1); hi = Math.min(TIERS.length - 1, selfIdx + 1); }
  // 곰 결정(12/13): 이 심사위원이 이미 심사한 클랜원은 목록에서 뺀 (재심사 대상이어도) · 미심사 위주로 보냄
  const mine = new Set((j.scored || []).map(norm));
  const list = [];
  for (const r of rows) {
    if (mine.has(norm(r.id)) || mine.has(norm(r.nickname))) continue;
    if (!active(r)) continue;
    if (judgeIds.has(norm(r.id)) && !isXeol) continue; // 심사위원 심사는 설/89만
    const ranked = tierIdx(r.sanhokTier) >= 0;
    const name = ranked ? tierName(r.sanhokTier) : (r.sanhokRp !== null && r.sanhokRp !== undefined && r.sanhokRp !== '' ? tierFromRp(Number(r.sanhokRp)) : '브론즈');
    const i = TIERS.indexOf(name);
    if (i < lo || i > hi) continue;
    const unscored = r.briefing === null || r.briefing === undefined || r.briefing === '';
    const low = !unscored && ranked && r.briefGrade && 'SABCDEF'.indexOf(r.briefGrade) > 'SABCDEF'.indexOf(LETTER[name]);
    if (unscored || low) list.push({ unscored, line: '• ' + (r.nickname || '-') + ' (' + r.id + ') · ' + (r.sanhokTier || '배치') + ' · ' + (unscored ? '미심사' : '재심사') });
  }
  // 곰 결정(12/19): 하루 5명만 추천. 미심사 먼저, 같은 그룹 안에서는 심사위원·날짜별로 섞어 심사위원마다 다른 사람이 걸리게
  const seed = norm(j.id) + '|' + new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const h = s => { let x = 2166136261; for (const ch of s) { x ^= ch.codePointAt(0); x = Math.imul(x, 16777619); } return x >>> 0; };
  for (const x of list) x.k = h(seed + '|' + x.line);
  list.sort((x, y) => ((y.unscored ? 1 : 0) - (x.unscored ? 1 : 0)) || (x.k - y.k)); // 미심사 먼저
  const DAILY = 5;
  const lines = list.slice(0, DAILY).map(x => x.line);
  if (!list.length) { console.log('심사위원 ' + j.nick + ': 심사요망 0명'); continue; }
  const msg = '🎙️ **4NOK 브리핑 심사 알림**\n' + j.nick + '님, 오늘의 추천 심사 ' + lines.length + '명이에요. (비슷한 티어 ' + TIERS[lo] + ' ~ ' + TIERS[hi] + ')\n'
    + lines.join('\n')
    + '\n\n(다른 클랜원도 지금처럼 심사할 수 있어요)\n홈페이지에서 심사하기: ' + SITE + ' (🎙️ 심사요망만 보기 필터를 켜면 바로 보여요)';
  const ok = await dm(member.user.id, msg);
  console.log('심사위원 ' + j.nick + ': ' + lines.length + '/' + list.length + '명 알림 ' + (ok ? '보냄' : '실패(DM 차단 등)'));
}

// ---- 3) 브리핑 피드백 DM
const byId = new Map(rows.map(r => [norm(r.id), r]));
const ack = [];
for (const f of info.feedback || []) {
  const r = byId.get(norm(f.id));
  if (!r) { ack.push(f.row); continue; } // 탈퇴 등으로 명단에 없음
  const member = findMember(r.nickname);
  if (!member) { console.log('피드백 대상 디코 닉네임 불일치: ' + r.nickname); continue; }
  const msg = '🎙️ **브리핑 심사 피드백이 도착했어요**' + '\n'
    + (f.good ? '👍 잘한 점: ' + f.good + '\n' : '') + (f.fix ? '🛠️ 고칠 점: ' + f.fix + '\n' : '')
    + '다음 심사 때 한 단계 올라갈 수 있게 참고해 주세요!';
  if (await dm(member.user.id, msg)) ack.push(f.row);
  else console.log('피드백 DM 실패(DM 차단 등): ' + r.nickname);
}
if (ack.length && !DRY) await post({ action: 'feedbackAck', ids: ack });
console.log('피드백 ' + ack.length + '건 전달');
