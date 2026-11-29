/* node --test tests/calendar.test.js — 읽기 전용 월 보기 / 같은 차량 원본만 수정 / 오프라인 복원 */
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const data = new Map();
const storage = { getItem: k => data.get(k), setItem: (k, v) => data.set(k, v) };
for (const name of ['core', 'seed', 'library', 'book', 'notice', 'service-rules', 'service', 'db', 'calendar', 'manuals', 'tasks', 'parser', 'ai', 'agent']) require('../js/' + name);
const M = CAR_CALENDAR, today = '2026-11-29', iso = CORE.todayISO;
CORE.todayISO = d => d == null ? today : iso(d);
beforeEach(async () => { data.clear(); global.localStorage = storage; await DB.init(); });
afterEach(async () => { global.localStorage = storage; await DB.flush(); });
const entries = (month, vid) => M.month(month, vid).entries;
const on = (date, vid) => entries(date.slice(0, 7), vid).filter(e => e.date === date);
const draft = { title: '방문 예약', due: '2026-12-01', time: '09:15', note: '부산 정비소' };
const state = () => structuredClone(DB.getState());

test('현지 달력의 일요일 시작·4/5/6주·윤년·연말 경계, 잘못된 연월 거부', () => {
  for (const [month, count, pad, size] of [['2026-02', 28, 0, 28], ['2024-02', 29, 4, 35], ['2026-08', 31, 6, 42], ['2026-12', 31, 2, 35]]) {
    const grid = M.cells(month), dates = grid.filter(Boolean);
    assert.equal(grid.length, size); assert.equal(grid.indexOf(dates[0]), pad);
    assert.equal(new Set(dates).size, count); assert.equal(dates[0], month + '-01'); assert.equal(dates.at(-1), month + '-' + count);
    assert.ok(dates.every(d => d.startsWith(month) && BOOK.validDate(d)));
  }
  for (const bad of ['2026-00', '2026-13', '2026-2', '2026-11-20', '', null]) assert.deepEqual(M.month(bad), { days: [], entries: [], monthOnly: [] });
  assert.equal(CORE.addMonths('2026-12-31', 1), '2027-01-31'); assert.equal(CORE.addMonths('2028-01-31', 1), '2028-02-29');
});

test('원장 월 투영: 오래된 이력·실부담/자료 부족·보증 묶음·보험·검사, 조회로 원본/지출을 만들지 않음', () => {
  const before = state();
  assert.equal(on('2017-03-17', 'impala')[0].id, 'm_imp_1703');
  assert.doesNotMatch(on('2017-03-17', 'impala')[0].note, /0원/);
  assert.match(on('2025-11-13', 'colorado')[0].note, /500,000원/);
  assert.equal(on('2026-10-26', 'ray').filter(e => e.group === 'maint').length, 4);
  const nov = entries('2026-11', 'ray'); assert.equal(nov.filter(e => e.group === 'fuel').length, 2);
  assert.match(nov.find(e => e.origin === 'warranty').title, /4건/); assert.ok(!AI.dues('ray').some(d => d.kind === 'warranty'));
  assert.equal(on('2026-12-27', 'ray')[0].origin, 'inspection'); assert.deepEqual(on('2026-12-27', 'colorado'), []);
  assert.deepEqual(on('2027-03-24').map(e => e.vehicleId).sort(), ['colorado','ray']);
  assert.ok(on('2027-03-24').every(e => e.virtual)); assert.deepEqual(entries('2026-11','없는 차량'), []);
  assert.deepEqual(DB.getState(), before);
});

test('보험 가상 일정은 자료 연결 뒤 중복 없음. 동명 내 일정이나 다른 차량의 완료가 보험 만기를 숨기지 않음', async () => {
  const date = '2027-03-24', vid = 'ray', p = BOOK.policyDeadline(DB.vehicle(vid));
  const r = await DB.saveAppointment(vid, { title: p.title, due: date });
  assert.equal(on(date, vid).length, 2); assert.equal(on(date, vid).filter(e => e.tag === '보험 만기').length, 1);
  assert.equal(AI.dues(vid).some(d => d.id === r.id), false); // 먼 일반 일정은 홈의 60일 창 밖
  const doc = await DB.saveDocument(vid, { title: '차량 증권', text: '보험 만기 확인' });
  await DB.linkDocument(vid, doc.id, p.id); const linked = on(date, vid).filter(e => e.tag === '보험 만기');
  assert.equal(linked.length, 1); assert.equal(linked[0].id, p.id); assert.equal(linked[0].virtual, false);
  await DB.setReminderDone(vid, p.id, true);
  assert.ok(on(date, vid).find(e => e.id === p.id).completedAt); assert.equal(on(date, 'colorado')[0].completedAt, null);
  assert.ok(!AI.dues(vid).some(d => d.id === p.id)); assert.equal(DB.documents(vid)[0].reminderId, p.id);
});

