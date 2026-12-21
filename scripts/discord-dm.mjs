// 4NOK 디코 DM 발송 - GitHub Actions(discord-dm.yml), Apps Script ghDispatchDm 이 10분마다 실행 신호를 보냄
// 홈페이지 관리자 '📨 동반 독려 DM' 버튼으로 쌓인 시트 'DM대기'를 읽어서,
// 디코 닉네임이 시트 닉네임과 일치하는 사람에게만 DM을 보내고 결과를 기록
// 필요한 저장소 Secrets: DISCORD_BOT_TOKEN, ADMIN_KEY
const TOKEN = (process.env.DISCORD_BOT_TOKEN || '').trim();
const ADMIN_KEY = (process.env.ADMIN_KEY || '').trim();
const BACKEND = process.env.BACKEND_URL;
const API = 'https://discord.com/api/v10';
const headers = { Authorization: 'Bot ' + TOKEN, 'User-Agent': 'DiscordBot (https://4nok.github.io, 1.0)', 'Content-Type': 'application/json' };
if (!TOKEN || !ADMIN_KEY) { console.error('저장소 Secrets에 DISCORD_BOT_TOKEN, ADMIN_KEY 를 넣어주세요.'); process.exit(1); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function post(body) {
  const res = await fetch(BACKEND, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(Object.assign({ adminKey: ADMIN_KEY }, body)), redirect: 'follow' });
  const text = await res.text();
  try { return JSON.parse(text); } catch (e) { throw new Error('시트 응답 오류: ' + text.slice(0, 200)); }
}
async function dreq(method, path, body) {
  for (let i = 0; i < 5; i++) {
    const res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (res.status === 429) { const j = await res.json().catch(() => ({})); await sleep((j.retry_after || 1) * 1000 + 300); continue; }
    return res;
  }
  throw new Error('Discord API 요청 한도 초과');
}
async function dget(path) {
  const res = await dreq('GET', path);
  if (!res.ok) throw new Error('Discord API ' + res.status + ': ' + (await res.text()));
  return res.json();
}
// 닉네임 비교는 discord-sync와 같은 규칙 ([..]·(..) 빼고 숫자·영문·한글만, 곰/89 = 곰_89)
const nickKey = (s) => String(s || '').replace(/\[[^\]]*\]|\([^)]*\)/g, '').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');

const pend = await post({ action: 'dmPending' });
if (pend.status !== 'success') throw new Error('대기 목록 실패: ' + (pend.message || ''));
const items = pend.items || [];
// 닉변 신청 본인 확인 대기 (디코 DM ✅) — 홈페이지 신청창·옛 닉변신청서 모두
let nitems = [];
try { const np = await post({ action: 'nickPending' }); nitems = (np && np.items) || []; } catch (e) { console.log('닉변 확인 목록 실패: ' + e.message); }
if (!items.length && !nitems.length) console.log('보낼 DM 없음 (신규 손님 확인은 계속)');

const guilds = await dget('/users/@me/guilds');
const guild = guilds[0];
const byNick = new Map();
const recent = [];
const allMembers = []; // [손님] 전체 권유용
let after = '0';
for (let page = 0; page < 20; page++) {
  const list = await dget('/guilds/' + guild.id + '/members?limit=1000&after=' + after);
  for (const m of list) {
    if (m.user && m.user.bot) continue;
    // 디코에 들어온 지 1~24시간 된 사람 (가입신청 권유 후보)
    const ago = Date.now() - Date.parse(m.joined_at || '');
    if (ago >= 3600000 && ago <= 24 * 3600000) recent.push({ userId: m.user.id, nick: m.nick || '', global: m.user.global_name || '', username: m.user.username || '' });
    allMembers.push({ userId: m.user.id, nick: m.nick || '', global: m.user.global_name || '', username: m.user.username || '', roles: m.roles || [] });
    const key = nickKey(m.nick || m.user.global_name || m.user.username);
    if (!key) continue;
    if (!byNick.has(key)) byNick.set(key, []);
    byNick.get(key).push(m);
  }
  if (list.length < 1000) break;
  after = list[list.length - 1].user.id;
}

