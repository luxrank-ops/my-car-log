/* node --test tests/*.test.js — 6개 워크플로의 데이터 경계와 계산식. 네트워크/실제 기기 데이터 미사용. */
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const values = new Map();
global.localStorage = { getItem: k => values.get(k), setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) };
for (const name of ['core', 'seed', 'manuals', 'library', 'book', 'notice', 'service-rules', 'service', 'db', 'tasks', 'parser', 'ai', 'agent', 'xlsx-export']) require('../js/' + name);
global.XLSX = require('../vendor/xlsx.full.min.js');
const iso = CORE.todayISO, today = '2026-11-29';
CORE.todayISO = d => d == null ? today : iso(d);
const ctx = (vehicleId = 'colorado', focus) => ({ vehicleId, focus, vehicles: DB.vehicles(), today });
const col = 'colorado', tax = 'r_col_tax', imp = 'impala', followId = 'r_imp_recall';
const reminder = (vid, id) => DB.reminders(vid).find(r => r.id === id);
const add = (vid, category, amount, date = today) => DB.saveExpense(vid, { vehicleId: vid, date, amount, title: '직접 기록', category });
const pay = focus => AGENT.handle('환경개선부담금 12,520원 냈어', ctx(col, focus));
beforeEach(async () => { values.clear(); await DB.init(); });
afterEach(async () => { await DB.flush(); });

test('납부 2회 동시 보고 → 일정 하나·미배정 지출 하나 → 명시 차량에 한 번만 배정·집계', async () => {
  const start = BOOK.monthly(); assert.equal(start.total, 122000);
  assert.ok(!(await AGENT.handle('환경개선부담금 12,520원 냈어?', ctx())).changed);
  assert.equal(DB.expenses().length, 0);
  const [a, b] = await Promise.all([pay(), pay()]);
  assert.equal(a.changed, true); assert.equal(b.changed, false); assert.match(b.say, /비용은 어느 차에 넣을까요/);
  const e = DB.paymentFor(col, tax); assert.equal(DB.expenses().length, 1); assert.equal(e.vehicleId, null); assert.equal(e.amount, 12520);
  assert.equal(reminder(col, tax).due, '2026-11-30'); assert.ok(!reminder(col, 'r_col_seize').completedAt);
  assert.equal(BOOK.monthly().total, start.total); assert.equal(BOOK.monthly().pending, 1);
  for (const q of ['레이와 임팔라', '레이?', '99가1234', '레이에 넣지 마']) {
    await AGENT.handle(q, ctx(col, b.focus)); assert.equal(DB.paymentFor(col, tax).vehicleId, null);
  }
  await AGENT.handle('레이', ctx(imp, b.focus)); assert.equal(DB.paymentFor(col, tax).vehicleId, null);
  const assigned = await AGENT.handle('레이에 넣어줘', ctx(col, a.focus)); assert.match(assigned.say, /12,520원/);
  await assert.rejects(DB.assignPayment(col, e.id, imp)); await pay();
  const result = BOOK.monthly(); assert.equal(result.total, 134520); assert.equal(result.pending, 0); assert.equal(result.amounts.tax, 12520);
  assert.equal(result.rows.find(r => r.id === 'ray').total, 134520); assert.equal(result.rows.find(r => r.id === col).total, 0);
  const q = await AGENT.handle('이번 달 세 대에 얼마 썼어?', ctx()); assert.match(q.say, /134,520원/); assert.deepEqual(q.actions, []);
});

test('같은 차량 고지 납부는 실제 납부일에 반영, 영수증 원본·조회 링크·복원·되돌리기', async () => {
  const d = await DB.saveDocument('ray', { title: '보험 안내', text: '보험료 7,000원 납부' });
  const r = await DB.linkDocument('ray', d.id, '', { title: '보험료 납부', due: '2027-01-02', amount: 7000, category: 'insurance', kind: 'tax' });
  const done = await AGENT.handle('어제 보험료 7,000원 냈어', ctx('ray')); assert.ok(done.changed); assert.doesNotMatch(done.say, /어느 차/);
  const e = DB.paymentFor('ray', r.id); assert.deepEqual([e.vehicleId, e.date, e.amount], ['ray', '2026-11-28', 7000]);
  const other = await DB.saveDocument(col, { title: '타 차량 영수증', text: '첨부' });
  await assert.rejects(DB.saveExpense('ray', { ...e, documentId: other.id }, e.id));
  const file = { name: '납부.pdf', dataUrl: 'data:application/pdf;base64,JVBERi0xLjQK' };
  const updated = await DB.saveExpense('ray', e, e.id, { title: '영수증', text: '납부 7000원', file });
  const backup = DB.exportJSON(); await DB.reset(); await DB.importJSON(backup); await DB.init();
  assert.equal(DB.documents('ray').find(x => x.id === updated.documentId).file.dataUrl, file.dataUrl);
  assert.equal(DB.documents('ray').filter(x => x.reminderId === r.id).length, 2); assert.equal(BOOK.monthly().amounts.insurance, 7000);
  await DB.setReminderDone('ray', r.id, false); assert.equal(DB.expenses().length, 0); assert.equal(DB.documents('ray').length, 2);
  assert.equal(BOOK.monthly().amounts.insurance, 0);
});

