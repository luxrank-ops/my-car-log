/* node --test tests/worker.test.mjs — Worker 일정 계산·D-day·중복 방지·ICS·인증 (네트워크 불필요) */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEvents, stageFor, dueAlerts, runDaily, buildICS, icsKey, validateSnapshot, todayKST, diffDays } from '../worker/src/schedule.js';
import { handle, daily } from '../worker/src/index.js';

const snap = {
  v: 1,
  vehicles: [
    { id: 'ray', name: '레이', inspectionEnd: '2027-01-15', insuranceEnd: '2026-05-01', taxMode: 'split' },
    { id: 'col', name: '콜로라도', inspectionEnd: '2027-04-20', insuranceEnd: '2027-05-01', taxMode: 'annual' },
    { id: 'imp', name: '임팔라', taxMode: 'none' }
  ],
  items: [
    { id: 'r1', vehicleId: 'ray', kind: 'reminder', title: '마일리지 사진 등록', date: '2026-12-10' },
    { id: 'r2', vehicleId: 'ray', kind: 'reminder', title: '완료된 일', date: '2026-12-11', done: true },
    { id: 'svc-oil', vehicleId: 'col', kind: 'service', title: '엔진오일 교환', date: '2027-01-08' }
  ],
  kmDue: [{ vehicleId: 'imp', title: '타이어 위치 교환', status: 'due', remainKm: 0, cycle: '["imp","tire"]' }]
};
const memKV = () => { const m = new Map(); return { m, get: async k => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; };

test('반복 규칙: 자동차세 6·12월, 1월 연납, 보험 매년 갱신, 연납/없음 모드, 완료 제외', () => {
  const ev = buildEvents(snap, '2026-12-08');
  const t = id => ev.filter(e => e.uid.startsWith(id)).map(e => e.date);
  assert.deepEqual(t('tax-2h-ray'), ['2026-12-31', '2027-12-31']);
  assert.deepEqual(t('tax-1h-ray'), ['2027-06-30']);
  assert.deepEqual(t('tax-annual-ray'), ['2027-01-31']);
  assert.deepEqual(t('tax-1h-col'), []); assert.deepEqual(t('tax-annual-col'), ['2027-01-31']);
  assert.ok(!ev.some(e => e.uid.includes('-imp-') && e.kind === 'tax'));
  assert.deepEqual(t('ins-ray'), ['2027-05-01']); // 지난 만기 2026-05-01 → 매년 갱신
  assert.deepEqual(t('ins-col'), ['2027-05-01']);
  assert.ok(t('insp-ray').includes('2027-01-15'));
  assert.ok(ev.some(e => e.title === '레이 마일리지 사진 등록'));
  assert.ok(!ev.some(e => e.title.includes('완료된 일')));
  assert.ok(ev.every((e, i) => i === 0 || ev[i - 1].date <= e.date));
});

test('D-day 단계: D-30·D-7·D-1·당일·연체(D+1, 이후 7일마다, 8주까지)', () => {
  const T = '2026-12-08';
  assert.equal(stageFor('2027-01-07', T), 'd30'); assert.equal(stageFor('2026-12-15', T), 'd7');
  assert.equal(stageFor('2026-12-09', T), 'd1'); assert.equal(stageFor('2026-12-08', T), 'd0');
  assert.equal(stageFor('2026-12-07', T), 'over0'); assert.equal(stageFor('2026-11-30', T), 'over1');
  assert.equal(stageFor('2026-12-06', T), null); assert.equal(stageFor('2026-12-14', T), null);
  assert.equal(stageFor('2026-10-01', T), null);
  assert.equal(diffDays('2027-03-01', '2027-02-28'), 1); assert.equal(diffDays('2028-03-01', '2028-02-28'), 2);
  assert.equal(todayKST(Date.parse('2026-12-07T23:00:00Z')), '2026-12-08'); // cron 23:00 UTC = 08:00 KST
});

test('하루 점검: 한 번에 묶어 발송, 같은 날 재실행·다음 날에도 같은 단계 중복 없음, 발송 실패 시 기록 안 함', async () => {
  const kv = memKV(), sent = [];
  // 2026-12-01: 레이 일정 D-9(없음), 세금 12-31 D-30
  let r = await runDaily({ snapshot: snap, today: '2026-12-01', kv, send: async t => sent.push(t) });
  assert.equal(r.sent, 2); // D-30 세금 + 거리 도래 1건
  assert.match(sent[0], /D-30.*자동차세 2기분/); assert.match(sent[0], /거리 도래.*타이어/);
  r = await runDaily({ snapshot: snap, today: '2026-12-01', kv, send: async t => sent.push(t) });
  assert.equal(r.sent, 0); assert.equal(sent.length, 1);
  // 발송 실패 → 기록하지 않아 다음 실행에서 다시 시도
  const kv2 = memKV();
  await assert.rejects(runDaily({ snapshot: snap, today: '2026-12-09', kv: kv2, send: async () => { throw new Error('x'); } }));
  assert.equal(kv2.m.size, 0);
  r = await runDaily({ snapshot: snap, today: '2026-12-09', kv: kv2, send: async t => sent.push(t) });
  assert.ok(r.sent >= 1); assert.match(sent.at(-1), /\[D-1\] 레이 마일리지/);
  // 마감일이 바뀌면 새 일정으로 다시 알림
  const moved = { ...snap, items: [{ ...snap.items[0], date: '2026-12-10' }] };
  assert.equal(dueAlerts(buildEvents(moved, '2026-12-09'), '2026-12-09').filter(a => a.uid.includes('r1')).length, 1);
  assert.equal(await runDaily({ snapshot: null, today: '2026-12-09', kv: kv2, send: async () => {} }).then(x => x.reason), 'no-snapshot');
});

test('ICS: CRLF, 종일 일정, 이스케이프, 75바이트 접기, 고정 UID', () => {
  const ics = buildICS(buildEvents({ v: 1, vehicles: [{ id: 'a', name: '차; 이름, 긴 이름'.repeat(4), inspectionEnd: '2027-01-15' }] }, '2026-12-08'), '2026-12-08T00:00:00.000Z');
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n')); assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  assert.match(ics, /DTSTART;VALUE=DATE:20270115\r\nDTEND;VALUE=DATE:20270116/);
  assert.match(ics, /UID:insp-a-2027-01-15@my-car-log/); assert.match(ics, /DTSTAMP:20261208T000000Z/);
  assert.match(ics, /차\\; 이름\\, 긴/);
  for (const line of ics.split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75, line);
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, (ics.match(/END:VEVENT/g) || []).length);
});

