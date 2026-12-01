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

// ==========================================
// 사녹티어를 디코 닉네임 앞에 붙이기  예) [ 1서 ] 희운/97 · [ 8브 ] 마요/96
//  1서 서바이버 · 2마 마스터 · 3다 다이아몬드 · 4크 크리스탈 · 5플 플래티넘 · 6골 골드 · 7실 실버 · 8브 브론즈
//  배치(100판 미만)·손님·대기는 닉네임을 건드리지 않음
//  시트 닉네임(E열)과 디코 닉네임이 정확히 같은 사람만 변경 (봇보다 높은 역할 / 서버 주인은 디코 규칙상 변경 불가)
// ==========================================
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
    const byNick = new Map();
    for (const r of rows) {
      const key = norm(r.nickname);
      if (!key) continue;
      const name = String(r.sanhokTier || '').split(' ')[0];
      const tierCell = String(r.tier ?? '').trim(); // 시트 B열 (1~8 / 배치 / 대기 / 손님)
      let no = TIER_NO[name] || '';
      if (!no && (tierCell === '배치' || name === '배치')) no = '배치'; // 100판 미만도 예전 [ 3군 ] 표시를 [ 배치 ]로 정리
      if (!no && (tierCell === '대기' || name === '대기')) no = '대기';
      byNick.set(key, byNick.has(key) ? 'DUP' : no); // 같은 닉네임이 2명 이상이면 건너뜀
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

    let changed = 0, same = 0, denied = 0;
    const deniedNames = [];
    for (const m of allMembers) {
      const display = m.nick || m.user.global_name || m.user.username || '';
      const key = norm(display);
      if (!byNick.has(key)) continue;
      const no = byNick.get(key);
      if (!no || no === 'DUP') continue; // 손님·중복 닉네임은 건드리지 않음 (배치·대기는 [ 배치 ] / [ 대기 ]로 표시)
      let base = display.replace(PREFIX, '').trim();
      let next = '[ ' + no + ' ] ' + base;
      if (next.length > 32) next = next.slice(0, 32);
      if (next === display) { same++; continue; }
      const res = await dpatch('/guilds/' + guild.id + '/members/' + m.user.id, { nick: next });
      if (res.ok) { changed++; console.log('닉네임 변경: ' + display + ' → ' + next); }
      else { denied++; deniedNames.push(display + ' (' + res.status + ')'); }
      await new Promise(r => setTimeout(r, 300));
    }
    console.log('닉네임 변경 ' + changed + '명 / 이미 최신 ' + same + '명 / 변경 불가 ' + denied + '명');
    if (deniedNames.length) console.log('변경 불가(봇 권한·역할 순서·서버 주인): ' + deniedNames.join(', '));
  }
}

// ─────────────────────────────────────────────
// 역할 점검 (읽기 전용 - 아무것도 바꾸지 않음): 역할 목록·인원·채널 권한·봇 권한·부스트 단계를 로그로 남김
// ─────────────────────────────────────────────
try {
  const g = await dget('/guilds/' + guild.id);
  const me = await dget('/users/@me');
  const meMember = await dget('/guilds/' + guild.id + '/members/' + me.id);
  const roles = g.roles.slice().sort((a, b) => b.position - a.position);
  const cnt = {};
  for (const m of allMembers) for (const id of m.roles) cnt[id] = (cnt[id] || 0) + 1;
  const chans = await dget('/guilds/' + guild.id + '/channels');
  const usedIn = {};
  for (const c of chans) for (const o of (c.permission_overwrites || [])) if (o.type === 0) (usedIn[o.id] = usedIn[o.id] || []).push(c.name);
  const botTop = Math.max(0, ...meMember.roles.map(id => (g.roles.find(x => x.id === id) || {}).position || 0));
  let perms = 0n;
  for (const id of [...meMember.roles, g.id]) { const x = g.roles.find(y => y.id === id); if (x) perms |= BigInt(x.permissions); }
  console.log('[역할 점검] 서버 부스트 단계: ' + g.premium_tier + ' (역할 아이콘 이미지는 2단계부터 가능)');
  console.log('[역할 점검] 봇 권한: 관리자=' + ((perms & 8n) ? 'O' : 'X') + ' / 역할관리=' + ((perms & 0x10000000n) ? 'O' : 'X') + ' / 별명관리=' + ((perms & 0x8000000n) ? 'O' : 'X') + ' / 봇 역할 위치=' + botTop);
  for (const x of roles) {
    console.log('[역할 점검] ' + x.position + ' | ' + x.name + ' | 인원 ' + (cnt[x.id] || 0) + ' | 색 #' + x.color.toString(16).padStart(6, '0') + ' | 아이콘 ' + (x.icon ? '이미지' : (x.unicode_emoji || '없음')) + (x.managed ? ' | 봇역할' : '') + (usedIn[x.id] ? ' | 채널권한: ' + usedIn[x.id].join(', ') : ''));
  }
} catch (e) {
  console.log('[역할 점검] 실패: ' + e.message);
}