test('지출/첨부 저장 실패 롤백과 타 차량 기록 보존, 중복 납부 백업 거부', async () => {
  await pay(); const e = await DB.assignPayment(col, DB.paymentFor(col, tax).id, 'ray');
  const write = localStorage.setItem; localStorage.setItem = () => { throw Error('quota'); };
  try {
    await assert.rejects(DB.setReminderDone(col, tax, false)); assert.ok(reminder(col, tax).completedAt);
    await assert.rejects(DB.saveExpense(col, { ...e, amount: 1 }, e.id, { title: '영수증', text: '본문' }));
    assert.equal(DB.documents(col).length, 0); assert.equal(DB.expenses()[0].amount, 12520);
  } finally { localStorage.setItem = write; }
  const bad = DB.exportJSON(); bad.data.expenses.push({ ...e, id: 'double' }); await assert.rejects(DB.importJSON(bad));
  DB.removeVehicle(col); assert.equal(DB.expenses()[0].vehicleId, 'ray'); assert.ok(!DB.expenses()[0].reminderId); assert.equal(BOOK.monthly().amounts.tax, 12520);
  const clean = DB.exportJSON(); await DB.importJSON(clean);
});

test('월 정산: 5분류·전월 증감·최대 증가·등록 대수, 증권/명세서 총액을 중복 합산하지 않음', async () => {
  const v = DB.addVehicle({ name: '네 번째' });
  await add(imp, 'other', 10000); await add(v.id, 'insurance', 35000);
  await add(imp, 'other', 2000, '2026-10-01');
  const r = BOOK.monthly(); assert.equal(r.rows.length, 4);
  assert.deepEqual(r.amounts, { fuel: 122000, maint: 0, insurance: 35000, tax: 0, other: 10000 });
  assert.equal(r.total, 167000); assert.equal(r.delta, 167000 - (110000 + 421344 + 2000));
  assert.equal(r.largest, 'insurance'); assert.equal(r.changes.other, 8000); assert.equal(r.perKm, null);
  assert.equal(BOOK.monthly('2025-11').amounts.maint, 500000);
  assert.match(AI.answer('이번 달 세 대에 얼마 썼어?', 'ray').text, /차량 4대/);
  assert.equal(BOOK.monthly('2026-01').prev, '2025-12');
  const x = XLSX.utils.sheet_to_json(EXPORT.buildWorkbook().Sheets['납부·기타지출']); assert.equal(x.length, 3);
});

test('원/km은 실제 월 경계 자료가 있는 범위만: 추정값·역행·삭제한 원본 불인정', async () => {
  const v = DB.addVehicle({ name: '거리 검증' });
  const f = (date, odo, extra) => DB.addFuel({ vehicleId: v.id, date, odometer: odo, amount: 10000, ...extra });
  f('2026-10-31', 1000); f('2026-11-15', 1080); assert.equal(BOOK.monthly(undefined, v.id).perKm, null);
  const last = f(today, 1200, { odometerEstimated: true }); assert.equal(BOOK.monthly(undefined, v.id).perKm, null);
  DB.updateFuel(last.id, { odometerEstimated: false }); assert.equal(BOOK.monthly(undefined, v.id).perKm, 100); assert.equal(BOOK.monthly().perKm, null);
  const wrong = f('2026-11-20', 800); assert.equal(BOOK.monthly(undefined, v.id).perKm, null);
  DB.removeFuel(wrong.id); DB.removeFuel(last.id); assert.equal(BOOK.monthly(undefined, v.id).perKm, null);
});

