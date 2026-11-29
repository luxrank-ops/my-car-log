/* 달력은 원장의 읽기 전용 월별 보기다. 파생 일정을 저장하거나 다음 정비일을 반복 생성하지 않는다. */
(function (global) {
  'use strict';
  const C = global.CORE, B = global.BOOK, D = global.SERVICE;
  const groups = { plan: '일정', fuel: '주유', maint: '정비', expense: '지출' };
  const order = Object.keys(groups);
  const validMonth = m => typeof m === 'string' && B.validDate(m + '-01');
  function cells(month) {
    if (!validMonth(month)) return [];
    const first = C.toDate(month + '-01'), n = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const days = Array(first.getDay()).fill(null);
    for (let day = 1; day <= n; day++) days.push(month + '-' + C.pad(day));
    return days.concat(Array((7 - days.length % 7) % 7).fill(null));
  }
  const meter = l => l.odometer == null ? '' : C.num(l.odometer) + 'km' + (l.odometerEstimated ? ' (추정)' : '');
  const join = parts => parts.filter(Boolean).join(' · ');
  function month(monthKey, vehicleId = null, today = C.todayISO()) {
    const db = global.DB, entries = [], monthOnly = [];
    const days = cells(monthKey);
    if (!days.length) return { days, entries, monthOnly };
    const inMonth = date => C.monthKey(date) === monthKey && B.validDate(date);
    const vehicles = vehicleId === null ? db.vehicles() : db.vehicles().filter(v => v.id === vehicleId);
    const expenses = db.expenses();
    for (const v of vehicles) {
      const who = { vehicleId: v.id, vehicleName: v.name || v.plate, plate: v.plate };
      const add = (group, origin, date, fields) => entries.push({ ...who, group, origin, date, ...fields });
      for (const d of B.deadlines(v.id, today)) {
        if (!inMonth(d.date)) continue;
        const tag = d.origin === 'inspection' ? '검사 만료' : d.origin === 'warranty' ? '보증 만료' : d.policyMatch ? '보험 만기' :
          B.isFollowUp(d) ? '후속 관리' : B.isAppointment(d) ? '내 일정' : B.payable(d) ? '납부 기한' : '차량 일정';
        add('plan', d.origin, d.date, { id: d.id, tag, title: d.title, note: d.note, time: d.time, completedAt: d.completedAt, virtual: d.virtual });
      }
      for (const r of D.rows(v.id, today)) {
        if (r.daily || !inMonth(r.nextDate)) continue; // 운행 전 조건, 거리 전용, 기준 미확인은 날짜로 추정하지 않는다.
        const fields = { id: r.id, tag: r.origin === 'order' ? '정비 권장' : '정비 기준일', title: r.label.endsWith(r.actionLabel) ? r.label : r.label + ' ' + r.actionLabel,
          note: join([r.source, D.targets(r), r.km || r.nextKm != null || r.monitor ? '거리·계기판 기준이 먼저 도래할 수 있습니다.' : '']) };
        if (r.monthOnly) monthOnly.push({ ...who, group: 'plan', origin: 'service', date: null, ...fields });
        else add('plan', 'service', r.nextDate, fields);
      }
      for (const f of db.fuelLogs(v.id)) if (inMonth(f.date)) add('fuel', 'fuel', f.date, {
        id: f.id, tag: '주유 기록', title: f.station || '주유', note: join([f.amount != null ? C.won(f.amount) : '', f.liters != null ? C.num(f.liters, 3) + 'L' + (f.estimated ? ' (추정)' : '') : '', meter(f)]) });
      for (const m of db.maintLogs(v.id)) if (inMonth(m.date)) add('maint', 'maint', m.date, {
        id: m.id, tag: '정비 기록', title: m.item || '정비', note: join([m.shop, B.maintCost(m) != null ? '실부담 ' + C.won(B.maintCost(m)) : '', meter(m)]) });
      for (const e of expenses) if (e.vehicleId === v.id && B.completeExpense(e) && inMonth(e.date)) add('expense', 'expense', e.date, {
        id: e.id, evidenceVehicleId: db.evidenceOwner(e), tag: '지출 기록', title: e.title, note: join([B.categories[e.category], C.won(e.amount)]) });
    }
    entries.sort((a, b) => a.date.localeCompare(b.date) || order.indexOf(a.group) - order.indexOf(b.group) ||
      (a.time || '').localeCompare(b.time || '') || a.title.localeCompare(b.title, 'ko'));
    return { days, entries, monthOnly };
  }
  global.CAR_CALENDAR = { groups, validMonth, cells, month };
})(typeof window !== 'undefined' ? window : globalThis);
