/* 정비 판단은 조회 시 실측·작업 이력에서 재계산한다. 날짜/거리의 기준을 서로 다른 작업에서 섞지 않는다. */
(function (global) {
  'use strict';
  const C = global.CORE, B = global.BOOK, catalog = global.SERVICE_RULES, db = () => global.DB;
  const actions = { inspect: '점검', replace: '교체', rotate: '위치 교환' };
  const statuses = { overdue: '기준 초과', due: '기준 도래', soon: '임박', ok: '미도래', partial: '일부 기준만 확인', unknown: '기준 기록 필요', verify: '설명서 대조 필요', condition: '상태에 따라' };
  const rank = Object.keys(statuses), reached = c => c.status === 'due' || c.status === 'overdue';
  const key = (item, action) => item + ':' + action;
  const kmValue = n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
  const measured = row => row && !row.odometerEstimated ? kmValue(row.odometer) : null;
  const sourceDate = (d, today) => B.validDate(d) && d <= today;
  const newer = (a, b) => !a || b.date > a.date || (b.date === a.date && b.odometer >= a.odometer);
  const derived = v => /기록에서 갱신/.test(v.odometerSource || '');
  function directReading(v) {
    if (derived(v)) return v.meterBase || null;
    return { date: v.odometerDate, odometer: v.odometer, odometerEstimated: v.odometerEstimated, stale: !!v.odometerStale, source: v.odometerSource || '직접 입력' };
  }
  function latestReading(v, fuel, maint, today) {
    let best = null;
    const take = (r, source) => {
      if (measured(r) != null && sourceDate(r.date, today) && newer(best, r)) best = { date: r.date, odometer: r.odometer, stale: !!r.stale, source };
    };
    for (const r of fuel) if (r.vehicleId === v.id) take(r, '주유 기록에서 갱신');
    for (const r of maint) if (r.vehicleId === v.id) take(r, '정비 기록에서 갱신');
    const base = directReading(v); if (base) take(base, base.source);
    return best;
  }
  // 레거시에는 '작업' 열이 없다. 모호한 항목명, 견적·예정·미교환을 교체 실적으로 승격하지 않는다.
  function actionOf(m) {
    if (m.serviceAction != null) return Object.hasOwn(actions, m.serviceAction) ? m.serviceAction : '';
    const t = String(m.item || '');
    if (/예정|예상|견적|권장|필요|미실시|미\s*(교체|교환|점검)|(?:교체|교환|점검)\s*(?:전|안|못|예)|안\s*(?:함|했|갈)|하지\s*않/.test(t)) return '';
    if (/위치\s*(교환|교체)|로테이션/.test(t)) return 'rotate';
    if (/교체|교환|갈았/.test(t)) return 'replace';
    return /점검|검사/.test(t) ? 'inspect' : '';
  }
  function validRule(s) {
    const positive = (n, max) => n == null || Number.isSafeInteger(n) && n > 0 && n <= max;
    return s && Object.hasOwn(global.SEED.CONSUMABLES, s.item) && Object.hasOwn(actions, s.action) &&
      positive(s.km, 1000000) && positive(s.months, 600) && positive(s.firstKm, 1000000) && positive(s.firstMonths, 600) && (s.km || s.months) &&
      typeof s.source === 'string' && s.source.trim().length > 0 && s.source.length <= 140;
  }
  function ruleList(v, schedules) {
    const p = catalog.profiles[v.serviceProfile], mode = v.serviceMode === 'severe' ? '가혹' : '통상';
    const out = (p ? catalog.rules(v.serviceProfile, mode === '가혹') : []).map(r => ({ ...r, id: key(r.item, r.action), origin: 'manual', source: p.source + ' ' + r.page + ' · ' + mode, url: p.url }));
    for (const s of schedules) {
      if (s.vehicleId !== v.id || s.kind !== 'userManual' || !validRule(s)) continue;
      const { item, action, km, months, firstKm, firstMonths } = s;
      out.push({ item, action, km, months, firstKm, firstMonths, id: 'user:' + s.id, origin: 'userManual', source: '사용자 확인 · ' + s.source, customId: s.id });
    }
    return out;
  }
  // 작업일이 같으면 실제 정비 원본 > 직접 입력한 기준, 그 안에서는 확인된 큰 계기판 값 순.
  // 최근 날짜의 km가 미확인이라도 과거 작업의 km로 메우지 않는다.
  function preferBase(a, b) {
    if (!a || a.sortDate !== b.sortDate) return !a || b.sortDate > a.sortDate;
    if (!!a.log !== !!b.log) return !!b.log;
    return (b.km ?? -1) >= (a.km ?? -1);
  }
  function bases(v, logs, today) {
    const byKey = new Map();
    for (const [k, b] of Object.entries(v.serviceBases || {})) {
      if (b && sourceDate(b.date || b.confirmedOn, today)) byKey.set(k, { km: b.km, date: b.date, first: b.first === true, sortDate: b.date || b.confirmedOn, id: 'base' });
    }
    for (const m of logs) {
      const act = actionOf(m);
      if (m.vehicleId !== v.id || !m.itemKey || !act || !sourceDate(m.date, today)) continue;
      const k = key(m.itemKey, act), candidate = { id: m.id, date: m.date, sortDate: m.date, km: measured(m), log: m };
      if (preferBase(byKey.get(k), candidate)) byKey.set(k, candidate);
    }
    return byKey;
  }
  function evaluate(v, r, b, reading, today) {
    const meta = global.SEED.CONSUMABLES[r.item] || {}, lastKm = kmValue(b?.km), lastDate = b?.date || null;
    let km = b?.first && r.firstKm ? r.firstKm : r.km, months = b?.first && r.firstMonths ? r.firstMonths : r.months;
    let nextKm = r.targetKm ?? (km && lastKm != null ? lastKm + km : null);
    let nextDate = r.targetDate || (months && lastDate ? C.addMonths(lastDate, months) : null);
    const daily = r.when === '운행 전' && v.dailyServiceAlert === true;
    if (daily) nextDate = lastDate === today ? C.addDays(today, 1) : today; // 운행을 하지 않은 날의 연체를 누적하지 않는다.
    const signal = r.monitor && v.oilWarning;
    // 기준을 입력한 날은 오일을 교환한 날이 아니다. km만 나중에 보충해도 계기판 표시를 유지한다.
    const activeSignal = signal && sourceDate(signal.date, today) && (!b?.date || b.first || signal.date > b.date ||
      signal.date === b.date && (!b.log || signal.after === b.id));
    const reset = !!(activeSignal && signal.type === 'reset'), warning = !!activeSignal && !reset;
    if (reset) { km = 5000; nextKm = lastKm == null ? null : lastKm + km; }
    if (warning && kmValue(signal.km) != null) {
      nextKm = signal.km + 1000;
      const atMessage = { date: signal.date, odometer: signal.km };
      if (newer(reading, atMessage)) reading = atMessage;
    }
    const stale = reading && (reading.stale || C.daysBetween(reading.date, today) > 120);
    // 오래된 실측도 이미 한계에 도달했다는 근거가 될 수 있지만 오늘의 '남은 거리'로 외삽하지 않는다.
    const current = reading && (!stale || nextKm != null && reading.odometer >= nextKm) &&
      (!lastDate || reading.date >= lastDate) && (lastKm == null || reading.odometer >= lastKm) &&
      (!warning || signal.km == null || reading.odometer >= signal.km) ? reading.odometer : null;
    const remainKm = nextKm != null && current != null ? nextKm - current : null;
    const inTargetMonth = r.monthOnly && nextDate?.slice(0, 7) === today.slice(0, 7);
    const days = inTargetMonth ? 0 : nextDate ? C.daysBetween(today, nextDate) : null;
    const ratios = [];
    if (remainKm != null && lastKm != null && nextKm > lastKm) ratios.push(1 - remainKm / (nextKm - lastKm));
    if (days != null && lastDate && nextDate > lastDate) ratios.push(1 - days / C.daysBetween(lastDate, nextDate));
    const progress = ratios.length ? Math.max(0, ...ratios) : null;
    const left = [remainKm, days].filter(x => x != null), reasons = [];
    if (remainKm != null && remainKm <= 0) reasons.push('거리');
    if (days != null && days <= 0) reasons.push(daily ? '오늘 운행 전' : '기간');
    if (warning) reasons.push('계기판 교환 메시지');
    let status = left.some(x => x < 0) ? 'overdue' : reasons.length ? 'due' : left.length ? (progress >= .85 ? 'soon' : 'ok') :
      !km && !months && !r.targetDate && r.targetKm == null ? (r.unverified ? 'verify' : 'condition') : 'unknown';
    const needs = [];
    if (nextKm != null && remainKm == null || km && nextKm == null) needs.push(nextKm == null ? '마지막 작업 km 필요' : '현재 실측 km 필요');
    if (months && !nextDate) needs.push('마지막 작업일 필요');
    if (r.kmUnverified) needs.push('거리 주기는 보유 설명서 대조 필요');
    if (status === 'ok' && needs.length) status = 'partial';
    const cycle = JSON.stringify([v.id, r.id, b?.id, lastKm, lastDate, nextKm, nextDate, activeSignal ? [signal.date, signal.type || 'warning'] : null]);
    return { ...r, km, months, daily, vehicleId: v.id, label: r.label || meta.label || r.item, icon: meta.icon || '🔧', actionLabel: actions[r.action],
      asOf: stale && remainKm != null ? reading.date : null, baseId: b?.id || null, lastDate, lastKm, nextKm, nextDate, remainKm, days, reasons, needs, progress, status, cycle, warning, reset, first: !!b?.first };
  }
  function validTargetDate(m) {
    if (!B.validDate(m.nextDate) || !B.validDate(m.date)) return false;
    return m.nextMonthOnly ? C.monthKey(m.nextDate) >= C.monthKey(m.date) : m.nextDate >= m.date;
  }
  function rows(vid, today = C.todayISO()) {
    const d = db(), v = d.vehicles().find(x => x.id === vid); if (!v) return [];
    const logs = d.getState().maintLogs.filter(m => m.vehicleId === vid), base = bases(v, logs, today);
    const meter = latestReading(v, d.getState().fuelLogs, logs, today), rules = ruleList(v, d.schedules(vid));
    const out = rules.map(r => {
      let b = base.get(key(r.item, r.action));
      const replaced = r.inspectAfterReplace && base.get(key(r.item, 'replace'));
      if (replaced && preferBase(b, replaced)) b = replaced;
      return evaluate(v, r, b, meter, today);
    });
    // 명세서의 다음 권장은 별도 1회 일정이다. 제조사 기준을 연장하거나 영구 주기로 복사하지 않는다.
    for (const [k, b] of base) {
      const m = b.log; if (!m) continue;
      const targetDate = validTargetDate(m) ? m.nextDate : null;
      const targetKm = kmValue(m.nextKm) > (b.km ?? -1) ? kmValue(m.nextKm) : null;
      if (!targetDate && targetKm == null) continue;
      out.push(evaluate(v, { id: 'order:' + k, item: m.itemKey, action: actionOf(m), targetDate, targetKm,
        monthOnly: !!m.nextMonthOnly, origin: 'order', source: '정비 기록 권장 · ' + (m.invoice || m.shop || m.date) }, b, meter, today));
    }
    return out.sort((a, b) => rank.indexOf(a.status) - rank.indexOf(b.status) || (b.progress || 0) - (a.progress || 0));
  }
  function interval(r) {
    if (r.origin === 'order') return '작업지시서·직접 입력한 다음 목표 (1회)';
    if (r.when) return r.daily ? '매일 첫 운행 전 안내' : r.when;
    if (r.unverified) return '고정 주기 자동 판정 보류';
    return [r.monitor && (r.reset ? '실수 리셋 · 직전 교환 기준' : '계기판 교환 메시지'), r.km && C.num(r.km) + 'km', r.months && r.months + '개월'].filter(Boolean).join(' 또는 ') || '고정 주기 없음';
  }
  function targets(r) {
    return [r.nextKm != null && C.num(r.nextKm) + 'km' + (r.remainKm == null ? ' (실측 필요)' : r.remainKm === 0 ? ' (도달)' : ' (' + C.num(Math.abs(r.remainKm)) + 'km ' + (r.remainKm < 0 ? '초과' : '남음') + ')') + (r.asOf ? ' · ' + r.asOf + ' 실측' : ''),
      r.nextDate && (r.monthOnly ? r.nextDate.slice(0, 7) + ' 중' : r.nextDate) + (r.monthOnly ? '' : ' (' + (r.days === 0 ? 'D-DAY' : (r.days > 0 ? 'D-' : 'D+') + Math.abs(r.days)) + ')')].filter(Boolean).join(' 또는 ');
  }
  const fleetRows = () => db().vehicles().flatMap(v => rows(v.id));
  const fleetDue = (all = fleetRows()) => all.filter(reached).sort((a, b) => rank.indexOf(a.status) - rank.indexOf(b.status));
  global.SERVICE = { actions, statuses, profiles: catalog.profiles, ruleList, validRule, validTargetDate, key, actionOf, rows, reached, fleetRows, fleetDue, interval, targets, kmValue, directReading, latestReading };
})(typeof window !== 'undefined' ? window : globalThis);
