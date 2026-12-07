/* 카로그 동기화·알림 Worker
 * 바인딩: KV `CARLOG`
 * 시크릿: SYNC_KEY, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID (wrangler secret put …)
 * POST /sync            헤더 X-Sync-Key — 앱 스냅샷 저장
 * POST /notify-test     헤더 X-Sync-Key — 텔레그램 테스트 발송
 * POST /run             헤더 X-Sync-Key — 오늘 점검 즉시 실행(중복 방지 적용)
 * GET  /calendar.ics?key=<읽기 키>  — 구글 캘린더 'URL로 추가'용 피드
 * GET  /health
 * cron 0 23 * * * (UTC) = 매일 08:00 KST
 */
import { buildEvents, buildICS, icsKey, runDaily, safeEqual, todayKST, validateSnapshot } from './schedule.js';

const MAX_BODY = 256 * 1024;
const cors = env => ({
  'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Sync-Key',
  'Access-Control-Max-Age': '86400'
});
const json = (env, body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors(env) } });
const authed = (req, env) => !!env.SYNC_KEY && safeEqual(req.headers.get('X-Sync-Key') || '', env.SYNC_KEY);

export async function telegram(env, text, fetcher = fetch) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) throw new Error('텔레그램 시크릿 미설정');
  const r = await fetcher(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true })
  });
  if (!r.ok) throw new Error('텔레그램 발송 실패 ' + r.status);
}

async function loadSnapshot(env) {
  const raw = await env.CARLOG.get('snapshot');
  return raw ? JSON.parse(raw) : null;
}
export async function daily(env, today = todayKST(), fetcher = fetch) {
  return runDaily({ snapshot: await loadSnapshot(env), today, kv: env.CARLOG, send: t => telegram(env, t, fetcher) });
}

export async function handle(req, env, fetcher = fetch) {
  const url = new URL(req.url);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(env) });
  if (url.pathname === '/health') return json(env, { ok: true });

  if (url.pathname === '/calendar.ics' && req.method === 'GET') {
    if (!env.SYNC_KEY || !safeEqual(url.searchParams.get('key') || '', await icsKey(env.SYNC_KEY))) return new Response('forbidden', { status: 403 });
    const snap = await loadSnapshot(env);
    const body = buildICS(snap ? buildEvents(snap, todayKST()) : []);
    return new Response(body, { headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'private, max-age=900' } });
  }

  if (req.method !== 'POST') return json(env, { error: 'not found' }, 404);
  if (!authed(req, env)) return json(env, { error: 'unauthorized' }, 401);

  if (url.pathname === '/sync') {
    const text = await req.text();
    if (text.length > MAX_BODY) return json(env, { error: 'too large' }, 413);
    let snap; try { snap = JSON.parse(text); } catch { return json(env, { error: 'bad json' }, 400); }
    const bad = validateSnapshot(snap);
    if (bad) return json(env, { error: bad }, 400);
    snap.receivedAt = new Date().toISOString();
    await env.CARLOG.put('snapshot', JSON.stringify(snap));
    return json(env, { ok: true, events: buildEvents(snap, todayKST()).length });
  }
  if (url.pathname === '/notify-test') {
    try { await telegram(env, '✅ 카로그 테스트 알림입니다. 매일 08:00(KST)에 검사·보험·세금·정비 일정을 알려 드립니다.', fetcher); return json(env, { ok: true }); }
    catch (e) { return json(env, { error: e.message }, 502); }
  }
  if (url.pathname === '/run') {
    try { return json(env, { ok: true, ...(await daily(env, todayKST(), fetcher)) }); }
    catch (e) { return json(env, { error: e.message }, 502); }
  }
  return json(env, { error: 'not found' }, 404);
}

export default {
  fetch: (req, env) => handle(req, env),
  scheduled: (event, env, ctx) => ctx.waitUntil(daily(env))
};