test('고지/증권 추출은 읽기 전용; 발행일·복수 금액·모호한 차량 불추측, 명시 확인 후 기존 일정 하나에 연결', async () => {
  const body = '91머4445 발행일 2026-11-01 환경개선부담금 납부 기한 2026년 11월 30일, 합계 12,520원';
  const d = NOTICE.draft('11월 고지서', body, 'ray'); assert.equal(d.vehicleId, col); assert.equal(d.due, '2026-11-30'); assert.equal(d.amount, 12520);
  assert.equal(NOTICE.suggest(d, DB.linkableReminders(col)).id, tax);
  const amb = NOTICE.draft('고지서', '99가1234 / 발행 2026-11-05 / 세액 7,100원 수수료 100원', 'ray');
  assert.equal(amb.amount, null); assert.equal(amb.due, ''); assert.equal(amb.vehicleId, '');
  assert.equal(NOTICE.draft('고지서', '레이 콜로라도 납부기한 2026-02-31', 'ray').due, '');
  const doc = await DB.saveDocument(col, { title: '11월 고지서', text: body }); const n = DB.reminders(col).length;
  assert.ok(!doc.reminderId); assert.equal(DB.expenses().length, 0);
  const corrected = { ...d, title: '환경개선부담금 납부', due: '2026-12-01', amount: 12000, updateExisting: true };
  const r = await DB.linkDocument(col, doc.id, tax, corrected); assert.equal(r.amount, 12000); assert.equal(r.due, corrected.due); assert.equal(DB.reminders(col).length, n);
  assert.equal(r.note, '다른 차량분 · 미납 시 압류 유지'); assert.ok(!r.completedAt);
  const policy = NOTICE.draft('보험증권', '레이 보험기간 2026.3.24 ~ 2027.3.24 보험료 288,430원', col);
  assert.equal(policy.due, '2027-03-24'); assert.equal(policy.vehicleId, 'ray'); assert.equal(policy.amount, 288430);
  const pd = await DB.saveDocument('ray', { title: '증권', text: '기간' }); const match = NOTICE.suggest(policy, DB.linkableReminders('ray'));
  assert.ok(match.virtual); await DB.linkDocument('ray', pd.id, match.id); await DB.linkDocument('ray', pd.id, match.id);
  assert.equal(AI.dues('ray').filter(r => r.title === '보험 만기').length, 1); assert.equal(DB.expenses().length, 0);
});

test('캘린더: 종일 기한/배타적 종료일·동일 UID·D−7/D−1·ICS 이스케이프와 한글 바이트 폴딩', () => {
  const v = DB.vehicle(col), r = { ...reminder(col, tax), due: '2026-12-31', title: '고지서,;\\\r\n' + '한글'.repeat(45) };
  const ics = NOTICE.calendar(v, r); assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  assert.ok(ics.split('\r\n').every(l => Buffer.byteLength(l) <= 75)); const flat = ics.replaceAll('\r\n ', '');
  assert.ok(flat.includes('고지서\\,\\;\\\\\\n')); assert.match(flat, /DTSTART;VALUE=DATE:20261231/); assert.match(flat, /DTEND;VALUE=DATE:20270101/);
  assert.match(flat, /TRIGGER:-P7D/); assert.match(flat, /TRIGGER:-P1D/); assert.equal(flat.match(/BEGIN:VALARM/g).length, 2);
  assert.equal(ics.match(/UID:.*/)[0], NOTICE.calendar(v, { ...r, due: '2027-01-02' }).match(/UID:.*/)[0]);
  assert.ok(!ics.includes(v.plate) && !ics.includes(v.vin)); assert.throws(() => NOTICE.calendar(DB.vehicle('ray'), r));
});

test('가득→부분→가득: 시작량 제외, 마지막 포함. 합산 가중연비/구간원가 및 엑셀 숫자', () => {
  const v = DB.addVehicle({ name: '실측차' });
  for (const [i, type, odo, liters, amount] of [[1, 'full', 1000, 5, 9000], [2, 'partial', null, 10, 12000], [3, 'full', 1360, 20, 24000], [4, 'full', 1560, 40, 72000]]) {
    DB.addFuel({ vehicleId: v.id, date: '2026-11-0' + i, fillType: type, odometer: odo, liters, amount });
  }
  const s = AI.fuelStats(v.id); assert.deepEqual(s.rows.map(r => r.eco), [null, null, 12, 5]); assert.equal(s.avgEco, 560 / 70);
  assert.equal(s.rows[2].costPerKm, 100); assert.equal(s.rows[2].intervalLiters, 30); assert.equal(s.monthAmount, 117000);
  assert.ok(AI.fuelAnomaly(v.id).flagged); assert.ok(!AI.fuelAnomaly('ray').flagged); assert.equal(AI.fuelStats('ray').avgEco, null);
  const rows = XLSX.utils.sheet_to_json(EXPORT.buildWorkbook().Sheets['주유기록']).filter(x => x['구간 연비(km/L)']);
  assert.deepEqual(rows.map(x => x['구간 연비(km/L)']), [12, 5]);
  DB.addFuel({ vehicleId: v.id, date: today, liters: 10, amount: 18000 }); assert.ok(!AI.fuelAnomaly(v.id).flagged); assert.equal(BOOK.monthly(undefined, v.id).total, 135000);
  assert.equal(PARSER.parse('6만원 가득 주유').fillType, 'full'); assert.equal(PARSER.parse('6만원 부분 주유').fillType, 'partial'); assert.equal(PARSER.parse('6만원 주유').fillType, 'unknown');
});