// 운영진방 링크: 이름에 '운영진'이 들어간 채널 (텍스트 우선)
const chans = await dget('/guilds/' + guild.id + '/channels');
const staffCands = chans.filter(c => [0, 5, 15, 2].includes(c.type) && String(c.name).includes('운영진')).sort((a, b) => (a.type === 0 ? 0 : 1) - (b.type === 0 ? 0 : 1));
const staff = staffCands[0];
const staffLink = staff ? 'https://discord.com/channels/' + guild.id + '/' + staff.id : '디코 운영진방';
console.log('운영진방: ' + (staff ? '#' + staff.name : '못 찾음 (' + chans.map(c => c.name).join(', ') + ')'));

const results = [];
for (const it of items) {
  // '예전닉|새닉' 처럼 여러 이름이 오면 디코에서 한 명으로 찾히는 이름을 씀 (닉변 완료 DM)
  let l = [];
  for (const nm of String(it.nickname).split('|')) { l = byNick.get(nickKey(nm)) || []; if (l.length === 1) break; }
  if (l.length !== 1) { results.push({ row: it.row, ok: false, note: l.length ? '디코에 같은 닉네임 ' + l.length + '명' : '디코 닉네임 불일치' }); console.log('건너뜀: ' + it.nickname); continue; }
  const ch = await dreq('POST', '/users/@me/channels', { recipient_id: l[0].user.id });
  if (!ch.ok) { results.push({ row: it.row, ok: false, note: 'DM 채널 실패 ' + ch.status }); continue; }
  const c = await ch.json();
  const r = await dreq('POST', '/channels/' + c.id + '/messages', { content: String(it.content).split('{{STAFF_LINK}}').join(staffLink).slice(0, 1990) });
  results.push({ row: it.row, ok: r.ok, note: r.ok ? '' : 'DM 차단 등 ' + r.status });
  console.log((r.ok ? '보냄: ' : '실패: ') + it.nickname);
  await sleep(800);
}
if (results.length) await post({ action: 'dmAck', results });
console.log('완료: ' + results.filter(x => x.ok).length + '/' + results.length);

// ── 닉변 본인 확인: 신청자의 지금 디코 계정으로 DM → ✅ 누르면 반영 (24시간 지나면 만료) ──
const OK = encodeURIComponent('✅');
const nres = [];
for (const it of nitems) {
  try {
    if (it.msg) {
      const [cid, mid] = String(it.msg).split(':');
      const rr = await dreq('GET', '/channels/' + cid + '/messages/' + mid + '/reactions/' + OK + '?limit=100');
      const users = rr.ok ? await rr.json() : [];
      if (users.some(u => u.id === it.userId)) { nres.push({ row: it.row, result: 'confirmed' }); console.log('닉변 본인 확인: ' + it.from + ' → ' + it.to); }
      else if (it.ageHours >= 24) { nres.push({ row: it.row, result: 'expired' }); console.log('닉변 확인 만료: ' + it.from); }
      continue;
    }
    const l = byNick.get(nickKey(it.from)) || [];
    if (l.length !== 1) { nres.push({ row: it.row, result: 'nodiscord', note: l.length ? '디코에 같은 닉네임 ' + l.length + '명' : '디코에서 기존 닉네임을 못 찾음' }); console.log('닉변 운영진 승인 필요: ' + it.from); continue; }
    const ch = await dreq('POST', '/users/@me/channels', { recipient_id: l[0].user.id });
    if (!ch.ok) { nres.push({ row: it.row, result: 'nodiscord', note: 'DM 채널 실패 ' + ch.status }); continue; }
    const c = await ch.json();
    const content = [
      '🪪 **[4NOK] 닉변 신청 확인**',
      '',
      '홈페이지에서 아래 닉변 신청이 들어왔어요.',
      '• 닉네임: **' + it.from + ' → ' + it.to + '**',
      '',
      '✅ **본인이 신청한 게 맞다면 이 메시지 아래 ✅ 를 눌러주세요.** (24시간 안에)',
      '   → 누르면 보통 10분 안에 구글시트에 반영되고, 디코 닉네임도 다음 동기화 때 바뀌어요.',
      '',
      '본인이 신청한 게 아니라면 누르지 말고 운영진방에 알려주세요.',
      '  👉 운영진방: <https://open.kakao.com/o/gKTshH8h>'
    ].join('\n');
    const r = await dreq('POST', '/channels/' + c.id + '/messages', { content });
    if (!r.ok) { nres.push({ row: it.row, result: 'nodiscord', note: 'DM 차단 등 ' + r.status }); continue; }
    const msg = await r.json();
    await dreq('PUT', '/channels/' + c.id + '/messages/' + msg.id + '/reactions/' + OK + '/@me');
    nres.push({ row: it.row, result: 'sent', msg: c.id + ':' + msg.id, userId: l[0].user.id });
    console.log('닉변 확인 DM 보냄: ' + it.from + ' → ' + it.to);
    await sleep(800);
  } catch (e) { console.log('닉변 확인 오류: ' + e.message); }
}
if (nres.length) {
  const ack = await post({ action: 'nickAck', results: nres });
  // ✅ 확인된 사람에게 결과 DM (반영 완료 / 보류) — 확인 DM을 보냈던 그 대화방으로
  for (const a of (ack && ack.applied) || []) {
    const it = nitems.find(x => x.row === a.row);
    if (!it || !it.msg || !a.dm) continue;
    const cid = String(it.msg).split(':')[0];
    const r = await dreq('POST', '/channels/' + cid + '/messages', { content: String(a.dm).slice(0, 1990) });
    console.log((r.ok ? '닉변 결과 DM: ' : '닉변 결과 DM 실패: ') + it.from + ' → ' + it.to + (a.ok ? '' : ' (보류)'));
    await sleep(800);
  }
}

