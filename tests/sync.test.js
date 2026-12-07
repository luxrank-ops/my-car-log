/* node --test tests/sync.test.js — 업로드 스냅샷 구성, 시드 마스킹, 기존 데이터 보존 */
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const values = new Map();
global.localStorage = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)), removeItem: k => values.delete(k) };
for (const f of ['core', 'seed', 'manuals', 'library', 'book', 'notice', 'service-rules', 'service', 'db', 'sync']) require('../js/' + f);
beforeEach(async () => { values.clear(); await DB.init(); });

test('공개 시드에는 실제 번호판·차대번호·증권번호가 없다', () => {
  const text = JSON.stringify(SEED.build());
  for (const real of ['26라2388', '91머4445', '25거0986', '8027', '4767', 'BK0420', '송산', '강서구']) assert.ok(!text.includes(real), real);
  assert.deepEqual(SEED.VEHICLES.map(v => v.plate), ['12가3456', '34나5678', '56다7890']);
});

test('기존 기기 데이터는 시드로 덮어쓰지 않는다(빈 DB일 때만 시드)', async () => {
  const s = DB.exportJSON(); s.data.vehicles[0].plate = '내번호0000'; s.data.vehicles[0].odometer = 222222;
  await DB.importJSON(s); await DB.flush();
  await DB.init(); // 앱 재실행
  assert.equal(DB.vehicle('ray').plate, '내번호0000'); assert.equal(DB.vehicle('ray').odometer, 222222);
});

test('스냅샷: 식별정보·금액 제외, 완료 일정 제외, 검사/보험은 차량 필드로, v1 형식', () => {
  const snap = SYNC.snapshot('2026-12-08');
  assert.equal(snap.v, 1); assert.equal(snap.vehicles.length, 3);
  const text = JSON.stringify(snap);
  for (const bad of ['12가3456', 'KNAC', '***', 'premium', 'policy', '288']) assert.ok(!text.includes(bad), bad);
  assert.equal(snap.vehicles[0].inspectionEnd, '2027-01-15'); assert.equal(snap.vehicles[0].insuranceEnd, '2027-05-01');
  assert.ok(snap.items.some(i => i.id === 'r_ray_mileage' && i.date === '2026-12-10'));
  assert.ok(!snap.items.some(i => /보험 만기|정기검사/.test(i.title)));
  assert.ok(snap.items.every(i => /^\d{4}-\d{2}-\d{2}$/.test(i.date)));
});

test('설정: https만, 키 16자 이상, 비우면 꺼짐', () => {
  assert.throws(() => SYNC.setConfig('ftp://x', 'k'.repeat(20)));
  assert.throws(() => SYNC.setConfig('https://a.workers.dev', 'short'));
  SYNC.setConfig('https://a.workers.dev/', 'k'.repeat(20));
  assert.deepEqual(SYNC.config(), { url: 'https://a.workers.dev', key: 'k'.repeat(20) }); assert.equal(SYNC.enabled(), true);
  SYNC.setConfig('', ''); assert.equal(SYNC.enabled(), false);
});

test('ICS 구독 URL은 쓰기 키가 아닌 Worker와 같은 HMAC 읽기 키를 쓴다', async () => {
  const { icsKey } = await import('../worker/src/schedule.js');
  SYNC.setConfig('https://a.workers.dev', 'test-sync-key-0123456789');
  const url = await SYNC.icsUrl();
  assert.equal(url, 'https://a.workers.dev/calendar.ics?key=' + await icsKey('test-sync-key-0123456789'));
  assert.ok(!url.includes('test-sync-key'));
});