test('미확인 채움·수량 누락·역행·추정 계기판은 연비 기준에서 제외, 다음 가득부터 복구', () => {
  const full = (odo, liters = 10) => ({ fillType: 'full', odometer: odo, liters });
  for (const bad of [{ fillType: 'unknown', liters: 20 }, { fillType: 'partial', liters: null }, { fillType: 'partial', odometer: 80, liters: 2 }, full(null), { ...full(150), odometerEstimated: true }]) {
    const rows = BOOK.fuelRows([full(100), bad, full(200), full(300)]); assert.deepEqual(rows.map(r => r.eco), [null, null, null, 10]);
  }
});

test('정비 이력은 요청 차량·부품만 반환하고 명세서 링크는 같은 차량만, 식별번호와 원본을 제외', async () => {
  const v = DB.vehicle('ray'), doc = await DB.saveDocument(imp, { title: '타 차량 비공개 명세', text: '원본 내용' });
  DB.updateMaint('m_ray_2610_1', { shop: '센터 ' + v.plate, partName: '디스크 ' + v.vin, statementId: doc.id });
  const a = await AGENT.handle('레이 브레이크 이력 보여줘', ctx());
  assert.equal(a.bookLink.vid, 'ray'); assert.equal(BOOK.serviceHistory('ray', '브레이크').rows.length, 4);
  for (const s of ['2026-10-26', '140,895km', '캘리퍼', '2026-11-25', 'BK0420-2026-3-005334', '개인 정비 메모']) assert.ok(a.say.includes(s), s);
  for (const s of [v.plate, v.vin, '발전기', '보험', '타 차량 비공개 명세', '원본 내용']) assert.ok(!a.say.includes(s), s);
  assert.equal(BOOK.serviceHistory(imp, '브레이크').rows.length, 0);
});

test('무상수리 통지는 공식 리콜 아님, 확인일/결과와 예약·완료 독립, 다른 차 수정 및 막연한 보고 금지', async () => {
  const orig = reminder(imp, followId), f = orig.followUp; assert.deepEqual([f.type, f.stage, f.checkedOn, f.result], ['service', 'check', '', '']);
  const a = await AGENT.handle('임팔라 조수석 감지센서 확인했어', ctx()); assert.ok(!a.changed); assert.ok(!orig.completedAt); assert.match(a.say, /실시간 조회 결과가 아닙니다/);
  await assert.rejects(DB.setReminderDone(imp, followId, true)); await assert.rejects(DB.saveFollowUp('ray', followId, { ...orig, ...f }));
  await assert.rejects(DB.saveFollowUp(imp, followId, { ...orig, ...f, result: '조회함' }));
  const data = { ...f, title: orig.title, due: orig.due, checkedOn: today, result: '화면 결과: 제조사 문의 안내' };
  await DB.saveFollowUp(imp, followId, { ...data, stage: 'booked', bookedOn: '2026-12-04' });
  assert.equal(AI.dues(imp).find(r => r.id === followId).date, '2026-12-04');
  const r = await DB.saveFollowUp(imp, followId, { ...data, stage: 'done', bookedOn: '2026-12-04' });
  assert.ok(r.completedAt); assert.ok(!AI.dues(imp).some(x => x.id === followId)); assert.equal(r.followUp.checkedOn, today); assert.equal(r.followUp.result, data.result);
  const bk = DB.exportJSON(); await DB.reset(); await DB.importJSON(bk); assert.deepEqual(reminder(imp, followId).followUp, r.followUp);
});

test('v4 마이그레이션: 과거 완료는 지출/리콜 완료로 추정하지 않고 기존 값과 통지 이력 보존', async () => {
  const old = DB.exportJSON(); old.data.meta.schema = 4; delete old.data.expenses;
  old.data.fuelLogs.forEach(l => delete l.fillType); const paid = old.data.reminders.find(r => r.id === tax); paid.completedAt = '2026-10-01 09:00';
  const r = old.data.reminders.find(r => r.id === followId); delete r.followUp; r.kind = 'recall'; r.completedAt = '2026-10-02 10:00';
  await DB.importJSON(old); await DB.init(); assert.equal(DB.getState().meta.schema, 6); assert.equal(DB.expenses().length, 0); assert.equal(reminder(col, tax).completedAt, paid.completedAt);
  assert.ok(DB.fuelLogs().every(l => l.fillType === 'unknown')); const f = reminder(imp, followId);
  assert.equal(f.kind, 'service'); assert.equal(f.followUp.stage, 'check'); assert.equal(f.previousTaskCompletedAt, '2026-10-02 10:00'); assert.ok(!f.completedAt);
});