// ── 일반/경쟁티어 변경 본인 확인 (곰 결정 12/21): 홈페이지 신청 → 본인 디코 DM → ✅ 누르면 반영 (24시간 지나면 만료) ──
try {
  const mp = await post({ action: 'modePending' });
  const mres = [];
  const mitems = (mp && mp.items) || [];
  for (const it of mitems) {
    try {
      if (it.msg) {
        const [cid, mid] = String(it.msg).split(':');
        const rr = await dreq('GET', '/channels/' + cid + '/messages/' + mid + '/reactions/' + OK + '?limit=100');
        const users = rr.ok ? await rr.json() : [];
        if (users.some(u => u.id === it.userId)) { mres.push({ row: it.row, result: 'confirmed' }); console.log('티어 변경 본인 확인: ' + it.nick + ' → ' + it.to); }
        else if (it.ageHours >= 24) { mres.push({ row: it.row, result: 'expired' }); console.log('티어 변경 확인 만료: ' + it.nick); }
        continue;
      }
      const l = byNick.get(nickKey(it.nick)) || [];
      if (l.length !== 1) { mres.push({ row: it.row, result: 'nodiscord', note: l.length ? '디코에 같은 닉네임 ' + l.length + '명' : '디코에서 닉네임을 못 찾음' }); console.log('티어 변경 운영진 승인 필요: ' + it.nick); continue; }
      const ch = await dreq('POST', '/users/@me/channels', { recipient_id: l[0].user.id });
      if (!ch.ok) { mres.push({ row: it.row, result: 'nodiscord', note: 'DM 채널 실패 ' + ch.status }); continue; }
      const c = await ch.json();
      const content = [
        '🔁 **[4NOK] 일반/경쟁티어 변경 확인**',
        '',
        '홈페이지에서 아래 신청이 들어왔어요.',
        '• ' + it.nick + ' (' + it.id + '): **' + it.from + ' → ' + it.to + '**',
        it.to === '일반'
          ? '   (일반으로 바꾸면 사녹티어 순위에서 빠지고, 디코 닉네임이 [일반]으로 바뀌어요)'
          : '   (경쟁티어로 바꾸면 다음 재계산 때 티어가 매겨지고, 디코 닉네임도 그때 바뀌어요)',
        '',
        '✅ **본인이 신청한 게 맞다면 이 메시지 아래 ✅ 를 눌러주세요.** (24시간 안에)',
        '   → 누르면 보통 10분 안에 반영돼요.',
        '',
        '본인이 신청한 게 아니라면 누르지 말고 운영진방에 알려주세요.',
        '  👉 운영진방: <https://open.kakao.com/o/gKTshH8h>'
      ].join('\n');
      const r = await dreq('POST', '/channels/' + c.id + '/messages', { content });
      if (!r.ok) { mres.push({ row: it.row, result: 'nodiscord', note: 'DM 차단 등 ' + r.status }); continue; }
      const msg = await r.json();
      await dreq('PUT', '/channels/' + c.id + '/messages/' + msg.id + '/reactions/' + OK + '/@me');
      mres.push({ row: it.row, result: 'sent', msg: c.id + ':' + msg.id, userId: l[0].user.id });
      console.log('티어 변경 확인 DM 보냄: ' + it.nick + ' → ' + it.to);
      await sleep(800);
    } catch (e) { console.log('티어 변경 확인 오류: ' + e.message); }
  }
  if (mres.length) {
    const ack = await post({ action: 'modeAck', results: mres });
    for (const a of (ack && ack.applied) || []) {
      const it = mitems.find(x => x.row === a.row);
      if (!it || !it.msg || !a.dm) continue;
      const r = await dreq('POST', '/channels/' + String(it.msg).split(':')[0] + '/messages', { content: String(a.dm).slice(0, 1990) });
      console.log((r.ok ? '티어 변경 결과 DM: ' : '티어 변경 결과 DM 실패: ') + it.nick + (a.ok ? '' : ' (보류)'));
      await sleep(800);
    }
  }
} catch (e) { console.log('티어 변경 확인 오류: ' + e.message); }

