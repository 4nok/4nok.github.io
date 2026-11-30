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
let after = '0';
for (let page = 0; page < 20; page++) {
  const list = await dget('/guilds/' + guild.id + '/members?limit=1000&after=' + after);
  for (const m of list) {
    if (m.user && m.user.bot) continue;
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