test('Worker 라우트: 키 인증, 스냅샷 검증·저장, ICS 읽기 키, 텔레그램 테스트, 수동 점검', async () => {
  const kv = memKV(), calls = [];
  const env = { SYNC_KEY: 'test-sync-key-0123456789', TELEGRAM_BOT_TOKEN: 'T', TELEGRAM_CHAT_ID: '1', CARLOG: kv };
  const fakeFetch = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 200 }; };
  const req = (path, { method = 'POST', key, body } = {}) => new Request('https://w.example' + path, { method, headers: key ? { 'X-Sync-Key': key } : {}, body });
  assert.equal((await handle(req('/sync', { body: '{}' }), env)).status, 401);
  assert.equal((await handle(req('/sync', { key: 'wrong-key-wrong-key-xx', body: '{}' }), env)).status, 401);
  assert.equal((await handle(req('/sync', { key: env.SYNC_KEY, body: '{"v":2}' }), env)).status, 400);
  assert.equal((await handle(req('/sync', { key: env.SYNC_KEY, body: 'x'.repeat(300000) }), env)).status, 413);
  const ok = await handle(req('/sync', { key: env.SYNC_KEY, body: JSON.stringify(snap) }), env);
  assert.equal(ok.status, 200); assert.ok((await ok.json()).events > 0); assert.ok(kv.m.get('snapshot'));
  assert.equal((await handle(req('/calendar.ics?key=' + env.SYNC_KEY, { method: 'GET' }), env)).status, 403); // 쓰기 키로는 열 수 없음
  const rk = await icsKey(env.SYNC_KEY); assert.match(rk, /^[0-9a-f]{32}$/);
  const cal = await handle(req('/calendar.ics?key=' + rk, { method: 'GET' }), env);
  assert.equal(cal.status, 200); assert.match(cal.headers.get('Content-Type'), /text\/calendar/); assert.match(await cal.text(), /자동차세/);
  assert.equal((await handle(req('/notify-test', { key: env.SYNC_KEY }), env, fakeFetch)).status, 200);
  assert.equal(calls[0].body.chat_id, '1'); assert.match(calls[0].url, /api\.telegram\.org\/botT\/sendMessage/);
  assert.equal((await handle(req('/notify-test', { key: env.SYNC_KEY }), { ...env, TELEGRAM_CHAT_ID: '' }, fakeFetch)).status, 502);
  assert.equal((await handle(new Request('https://w.example/sync', { method: 'OPTIONS' }), env)).status, 204);
  await daily(env, '2026-12-01', fakeFetch); const n = calls.length;
  await daily(env, '2026-12-01', fakeFetch); assert.equal(calls.length, n); // 중복 없음
  assert.equal(validateSnapshot({ v: 1, vehicles: [{}] }), 'vehicle.id 필요');
});
