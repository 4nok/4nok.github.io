// 4NOK 봇킬 제외: 사녹 일반전 스쿼드 판의 텔레메트리에서 클랜원이 봇(AI)에게 준 딜·봇킬을 계산해 구글 시트로 보냄
// GitHub Actions(bot-telemetry.yml)에서 매일 04:10(한국) 실행 → 시트 '봇킬제외기록'에 '대기'로 쌓이고,
// 05시 정기 업데이트 때만 '반영'되어 평딜·킬에서 빠짐 (한 번 반영된 기록은 계속 제외)
// 필요한 저장소 Secrets: ADMIN_KEY (홈페이지 관리자 비밀번호)
const ADMIN_KEY = (process.env.ADMIN_KEY || '').trim();
const BACKEND = process.env.BACKEND_URL;
const LIMIT = Number(process.env.BOT_LIMIT || 1500); // 한 번에 분석할 최대 판 수 (남은 판은 다음 날)
if (!ADMIN_KEY || !BACKEND) {
  console.error('저장소 Secrets에 ADMIN_KEY 를 넣어주세요.');
  process.exit(1);
}

async function post(body) {
  const res = await fetch(BACKEND, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(Object.assign({ adminKey: ADMIN_KEY }, body)),
    redirect: 'follow'
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch (e) { throw new Error('시트 응답 오류: ' + text.slice(0, 200)); }
}

async function getJson(url) {
  for (let i = 0; i < 4; i++) {
    const res = await fetch(url, { headers: { Accept: 'application/vnd.api+json' } });
    if (res.status === 404) return null;
    if (res.status === 429) { await new Promise(r => setTimeout(r, 15000)); continue; }
    if (!res.ok) { await new Promise(r => setTimeout(r, 3000)); continue; }
    return res.json();
  }
  throw new Error('조회 실패: ' + url.slice(0, 80));
}

const results = [];
async function flush() {
  if (!results.length) return;
  const batch = results.splice(0);
  const r = await post({ action: 'botLedgerAdd', results: batch });
  if (r.status !== 'success') throw new Error('시트 기록 실패: ' + (r.message || ''));
  console.log('시트 기록: ' + batch.length + '판 (' + r.added + '줄)');
}

const q = await post({ action: 'botQueue', limit: LIMIT });
if (q.status !== 'success') throw new Error('대기 목록 실패: ' + (q.message || ''));
const clan = new Set(q.accountIds || []);
console.log('분석할 사녹 판 ' + q.matches.length + '판 / 남은 전체 ' + q.pending + '판 / 클랜원 ' + clan.size + '명');

const isBot = (c) => !!(c && typeof c.accountId === 'string' && c.accountId.startsWith('ai.'));
const PARALLEL = 4; // 동시에 분석할 판 수
let failed = 0, totalD = 0, totalK = 0;
async function analyze(id) {
  try {
    const mj = await getJson('https://api.pubg.com/shards/kakao/matches/' + id);
    if (!mj) return { m: id, per: {} }; // 기록이 만료된 판은 확인 완료로 처리
    const asset = (mj.included || []).find(x => x.type === 'asset');
    if (!asset || !asset.attributes || !asset.attributes.URL) { failed++; return null; }
    const tel = await getJson(asset.attributes.URL);
    if (!Array.isArray(tel)) { failed++; return null; }
    const per = {};
    const add = (acc, d, k) => {
      if (!clan.has(acc)) return;
      const p = per[acc] = per[acc] || { d: 0, k: 0 };
      p.d += d; p.k += k;
    };
    for (const e of tel) {
      if (e._T === 'LogPlayerTakeDamage') {
        // 클랜원이 봇에게 준 딜 (자해 제외)
        if (e.attacker && isBot(e.victim) && e.attacker.accountId !== e.victim.accountId) add(e.attacker.accountId, Number(e.damage) || 0, 0);
      } else if (e._T === 'LogPlayerKillV2') {
        const killer = e.killer || e.finisher;
        if (killer && isBot(e.victim)) add(killer.accountId, 0, 1);
      }
    }
    Object.keys(per).forEach(a => { per[a].d = Math.round(per[a].d); totalD += per[a].d; totalK += per[a].k; });
    return { m: id, per };
  } catch (err) {
    failed++;
    console.log('실패 ' + id + ': ' + err.message);
    return null;
  }
}
const started = Date.now();
for (let i = 0; i < q.matches.length; i += PARALLEL) {
  if (Date.now() - started > 30 * 60 * 1000) { console.log('시간 초과: 남은 판은 다음 실행 때'); break; }
  const rs = await Promise.all(q.matches.slice(i, i + PARALLEL).map(analyze));
  rs.forEach(r => { if (r) results.push(r); });
  if (results.length >= 40) await flush();
}
await flush();
console.log('완료: 봇 딜 ' + totalD + ' / 봇킬 ' + totalK + ' (실패 ' + failed + '판은 다음 실행 때 다시 시도)');