// ── 신규 손님 가입신청 권유: 디코엔 들어왔는데 가입신청서·클랜원 목록에 없는 사람 (들어온 지 1시간 뒤, 한 번만) ──
try {
  const gi = await post({ action: 'guestInvite', members: recent });
  const gres = [];
  for (const it of (gi && gi.items) || []) {
    const ch = await dreq('POST', '/users/@me/channels', { recipient_id: it.userId });
    if (!ch.ok) { gres.push({ userId: it.userId, name: it.name, ok: false, note: 'DM 채널 실패 ' + ch.status }); continue; }
    const c = await ch.json();
    const r = await dreq('POST', '/channels/' + c.id + '/messages', { content: String(it.content).slice(0, 1990) });
    gres.push({ userId: it.userId, name: it.name, ok: r.ok, note: r.ok ? '' : 'DM 차단 등 ' + r.status });
    console.log((r.ok ? '가입신청 권유 보냄: ' : '가입신청 권유 실패: ') + it.name);
    await sleep(800);
  }
  if (gres.length) await post({ action: 'guestInviteAck', results: gres });
  console.log('신규 손님 확인: 후보 ' + recent.length + '명 / 권유 ' + gres.length + '명');
} catch (e) { console.log('가입신청 권유 오류: ' + e.message); }

// ── [손님] 전체 사녹클랜 권유: 운영자가 홈페이지에서 켰을 때만, 한 번에 20명씩 (한 사람에게 한 번만) ──
try {
  const groles = await dget('/guilds/' + guild.id + '/roles');
  const staffIds = new Set(groles.filter(r => /관리|운영/.test(r.name)).map(r => r.id));
  const guests = allMembers.filter(m => /\[\s*손님\s*\]/.test(m.nick)).map(m => ({ userId: m.userId, nick: m.nick, global: m.global, username: m.username, staff: m.roles.some(id => staffIds.has(id)) }));
  const gb = await post({ action: 'guestBroadcastTargets', members: guests });
  const bres = [];
  for (const it of (gb && gb.active && gb.items) || []) {
    const ch = await dreq('POST', '/users/@me/channels', { recipient_id: it.userId });
    if (!ch.ok) { bres.push({ userId: it.userId, name: it.name, ok: false, note: 'DM 채널 실패 ' + ch.status }); continue; }
    const c = await ch.json();
    const r = await dreq('POST', '/channels/' + c.id + '/messages', { content: String(it.content).slice(0, 1990) });
    bres.push({ userId: it.userId, name: it.name, ok: r.ok, note: r.ok ? '' : 'DM 차단 등 ' + r.status });
    console.log((r.ok ? '손님 권유 보냄: ' : '손님 권유 실패: ') + it.name);
    await sleep(1500);
  }
  if (bres.length) await post({ action: 'guestBroadcastAck', results: bres });
  console.log('손님 전체 권유: [손님] ' + guests.length + '명 / 이번에 ' + bres.length + '명' + (gb && gb.active ? '' : ' (꺼짐)'));
} catch (e) { console.log('손님 전체 권유 오류: ' + e.message); }