test('정비: 월 단위는 날짜 미정, km 단독·조건부·운행 전은 날짜 없음, 실제 기준일/원본 수정 즉시 반영', async () => {
  const key = 'order:brake_fluid:replace', source = 'm_ray_2610_3';
  assert.equal(M.month('2028-10','ray').monthOnly[0].date, null); assert.equal(M.month('2028-10','ray').monthOnly[0].id, key);
  assert.deepEqual(entries('2028-10','ray'), []);
  DB.updateMaint(source, { nextDate: '2027-01-05', nextMonthOnly: false });
  assert.deepEqual(M.month('2028-10','ray').monthOnly, []); assert.equal(on('2027-01-05','ray')[0].id, key);
  DB.updateMaint(source, { nextDate: null }); assert.deepEqual(on('2027-01-05','ray'), []);
  await DB.saveServiceBase('ray','engine_oil:replace', { km: 126545 }); DB.updateVehicle('ray', { dailyServiceAlert: true });
  assert.ok(SERVICE.fleetDue().some(r => r.vehicleId === 'ray'));
  assert.ok(!entries('2026-11','ray').some(e => e.origin === 'service'));
  await DB.saveServiceBase('impala','wiper:inspect',{ date: '2026-05-29' });
  assert.match(on(today, 'impala').find(e => e.id === 'wiper:inspect').title, /점검/);
  assert.ok(!entries('2026-11','ray').some(e => e.id === 'wiper:inspect'));
});

test('예약일은 확인 기한 대신 한 번만, 확인일은 정비 완료일로 만들지 않음. 납부 기한과 실제 지출은 다른 날·차량 가능', async () => {
  const r = DB.reminders('impala')[0];
  await DB.saveFollowUp('impala', r.id, { ...r.followUp, title: r.title, due: '2026-12-20', stage: 'booked', bookedOn: '2026-12-04', checkedOn: today });
  assert.equal(on('2026-12-04','impala')[0].tag,'후속 관리'); assert.deepEqual(on('2026-12-20','impala'), []); assert.deepEqual(on(today,'impala'), []);
  const id = 'r_col_tax', { expense } = await DB.setReminderDone('colorado', id, true);
  assert.equal(entries('2026-11').filter(e => e.origin === 'expense').length, 0);
  await DB.assignPayment('colorado', expense.id, 'ray');
  assert.ok(on('2026-11-30', 'colorado').find(e => e.id === id).completedAt);
  const paid = on(today, 'ray').find(e => e.origin === 'expense'); assert.equal(paid.evidenceVehicleId, 'colorado'); assert.match(paid.note, /12,520원/);
  assert.equal(on(today, 'colorado').length, 0); await DB.setReminderDone('colorado', id, false);
  assert.deepEqual(on(today, 'ray'), []); assert.equal(on('2026-11-30','colorado')[0].completedAt, null);
});

