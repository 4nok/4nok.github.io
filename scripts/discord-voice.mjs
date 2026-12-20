// 4NOK 디코 음성방 출석 체크 - GitHub Actions(discord-voice.yml)에서 30분마다 실행
// 봇이 디코에 잠깐 접속해서 지금 음성방에 있는 사람(잠수방 제외)을 시트 '_디코활동'에 기록하고 바로 나감
// → 매일 채팅 기록(discord-sync)과 합쳐서 강퇴 후보 '디코 2주 미활동' 판정에 씀 (곰 결정 12/20)
// 필요한 저장소 Secrets: DISCORD_BOT_TOKEN, ADMIN_KEY
const TOKEN = (process.env.DISCORD_BOT_TOKEN || '').trim();
const ADMIN_KEY = (process.env.ADMIN_KEY || '').trim();
const BACKEND = process.env.BACKEND_URL;
const API = 'https://discord.com/api/v10';
const headers = { Authorization: 'Bot ' + TOKEN, 'User-Agent': 'DiscordBot (https://4nok.github.io, 1.0)' };
if (!TOKEN || !ADMIN_KEY || !BACKEND) {
  console.error('저장소 Secrets에 DISCORD_BOT_TOKEN, ADMIN_KEY 를 넣어주세요.');
  process.exit(1);
}

const gw = await (await fetch(API + '/gateway/bot', { headers })).json();
if (!gw.url) throw new Error('디코 접속 주소를 못 받음: ' + JSON.stringify(gw).slice(0, 200));

const INTENTS = (1 << 0) | (1 << 7); // GUILDS, GUILD_VOICE_STATES (특별 권한 필요 없음)
const voice = await new Promise((resolve, reject) => {
  const ws = new WebSocket(gw.url + '/?v=10&encoding=json');
  const users = new Set();
  let hb = null, seq = null, expected = null, got = 0, finished = false;
  const finish = (err) => {
    if (finished) return;
    finished = true;
    clearInterval(hb); clearTimeout(timer);
    try { ws.close(1000); } catch (e) {}
    err ? reject(err) : resolve(users);
  };
  const timer = setTimeout(() => finish(new Error('디코 응답 없음 (30초)')), 30000);
  ws.onmessage = (ev) => {
    const p = JSON.parse(ev.data);
    if (p.s) seq = p.s;
    if (p.op === 10) {
      hb = setInterval(() => ws.send(JSON.stringify({ op: 1, d: seq })), p.d.heartbeat_interval);
      ws.send(JSON.stringify({ op: 2, d: { token: TOKEN, intents: INTENTS, properties: { os: 'linux', browser: '4nok-voice', device: '4nok-voice' } } }));
    } else if (p.op === 9) {
      finish(new Error('디코 세션 거부'));
    } else if (p.op === 0 && p.t === 'READY') {
      expected = (p.d.guilds || []).length;
      if (!expected) finish();
    } else if (p.op === 0 && p.t === 'GUILD_CREATE') {
      const afk = p.d.afk_channel_id;
      for (const v of p.d.voice_states || []) if (v.channel_id && v.channel_id !== afk) users.add(v.user_id);
      console.log('서버 ' + p.d.name + ': 음성방 ' + (p.d.voice_states || []).filter(v => v.channel_id && v.channel_id !== afk).length + '명');
      if (++got >= expected) finish();
    }
  };
  ws.onerror = () => finish(new Error('디코 연결 오류'));
  ws.onclose = (e) => { if (!finished) finish(new Error('디코 연결 끊김 ' + e.code + ' ' + (e.reason || ''))); };
});

const res = await fetch(BACKEND, {
  method: 'POST',
  headers: { 'Content-Type': 'text/plain;charset=utf-8' },
  body: JSON.stringify({ action: 'dcVoice', adminKey: ADMIN_KEY, voice: [...voice], at: new Date().toISOString() }),
  redirect: 'follow'
});
const text = await res.text();
let out;
try { out = JSON.parse(text); } catch (e) { throw new Error('시트 응답 오류: ' + text.slice(0, 200)); }
if (out.status !== 'success') throw new Error('시트 기록 실패: ' + (out.message || text.slice(0, 200)));
console.log('음성방 ' + voice.size + '명 기록 (기록 시작일 ' + out.trackStart + ')');
