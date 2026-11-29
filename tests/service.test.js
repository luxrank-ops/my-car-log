/* node --test tests/service.test.js — 설명서와 명세서, 실측 기록만 사용. 실제 차량/외부 호출 없음. */
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const data = new Map();
global.localStorage = { getItem: k => data.get(k), setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
for (const m of ['core','seed','manuals','library','book','notice','service-rules','service','db','tasks','parser','ai','agent','xlsx-export']) require('../js/' + m);
global.XLSX = require('../vendor/xlsx.full.min.js');
const originalISO = CORE.todayISO, today = '2026-11-29';
CORE.todayISO = d => d == null ? today : originalISO(d);
beforeEach(async () => { data.clear(); await DB.init(); });
afterEach(async () => { await DB.flush(); });
const oil = 'engine_oil:replace', ray = 'ray', col = 'colorado', imp = 'impala';
const row = (vid, id = oil, date = today) => SERVICE.rows(vid, date).find(r => r.id === id);
const work = (vehicleId, itemKey, date, odometer, serviceAction = 'replace', extra = {}) => DB.addMaint({ vehicleId, itemKey, date, odometer, serviceAction, item: '직접 확인한 작업', ...extra });
const point = (vehicleId, date, odometer, extra = {}) => DB.addFuel({ vehicleId, date, odometer, ...extra });
const base = (vid, id, date, km, first) => DB.saveServiceBase(vid, id, { date, km, first });
const source = '보유 설명서 · 가상 시험 차량 · 7-10쪽';

test('연식/엔진별 통상·가혹, 작업 종류와 조건부 기준 분리, 근거 없는 차에는 제조사 주기 없음', () => {
  assert.deepEqual(SERVICE.fleetDue(), []); // 출고일부터 교체하지 않았다고 추정하지 않는다.
  assert.deepEqual([row(ray).km, row(ray).months], [15000, 12]);
  DB.updateVehicle(ray, { serviceMode: 'severe' }); assert.deepEqual([row(ray).km, row(ray).months], [7500, 6]);
  for (const vid of [col, imp]) {
    assert.equal(row(vid).km, null); assert.equal(row(vid).months, 12); assert.equal(row(vid).monitor, true);
    assert.equal(row(vid, 'tire:rotate').km, 12000); assert.equal(row(vid, 'tire:replace'), undefined);
    assert.equal(row(vid, 'wiper:inspect').months, 6); assert.equal(row(vid, 'brake_pad:replace'), undefined);
    assert.equal(row(vid, 'air_filter:inspect').months, 12);
    assert.equal(row(vid, 'air_filter:replace').months, 48); assert.equal(row(vid, 'daily_check:inspect').status, 'condition');
    assert.ok(SERVICE.rows(vid).every(r => r.source && r.url.startsWith('https://')));
  }
  assert.equal(row(ray, 'cabin_filter:replace').status, 'verify'); assert.equal(row(ray, 'cabin_filter:replace').km, null);
  assert.deepEqual([row(imp,'shift_lock:inspect').km, row(imp,'shift_lock:inspect').months],[12000,12]);
  assert.equal(row(col, 'brake_fluid:replace').months, 60); assert.equal(row(imp, 'brake_fluid:replace').months, 36);
  assert.equal(row(imp, 'trans_fluid:replace').status, 'condition'); DB.updateVehicle(imp, { serviceMode: 'severe' });
  assert.equal(row(imp, 'trans_fluid:replace').km, 72000); DB.updateVehicle(col, { serviceMode: 'severe' });
  assert.equal(row(col, 'brake_fluid:replace').months, 24); assert.equal(row(col, 'coolant:replace').km, null);
  assert.equal(row(col,'transfer_case:replace').status,'verify'); assert.ok(row(col,'coolant:replace').kmUnverified);
  const copy = DB.addVehicle({ name: '레이', plate: '테스트' }); assert.deepEqual(SERVICE.rows(copy.id), []); assert.deepEqual(SERVICE.rows('누락'), []);
});

test('거리만 먼저, 동일 거리 포함, 1km 전 미도래 / 기간만 먼저 / 두 기준 동시', async () => {
  await base(ray, oil, '2026-11-15', 126546);
  assert.ok(!SERVICE.reached(row(ray))); assert.equal(row(ray).remainKm, 1);
  const f = point(ray, today, 141546); assert.deepEqual(row(ray).reasons, ['거리']); assert.equal(row(ray).status, 'due');
  DB.updateFuel(f.id, { odometer: 141547 }); assert.equal(row(ray).status, 'overdue');
  await base(ray, oil, '2025-11-29', 141545); assert.deepEqual(row(ray).reasons, ['기간']); assert.equal(row(ray).status, 'due');
  await base(ray, oil, '2025-11-28', 141545); assert.equal(row(ray).status, 'overdue'); assert.ok(row(ray).remainKm > 0);
  await base(ray, oil, '2025-11-29', 126547); assert.deepEqual(row(ray).reasons, ['거리','기간']);
  assert.equal(SERVICE.fleetDue().filter(r => r.vehicleId === ray && r.id === oil).length, 1);
});

test('말일·윤년 및 단일 축: 날짜만/거리만/0km, 음수·불가능한 날짜 거절', async () => {
  const v = DB.addVehicle({ name: '테스트 차' });
  await DB.saveServiceRule(v.id, { item: 'wiper', action: 'inspect', months: 1, source });
  const id = SERVICE.rows(v.id)[0].id;
  await base(v.id, id, '2024-01-31', null); assert.equal(row(v.id,id,'2024-02-28').nextDate, '2024-02-29');
  assert.ok(!SERVICE.reached(row(v.id,id,'2024-02-28'))); assert.equal(row(v.id,id,'2024-02-29').status, 'due');
  await base(v.id, id, '2025-01-31', null); assert.equal(row(v.id,id,'2025-02-28').status, 'due');
  await assert.rejects(base(v.id,id,'2025-02-29',null)); await assert.rejects(base(v.id,id,'2027-01-01',null));
  await assert.rejects(base(v.id,id,null,-1)); await assert.rejects(base(v.id,id,null,null));
  await base(ray, oil, null, 0); assert.equal(row(ray).nextDate, null); assert.equal(row(ray).nextKm, 15000); assert.deepEqual(row(ray).reasons, ['거리']);
});

test('추정·오래된 값은 현재 실측으로 쓰지 않되 이미 확인된 도달이나 독립된 날짜를 숨기지 않음', async () => {
  await base(imp,'tire:rotate','2024-06-01',100000); assert.equal(row(imp,'tire:rotate').remainKm, null);
  const guessed = point(imp,today,200000,{ odometerEstimated: true }); assert.equal(row(imp,'tire:rotate').status, 'unknown');
  await base(imp,'tire:rotate','2024-06-01',88769); assert.equal(row(imp,'tire:rotate').status, 'due'); assert.equal(row(imp,'tire:rotate').asOf,'2025-10-14');
  await base(imp,oil,'2025-11-29',null); assert.equal(row(imp).status, 'due'); assert.deepEqual(row(imp).reasons,['기간']);
  DB.updateFuel(guessed.id, { odometer: 117000, odometerEstimated: false }); assert.equal(row(imp,'tire:rotate').asOf,null);
  DB.removeFuel(guessed.id); assert.equal(DB.vehicle(imp).odometer, 100769); assert.equal(DB.vehicle(imp).odometerStale, true);
});

test('정비 이력 시간순 재산정: 과거 추가·동일일 역순·날짜/항목 수정·삭제 및 점검≠교체', () => {
  const recent = work(ray,'engine_oil','2026-11-20',141500), old = work(ray,'engine_oil','2026-09-01',139000);
  assert.equal(row(ray).baseId,recent.id);
  const earlier = work(ray,'engine_oil',recent.date,140000); assert.equal(row(ray).baseId,recent.id);
  const noKm = work(ray,'engine_oil','2026-11-24',null); assert.equal(row(ray).lastKm,null); assert.equal(row(ray).nextDate,'2027-11-24');
  DB.updateMaint(noKm.id,{ serviceAction: 'inspect' }); assert.equal(row(ray).baseId,recent.id);
  DB.updateMaint(recent.id,{ date: '2026-08-01' }); assert.equal(row(ray).baseId,earlier.id);
  DB.updateMaint(earlier.id,{ itemKey: 'cabin_filter' }); assert.equal(row(ray).baseId,old.id);
  DB.removeMaint(old.id); assert.equal(row(ray).baseId,recent.id);
  DB.removeMaint(recent.id); assert.equal(row(ray).status,'unknown');
  const pad = work(col,'brake_pad',today,56000); assert.equal(row(col,'brake_pad:inspect').baseId,null);
  DB.updateMaint(pad.id,{ serviceAction: 'inspect' }); assert.equal(row(col,'brake_pad:inspect').baseId,pad.id);
  assert.equal(DB.vehicle(col).odometer,56000); DB.removeMaint(pad.id); assert.equal(DB.vehicle(col).odometer,54723);
  assert.throws(() => DB.addMaint({vehicleId:'없음'})); assert.throws(() => DB.updateMaint(noKm.id,{vehicleId:imp}));
});

test('작업지시서: 다음 목표가 설명서 주기를 연장하지 않으며 해당 작업의 1회만, 월은 월 단위', () => {
  const order = 'order:brake_fluid:replace';
  assert.equal(row(ray, order).origin,'order'); assert.equal(row(ray,'brake_fluid:replace'),undefined);
  assert.equal(row(ray,order,'2028-10-31').status,'due'); assert.equal(row(ray,order,'2028-11-01').status,'overdue');
  assert.match(SERVICE.targets(row(ray,order)), /2028-10 중/);
  const m = work(col,'engine_oil','2025-10-01',40000,'replace',{nextDate:'2030-01-01',nextKm:90000});
  assert.equal(row(col).status,'overdue'); assert.ok(!SERVICE.reached(row(col,'order:'+oil)));
  const newer = work(col,'engine_oil',today,55000); assert.equal(row(col,'order:'+oil),undefined); assert.ok(!SERVICE.reached(row(col)));
  DB.removeMaint(newer.id); assert.equal(row(col,'order:'+oil).baseId,m.id);
});

test('OLM의 세 상태: 무표시·메시지부터 1,000km·실수 리셋 시 직전 정비부터 5,000km. 연간 상한은 독립', async () => {
  const m = work(col,'engine_oil','2026-11-01',50000); assert.equal(row(col).nextKm,null);
  await DB.setOilWarning(col,{date:'2026-11-23',km:55100}); assert.equal(row(col).remainKm,1000);
  await DB.setOilWarning(col,{date:'2026-11-22',km:54723}); assert.equal(row(col).status,'due'); assert.equal(row(col).nextKm,55723);
  point(col,today,55724); assert.equal(row(col).status,'overdue'); assert.deepEqual(row(col).reasons,['거리','계기판 교환 메시지']);
  const current = work(col,'engine_oil',today,55724); assert.equal(row(col).warning,false); assert.equal(row(col).nextKm,null);
  await DB.setOilWarning(col,{date:today,km:55724}); assert.equal(row(col).warning,true);
  const after = work(col,'engine_oil',today,55724); assert.equal(row(col).warning,false); DB.removeMaint(after.id); DB.removeMaint(current.id);
  await DB.setOilWarning(col,{date:today,type:'reset'}); assert.equal(row(col).nextKm,55000); assert.deepEqual(row(col).reasons,['거리']);
  await DB.setOilWarning(col,null); assert.equal(row(col).nextKm,null);
  await assert.rejects(DB.setOilWarning(col,{date:'2026-10-01'})); await assert.rejects(DB.setOilWarning(ray,{date:today}));
  assert.equal(row(imp).warning,false); assert.equal(row(col).baseId,m.id);
  await DB.setOilWarning(imp,{date:'2026-11-22',type:'reset'}); await base(imp,oil,null,97000);
  assert.equal(row(imp).reset,true); assert.equal(row(imp).nextKm,102000); // 입력일≠작업일
  await DB.setOilWarning(imp,{date:'2026-11-22',km:100769}); await base(imp,oil,null,96000);
  assert.equal(row(imp).warning,true); work(imp,'engine_oil',today,101000); assert.equal(row(imp).warning,false);
});

test('사용자 설명서의 최초 및 반복 주기, 제조사 주기 공존, CRUD·차량 격리·백업·복원', async () => {
  const cfg = { item:'engine_oil', action:'replace', km:20000, months:18, firstKm:1000, firstMonths:3, source };
  await DB.saveServiceRule(ray,cfg); const id = DB.schedules(ray)[0].id, uid = 'user:'+id;
  await base(ray,uid,'2026-11-01',140545,true);
  assert.equal(row(ray,uid).nextKm,141545); assert.equal(row(ray,uid).nextDate,'2027-02-01'); assert.equal(row(ray,uid).status,'due');
  assert.equal(row(ray).nextKm,155545); assert.equal(row(ray).origin,'manual'); assert.equal(row(col,uid),undefined);
  work(ray,'engine_oil',today,141545); assert.equal(row(ray,uid).first,false); assert.equal(row(ray,uid).nextKm,161545);
  await DB.saveServiceRule(ray,{...cfg,km:5000},id); assert.equal(row(ray,uid).nextKm,146545);
  await assert.rejects(DB.saveServiceRule(col,null,id)); await assert.rejects(DB.saveServiceRule(ray,cfg)); await assert.rejects(DB.saveServiceRule(ray,{...cfg,months:-1},id));
  const backup=DB.exportJSON(); await DB.reset(); await DB.importJSON(backup); await DB.init(); assert.equal(row(ray,uid).nextKm,146545);
  await DB.saveServiceRule(ray,null,id); assert.equal(row(ray,uid),undefined); assert.ok(row(ray));
});

test('v5 이관은 확실한 시드 사양만 매칭하고 오래된 일반 주기·유령 km를 활성화하지 않는다', async () => {
  const b = DB.exportJSON(); b.data.meta.schema=5; b.data.vehicles.forEach(v => delete v.serviceProfile);
  Object.assign(b.data.vehicles[0], {odometer: 999999, odometerDate: today, odometerSource: '정비 기록에서 갱신', meterBase: null});
  b.data.vehicles[1].engine='사양 변경'; b.data.schedules.push({vehicleId:ray,item:'engine_oil',km:10000,months:12,lastKm:1,lastDate:'2000-01-01'});
  await DB.importJSON(b); assert.deepEqual([DB.vehicle(ray).serviceProfile,DB.vehicle(col).serviceProfile],['ray','']);
  assert.equal(row(ray).status,'unknown'); assert.equal(DB.schedules(ray)[0].lastKm,1); assert.equal(DB.vehicle(ray).odometer,141141); // 독립 계기판도 유실된 백업: 남은 최신 실측 주유에서 복구 assert.deepEqual(SERVICE.rows(col),[]);
});

test('빠른 입력/비서의 추정 km·작업 보존, 미션/트랜스퍼를 엔진오일/디퍼 교환으로 오인하지 않는다', async () => {
  const ctx={vehicleId:ray,vehicles:DB.vehicles(),today};
  for (const [text,key] of [['미션오일 교환','trans_fluid'],['트랜스퍼 오일 교환','transfer_case'],['엔진오일 교환','engine_oil']]) {
    const draft=PARSER.parse(text+' 9만원 141999',ctx); assert.equal(draft.itemKey,key); assert.equal(draft.odometerGuess,true); assert.equal(draft.serviceAction,'replace');
  }
  assert.equal(PARSER.parse('엔진오일 교체 다음 200000km 8만원',ctx).odometer,null);
  assert.equal(PARSER.parse('엔진오일 교체 약 155000km 8만원',ctx).odometerGuess,true);
  const a = (await AGENT.handle('엔진오일 교환 9만원 141999 기록해줘',ctx)).actions[0];
  assert.equal(a.odometerEstimated,true); assert.equal(a.serviceAction,'replace');
  const x=DB.addMaint({...a,date:today,itemKey:'engine_oil'}); assert.equal(row(ray).baseId,x.id); assert.equal(row(ray).lastKm,null); assert.equal(DB.vehicle(ray).odometer,141545);
  for (const item of ['엔진오일 교체 예정','패드 교체 안 함','변속기 점검 필요','와이퍼','오일 미교환']) assert.equal(SERVICE.actionOf({item}),'');
});

test('홈·두 비서용 조회·엑셀·캘린더가 같은 도래 원인/날짜를 사용한다', async () => {
  await base(imp,'brake_fluid:replace','2023-11-29',95000);
  const r=row(imp,'brake_fluid:replace'); assert.deepEqual(r.reasons,['기간']); assert.ok(SERVICE.fleetDue().some(c=>c.cycle===r.cycle));
  assert.ok(AI.briefing(imp).some(it=>it.kind==='consumable' && it.detail.includes(today)));
  for (const q of ['임팔라 브레이크액 교체 주기?','임팔라 다음 정비 뭐 있어?']) assert.match(AI.answer(q,ray).text,/2026-11-29/);
  const a=await AGENT.handle('임팔라 브레이크액 언제 교체해?',{vehicleId:ray,vehicles:DB.vehicles(),today}); assert.match(a.say,/72,000km/); assert.deepEqual(a.actions,[]);
  const table=XLSX.utils.sheet_to_json(EXPORT.buildWorkbook().Sheets['차량정보'],{header:1});
  assert.ok(table.some(line=>line[0]==='임팔라' && line[1].includes('브레이크액') && line[2].includes(today) && line[3].includes('기준 도래') && line[4].includes('쉐보레 코리아')));
  const ics=NOTICE.calendar(DB.vehicle(imp),{id:r.id,vehicleId:imp,title:r.label,due:r.nextDate},[7,1,0]);
  assert.match(ics,/DTSTART;VALUE=DATE:20261129/); assert.match(ics,/TRIGGER:PT0M/); assert.equal((ics.match(/BEGIN:VALARM/g)||[]).length,3);
});

test('운행 전 일상 점검은 차량별로 선택한 경우만 오늘 안내, 실제 점검 다음 날 재안내', () => {
  const id = 'daily_check:inspect';
  DB.updateVehicle(ray, { dailyServiceAlert: true }); assert.deepEqual(row(ray,id).reasons,['오늘 운행 전']);
  assert.equal(row(col,id).status,'condition'); work(ray,'daily_check',today,null,'inspect');
  assert.equal(row(ray,id).status,'ok'); assert.equal(row(ray,id,'2026-12-10').status,'due');
  DB.updateVehicle(ray, { dailyServiceAlert: false }); assert.equal(row(ray,id).nextDate,null);
});


test('같은 날은 실제 원본 > 직접 입력 기준, 실측 > 추정·누락. 미래 정비는 갱신하지 않는다', async () => {
  await base(ray, oil, today, 180000);
  const m = work(ray, 'engine_oil', today, 142000), empty = work(ray, 'engine_oil', today, null);
  work(ray, 'engine_oil', today, 199999, 'replace', { odometerEstimated: true });
  work(ray, 'engine_oil', '2027-01-01', 200000);
  assert.equal(row(ray).baseId, m.id); assert.equal(row(ray).lastKm, 142000);
  DB.updateMaint(empty.id, { odometer: 142001 }); assert.equal(row(ray).baseId, empty.id);
  DB.updateMaint(empty.id, { odometer: null }); assert.equal(row(ray).baseId, m.id);
  assert.equal(DB.vehicle(ray).odometer,142000);
});

test('Gemini 기록 제안도 다른 차나 모델이 지어낸 실측·교체로 정비 기준을 바꾸지 않는다', async () => {
  const ctx = { vehicleId: ray, vehicles: DB.vehicles(), today }, orig = global.fetch;
  DB.setSetting('geminiKey', 'test-only');
  const wrong = { do: 'add_maint', item: '엔진오일 교체', itemKey: 'engine_oil', serviceAction: 'replace', odometer: 999999 };
  const response = JSON.stringify({ say: '등록 전 확인', actions: [wrong, { ...wrong, vehicleId: ray }] });
  global.fetch = async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: response }] } }] }) });
  try {
    const [a, other] = (await AGENT.geminiHandle('콜로라도 와이퍼 점검 9만원 기록', ctx)).actions;
    assert.equal(other, undefined); assert.match(a.item, /와이퍼 점검/); assert.deepEqual([a.vehicleId,a.itemKey,a.serviceAction,a.odometer],[col,'wiper','inspect',null]);
    const [b] = (await AGENT.geminiHandle('콜로라도 미션오일 교체 9만원 약 56000km 기록',ctx)).actions;
    assert.deepEqual([b.vehicleId,b.itemKey,b.odometer,b.odometerEstimated],[col,'trans_fluid',56000,true]);
    assert.equal(row(col).baseId, null); // 확인 카드 생성만으로 저장되지 않는다.
  } finally { global.fetch = orig; }
  assert.equal(PARSER.parse('브레이크액 교환, 타이어 점검 9만원',ctx).itemKey,null);
  assert.equal(PARSER.parse('엔진오일 레벨 점검',ctx).itemKey,'oil_level');
});
