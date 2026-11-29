/* 앱 기록에서 계산하는 정산·연비·정비 이력. 이 모듈의 조회는 기록을 변경하지 않는다. */
(function (global) {
  'use strict';
  const C = global.CORE, db = () => global.DB;
  const categories = { fuel: '주유', maint: '정비', insurance: '보험', tax: '세금', other: '기타' };
  const fills = { unknown: '모름', full: '가득', partial: '부분' };
  const stages = { check: '확인 필요', booked: '예약', done: '조치 완료' };
  const types = { unknown: '구분 미확인', service: '무상수리', recall: '리콜' };
  const officialURL = 'https://www.car.go.kr/ri/recall/list.do';
  const validDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && C.addDays(s, 0) === s;
  const validTime = t => typeof t === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t);
  const isAppointment = r => r?.kind === 'appointment';
  const validAmount = n => Number.isSafeInteger(n) && n > 0;
  const fillType = s => s === 'full' || s === 'partial' ? s : 'unknown';
  function parseFill(text) {
    if (/모름|모르|미확인|아니|아님|[?？]|안\s*(?:채|넣)|못|않/.test(text)) return 'unknown';
    const full = /가득|만땅|만탱크|완전\s*주유/.test(text), partial = /부분|일부만|반만/.test(text);
    if (full !== partial) return full ? 'full' : 'partial';
    return 'unknown';
  }
  const actualOdo = l => !l.odometerEstimated && l.odometer != null && l.odometer !== '' && Number.isFinite(+l.odometer) && +l.odometer >= 0 ? +l.odometer : null;
  // 시작 주유량은 제외한다. 끝 가득 주유를 포함한 모든 보충량/금액을 한 구간에만 귀속한다.
  function fuelRows(logs) {
    let anchor = null, lastKm = null, liters = 0, cost = 0, knownCost = true;
    return logs.map(l => {
      const row = { ...l, fillType: fillType(l.fillType), intervalKm: null, intervalLiters: null, eco: null, costPerKm: null };
      const odo = actualOdo(l);
      if (row.fillType === 'unknown' || !(Number(l.liters) > 0 && Number.isFinite(+l.liters)) || (odo != null && lastKm != null && odo < lastKm)) anchor = null;
      if (anchor != null) {
        liters += Number(l.liters);
        if (validAmount(l.amount)) cost += l.amount; else knownCost = false;
        if (row.fillType === 'full' && odo > anchor && odo != null) {
          row.intervalKm = odo - anchor; row.intervalLiters = liters;
          row.eco = row.intervalKm / liters; row.costPerKm = knownCost ? cost / row.intervalKm : null;
        }
      }
      if (row.fillType === 'full') { anchor = odo; liters = cost = 0; knownCost = true; }
      if (odo != null) lastKm = odo;
      return row;
    });
  }
  const isFollowUp = r => !!r && ['recall', 'service', 'followup'].includes(r.kind);
  const nextDue = r => isFollowUp(r) && r.followUp.stage === 'booked' && r.followUp.bookedOn ? r.followUp.bookedOn : r.due;
  function policyDeadline(v) {
    const due = v.insurance && v.insurance.end;
    return validDate(due) ? { id: 'policy:' + v.id + ':' + due, vehicleId: v.id, title: '보험 만기', due, kind: 'insurance', source: 'policy', note: v.insurance.company || '' } : null;
  }
  const matchesPolicy = (r, policy) => !!policy && !isAppointment(r) && (r.id === policy.id || (r.title === policy.title && r.due === policy.due));
  // 홈의 임박 목록과 달력은 같은 원본을 읽는다. 날짜 범위와 완료 필터는 화면에서 적용한다.
  function deadlines(vid, today = C.todayISO()) {
    const d = db(), v = d.vehicles().find(v => v.id === vid);
    if (!v) return [];
    const list = [], add = row => { if (validDate(row.date)) list.push({ ...row, days: C.dday(row.date, today) }); };
    add({ origin: 'inspection', kind: 'inspection', icon: '🅿️', title: '정기검사', date: v.inspectionEnd, note: '검사기간 ' + (v.inspectionWindow || '-') });
    const warranty = new Map();
    for (const m of d.maintLogs(vid)) {
      if (!validDate(m.warrantyUntil)) continue;
      if (!warranty.has(m.warrantyUntil)) warranty.set(m.warrantyUntil, []);
      warranty.get(m.warrantyUntil).push(m);
    }
    for (const [date, ms] of warranty) add({ origin: 'warranty', kind: 'warranty', icon: '🧾', date,
      title: ms.length > 1 ? `정비 무상보증 만료 (${ms.length}건)` : '무상보증 만료',
      note: [ms[0].shop, ms[0].item + (ms.length > 1 ? ` 외 ${ms.length - 1}건` : '')].filter(Boolean).join(' · ') });
    const policy = policyDeadline(v);
    // 이미 자료와 연결한 보험 만기는 다시 가상 일정으로 만들지 않는다.
    for (const r of d.linkableReminders(vid)) {
      const policyMatch = matchesPolicy(r, policy);
      add({ origin: 'reminder', kind: r.kind || 'task', id: r.id, virtual: !!r.virtual, policyMatch,
        title: r.title, date: nextDue(r), time: isAppointment(r) && validTime(r.time) ? r.time : '', completedAt: r.completedAt || null,
        icon: r.virtual ? '🛡️' : '📌', note: isFollowUp(r) ? [stages[r.followUp.stage], r.note].filter(Boolean).join(' · ') : r.note });
    }
    return list.sort((a, b) => a.days - b.days || (a.time || '').localeCompare(b.time || ''));
  }
  const payable = r => !isAppointment(r) && !isFollowUp(r) && (r.kind === 'tax' || /납부|납입|요금 결제/.test(r.title));
  const otherOwner = r => r.otherVehicle === true || /다른\s*차량분/.test(r.note || '');
  function amountOf(r) {
    const m = String(r.title).match(/[\d,]+\s*원/g) || [];
    return validAmount(r.amount) ? r.amount : m.length === 1 && validAmount(C.parseNum(m[0])) ? C.parseNum(m[0]) : null;
  }
  function expenseCategory(r) {
    if (['insurance', 'tax', 'other'].includes(r.category)) return r.category;
    return /보험/.test(r.title) ? 'insurance' : /주차|통행|통행료|과태료/.test(r.title) ? 'other' : r.kind === 'tax' ? 'tax' : 'other';
  }
  // 주차·통행·보험 고지를 파서의 '금액만 있는 주유' 폴백으로 보내지 않는다.
  const nonFuel = t => /주차(?:료|비|요금)|통행료|하이패스|보험료|보험증권|부담금|자동차세|과태료|고지서/.test(t) && !/주유소|주유비|정비비/.test(t);
  const completeExpense = e => !!e.vehicleId && validAmount(e.amount);
  const maintCost = m => m.outOfPocket != null ? m.outOfPocket : m.total;
  const zero = () => ({ fuel: 0, maint: 0, insurance: 0, tax: 0, other: 0 });
  function spending(vid, month) {
    const amounts = zero(), onDate = l => !month || C.monthKey(l.date) === month;
    let unknown = 0;
    const add = (cat, value) => { if (value == null) unknown++; else amounts[cat] += Number(value) || 0; };
    db().fuelLogs(vid).filter(onDate).forEach(l => add('fuel', l.amount));
    db().maintLogs(vid).filter(onDate).forEach(m => add('maint', maintCost(m)));
    db().expenses().filter(e => e.vehicleId === vid && completeExpense(e) && onDate(e)).forEach(e => add(e.category, e.amount));
    return { amounts, total: C.sum(Object.values(amounts)), unknown };
  }
  // 추정/부분월 거리를 월 전체 지출의 분모로 쓰지 않는다. 월 경계의 실측 계기판 값만 사용.
  function monthDistance(v, month) {
    const first = month + '-01', next = C.addMonths(first, 1), today = C.todayISO();
    if (today < first) return null;
    const end = today < next ? today : C.addDays(next, -1);
    const logs = [...db().fuelLogs(v.id), ...db().maintLogs(v.id)];
    // 폼에서 파생된 차량 헤더는 원본이 삭제/정정된 뒤의 두 번째 실측값이 아니다.
    const base = global.SERVICE.directReading(v); if (base) logs.push(base);
    const points = logs
      .filter(l => validDate(l.date) && actualOdo(l) != null).map(l => ({ date: l.date, km: actualOdo(l) }))
      .sort((a, b) => a.date.localeCompare(b.date) || a.km - b.km);
    const on = date => points.filter(p => p.date === date);
    const a = on(C.addDays(first, -1)).pop() || on(first)[0];
    const b = on(end).pop() || (today >= next && on(next)[0]);
    if (!a || !b || b.date <= a.date || b.km <= a.km) return null;
    const span = points.filter(p => p.date >= a.date && p.date <= b.date);
    return span.some((p, i) => i && p.km < span[i - 1].km) ? null : b.km - a.km;
  }
  function monthly(month = C.monthKey(C.todayISO()), vid) {
    if (!validDate(month + '-01')) throw new Error('정산할 연월을 확인해 주세요.');
    const prev = C.monthKey(C.addMonths(month + '-01', -1)), amounts = zero(), changes = zero();
    const rows = db().vehicles().filter(v => !vid || v.id === vid).map(v => {
      const now = spending(v.id, month), before = spending(v.id, prev), km = monthDistance(v, month);
      for (const k of Object.keys(categories)) { amounts[k] += now.amounts[k]; changes[k] += now.amounts[k] - before.amounts[k]; }
      return { id: v.id, name: v.name, ...now, delta: now.total - before.total, km, perKm: km && !now.unknown ? Math.round(now.total / km) : null };
    });
    const largest = Object.keys(changes).filter(k => changes[k] > 0).sort((a, b) => changes[b] - changes[a])[0];
    const total = C.sum(rows, r => r.total), delta = C.sum(rows, r => r.delta);
    const pending = db().expenses().filter(e => !completeExpense(e) && C.monthKey(e.date) === month && (!vid || e.vehicleId === vid || e.sourceVehicleId === vid)).length;
    return { month, prev, rows, total, delta, amounts, changes, largest, pending, unknown: C.sum(rows, r => r.unknown),
      perKm: rows.length && rows.every(r => r.perKm != null) ? Math.round(total / C.sum(rows, r => r.km)) : null };
  }
  const diff = n => n === 0 ? '변동 없음' : C.won(Math.abs(n)) + (n > 0 ? ' 증가' : ' 감소');
  const rate = n => n == null ? '자료 부족' : C.num(n) + '원/km';
  const breakdown = a => Object.keys(categories).map(k => categories[k] + ' ' + C.won(a[k])).join(' · ');
  function monthText(r) {
    return [r.month + ' 차량 ' + r.rows.length + '대 정산 · 기록된 지출 ' + C.won(r.total), '전월 대비 ' + diff(r.delta) + ' · 최대 증가 항목: ' + (r.largest ? categories[r.largest] + ' ' + diff(r.changes[r.largest]) : '없음'),
      breakdown(r.amounts), '전체 원/km: ' + rate(r.perKm), ...r.rows.map(v => '\n' + v.name + ' ' + C.won(v.total) + ' (전월 대비 ' + diff(v.delta) + ')\n' + breakdown(v.amounts) + '\n원/km: ' + rate(v.perKm)),
      r.pending ? '\n귀속 차량·금액 확인 대기 ' + r.pending + '건은 합계에서 제외했습니다.' : '', r.unknown ? '금액 미상 기록 ' + r.unknown + '건 제외' : ''].filter(Boolean).join('\n');
  }
  function mask(text, v) {
    let s = String(text || '');
    for (const id of [v.plate, v.vin]) if (id) s = s.replaceAll(id, '••••');
    return s.replace(/\d{2,3}\s*[가-힣]\s*\d{4}(?!\d)|\b[A-HJ-NPR-Z0-9]{17}\b/gi, '••••');
  }
  function serviceHistory(vid, query = '') {
    const v = db().vehicles().find(v => v.id === vid);
    if (!v) throw new Error('대상 차량을 찾지 못했습니다.');
    const topic = query.trim().slice(0, 80), brake = /^브레이크$/.test(topic);
    const docs = db().documents(vid);
    const rows = db().maintLogs(vid).filter(m => !topic || (brake && /^brake_/.test(m.itemKey)) ||
      [m.item, m.partName, (global.SEED.CONSUMABLES[m.itemKey] || {}).label].some(s => s && s.replace(/\s/g, '').includes(topic.replace(/\s/g, '')))).map(m => {
      const doc = docs.find(d => d.id === m.statementId);
      return { recordId: m.id, statementId: doc && doc.id, date: validDate(m.date) ? m.date : '날짜 미입력', odometer: actualOdo(m), item: mask(m.item, v), partName: mask(m.partName, v), shop: mask(m.shop, v), warranty: validDate(m.warrantyUntil) ? m.warrantyUntil : '',
        invoice: mask(m.invoice, v), statement: doc && mask(doc.title, v), photos: (m.photos || []).length, total: m.total };
    });
    return { name: mask(v.name, v), topic: mask(topic, v), rows };
  }
  function historyText(h) {
    return [h.name + ' · ' + (h.topic || '전체 정비') + ' 이력 ' + h.rows.length + '건', '개인 정비 메모 · 공식 증명서 아님 · 번호판/차대번호 가림',
      ...h.rows.map(r => [r.date + ' · ' + (r.odometer != null ? C.num(r.odometer) + 'km' : '거리 미입력'), r.item + (r.partName ? ' · 부품 ' + r.partName : ''),
        (r.shop || '정비소 미입력') + ' · 보증 만료 ' + (r.warranty || '미입력'), '명세서: ' + ([r.invoice, r.statement, r.photos ? '첨부 사진 ' + r.photos + '장' : ''].filter(Boolean).join(' · ') || '미등록')].join('\n'))].join('\n\n');
  }
  function answer(q, activeId) {
    const vehicles = db().vehicles(), v = C.vehicleScope(q, vehicles, activeId);
    const clarify = { text: '대상 차량을 하나 지정해 주세요.', intent: 'clarify' };
    if (/정산|(?:이번\s*달|지난\s*달|\d+월|세\s*대|전체\s*차량).*(?:얼마|지출|썼|비용)/.test(q)) {
      const explicit = C.vehicleScope(q, vehicles, null), all = /전체|모든|[세두네몇\d]\s*대/.test(q) || !explicit;
      if (!v && !/전체|모든|[세두네몇\d]\s*대/.test(q)) return clarify;
      const m = q.match(/(?:(\d{4})\s*(?:년|[-.])\s*)?(\d{1,2})\s*월/), today = C.todayISO();
      const month = m && +m[2] >= 1 && +m[2] <= 12 ? (m[1] || today.slice(0, 4)) + '-' + C.pad(m[2]) : C.monthKey(/지난\s*달/.test(q) ? C.addMonths(today, -1) : today);
      const vid = all ? null : explicit.id;
      return { text: monthText(monthly(month, vid)), intent: 'settlement', bookLink: { type: 'month', month, vid } };
    }
    if (/(?:정비|수리|교환|교체|작업|브레이크|오일|타이어|배터리).*이력|이력\s*(?:한\s*장|보여|출력)/.test(q) && !/리콜|무상수리/.test(q)) {
      if (!v) return clarify;
      const topic = C.withoutVehicle(q, v).split('이력')[0].replace(/(?:정비소에|보여\s*줄|차량|전체|정비|교환|교체|작업|수리|최근|내\s*차)/g, '').trim();
      return { text: historyText(serviceHistory(v.id, topic)), vehicleId: v.id, intent: 'history', bookLink: { type: 'history', vid: v.id, topic } };
    }
    if (/리콜|무상\s*수리|감지\s*센서/.test(q) && !/고지서|자료실|저장소/.test(q)) {
      if (!v) return clarify;
      const list = db().reminders(v.id).filter(isFollowUp);
      return { vehicleId: v.id, intent: 'followup', text: v.name + ' 후속 관리 · 앱 기록\n' + (list.map(r => r.title + ' [' + types[r.followUp.type] + '] — ' + stages[r.followUp.stage] + '\n마지막 공식 조회 ' + (r.followUp.checkedOn || '미확인') + ' · 직접 입력한 결과: ' + (r.followUp.result || '미기록')).join('\n') || '등록한 항목이 없습니다.') + '\n실시간 조회 결과가 아닙니다. 공식 조회 후 직접 기록하세요.', bookLink: { type: 'follow', vid: v.id } };
    }
    return null;
  }
  global.BOOK = { categories, fills, stages, types, officialURL, validDate, validAmount, fillType, parseFill, actualOdo, fuelRows, payable, otherOwner, amountOf, expenseCategory, deadlines, isAppointment, validTime,
    nonFuel, isFollowUp, nextDue, policyDeadline, matchesPolicy, completeExpense, maintCost, spending, monthDistance, monthly, diff, rate, breakdown, monthText, serviceHistory, historyText, answer };
})(typeof window !== 'undefined' ? window : globalThis);