test('내 일정 CRUD/완료/되돌리기: 원본 id 유지, 잘못된 입력·차량·원본 종류는 거부, 완료가 지출을 추가하지 않음', async () => {
  const initial = DB.reminders().length;
  for (const bad of [{ due: '2026-02-29' }, { title: '  ' }, { title: 'a'.repeat(101) }, { time: '24:00' }, { time: '9:5' }, { note: 'a'.repeat(1001) }])
    await assert.rejects(DB.saveAppointment('ray', { ...draft, ...bad }));
  await assert.rejects(DB.saveAppointment('없음', draft)); await assert.rejects(DB.saveAppointment('colorado', draft, 'r_col_tax'));
  assert.equal(DB.reminders().length, initial);
  const r = await DB.saveAppointment('ray', { ...draft, title: ' 주차요금 납부 확인 ' }); assert.equal(r.title,'주차요금 납부 확인');
  await assert.rejects(DB.removeAppointment('impala', r.id)); await assert.rejects(DB.saveAppointment('impala', draft, r.id));
  await assert.rejects(DB.removeAppointment('colorado','r_col_tax'));
  const edited = await DB.saveAppointment('ray', { ...r, due: '2027-01-04', time: '10:00' }, r.id);
  assert.equal(r.id, edited.id); assert.deepEqual(on(draft.due, 'ray'), []);
  await DB.setReminderDone('ray', r.id, true); assert.ok(on(edited.due,'ray')[0].completedAt); assert.deepEqual(DB.expenses(), []);
  await assert.rejects(DB.saveAppointment('ray', draft, r.id)); await DB.setReminderDone('ray', r.id, false);
  const backup = DB.exportJSON(); await DB.reset(); await DB.importJSON(backup); await DB.init();
  assert.equal(on(edited.due,'ray')[0].time,'10:00'); assert.equal(DB.reminders().length, initial + 1);
  await DB.removeAppointment('ray', r.id); assert.equal(DB.reminders().length, initial); assert.deepEqual(on(edited.due,'ray'), []);
});

test('연결 문서·차량별 같은 id 보존, 저장 실패 시 편집/삭제 원자적 롤백, 잘못된 백업으로 기존 자료를 바꾸지 않음', async () => {
  const r = await DB.saveAppointment('ray', draft), b = DB.exportJSON(); b.data.reminders.push({ ...r, vehicleId: 'impala' }); await DB.importJSON(b);
  for (const vid of ['ray','impala']) {
    const doc = await DB.saveDocument(vid,{ title: '첨부', text: '예약 확인서' }); await DB.linkDocument(vid, doc.id, r.id);
    await assert.rejects(DB.linkDocument(vid, doc.id, r.id, { ...draft, updateExisting: true }));
  }
  const before = state(); global.localStorage = { ...storage, setItem() { throw Error('quota'); } };
  await assert.rejects(DB.saveAppointment('ray',{ ...draft, time: '15:00' },r.id)); await assert.rejects(DB.removeAppointment('ray',r.id));
  assert.deepEqual(DB.getState(), before); global.localStorage = storage;
  for (const patch of [{ time: 'not-a-time' }, { completedAt: 12345 }, { id: r.id }, { id: BOOK.policyDeadline(DB.vehicle('ray')).id }]) {
    const invalid = DB.exportJSON(); invalid.data.reminders.push({ ...r, id: 'backup-new', ...patch });
    await assert.rejects(DB.importJSON(invalid)); assert.deepEqual(DB.getState(),before);
  }
  await DB.removeAppointment('ray',r.id); assert.equal(DB.documents('ray')[0].reminderId,null); assert.equal(DB.documents('impala')[0].reminderId,r.id);
  assert.ok(on(draft.due,'impala').some(e => e.id === r.id)); assert.ok(!on(draft.due,'ray').some(e => e.id === r.id));
});

test('같은 날 종일 → 시각순, 네이티브 .ics는 종일/현지 시각 구분, 로컬 비서는 달력 탭으로 이동', async () => {
  for (const time of ['18:00','', '07:30']) await DB.saveAppointment('ray',{ ...draft, time });
  assert.deepEqual(on(draft.due,'ray').map(e => e.time), ['', '07:30','18:00']);
  for (const r of DB.reminders('ray').filter(BOOK.isAppointment)) {
    const ics = NOTICE.calendar(DB.vehicle('ray'),r);
    if (r.time) { assert.ok(ics.includes('DTSTART:20261201T' + r.time.replace(':','') + '00\r\n')); assert.doesNotMatch(ics,/DTSTART;VALUE=DATE/); }
    else assert.match(ics,/DTSTART;VALUE=DATE:20261201\r\nDTEND;VALUE=DATE:20261202/);
    assert.equal((ics.match(/BEGIN:VALARM/g) || []).length, 2);
  }
  const result = await AGENT.handle('달력 열어줘', { vehicles: DB.vehicles(), vehicleId: 'ray', today });
  assert.deepEqual(result.actions,[{ do: 'navigate', tab: 'calendar' }]);
});
