/* 고지서/증권 본문 → 읽기 전용 후보. 저장·일정 연결·캘린더 가져오기는 별도 사용자 동작이다. */
(function (global) {
  'use strict';
  const C = global.CORE, B = global.BOOK;
  const datePattern = '(20\\d{2})\\s*(?:[./-]|년)\\s*(\\d{1,2})\\s*(?:[./-]|월)\\s*(\\d{1,2})(?:일)?';
  const iso = m => { const s = m && [m[1], C.pad(m[2]), C.pad(m[3])].join('-'); return B.validDate(s) ? s : ''; };
  const unique = xs => { const values = [...new Set(xs.filter(Boolean))]; return values.length === 1 ? values[0] : null; };
  const dueLabel = /납부\s*(?:기한|기일|마감)|납기(?:일|한)?|만기(?:일)?|만료(?:일)?|종료(?:일)?|마감(?:일)?|기한/;
  function draft(title, text, activeId) {
    const db = global.DB, src = String(title || '') + '\n' + String(text || ''), flat = src.replace(/\s+/g, ' ');
    const normalized = src.normalize('NFKC');
    const vehicle = C.vehicleScope(normalized, db.vehicles(), null);
    const hasVehicle = db.vehicles().some(v => C.withoutVehicle(normalized, v) !== normalized);
    const vehicleId = vehicle ? vehicle.id : hasVehicle ? '' : activeId;
    const insurance = /보험|증권/.test(src), tax = /부담금|자동차세|세금|지방세/.test(src);
    const subject = (flat.match(/환경\s*개선\s*부담금|자동차세|지방세|통행료|주차료|과태료/) || [])[0];
    const dates = [];
    for (const m of flat.matchAll(new RegExp('(?:' + dueLabel.source + ')\\s*[:：은는]?\\s*' + datePattern, 'g'))) dates.push(iso(m));
    if (!dates.length && insurance) {
      const range = flat.match(new RegExp('(?:보험\\s*기간|보장\\s*기간)\\s*[:：]?\\s*' + datePattern + '\\s*(?:부터|[~～–—-])\\s*' + datePattern));
      if (range) dates.push(iso([null, ...range.slice(4)]));
    }
    if (!dates.length) {
      const reverse = flat.match(new RegExp(datePattern + '\\s*(?:까지\\s*(?:납부|납입)|납부\\s*마감)'));
      if (reverse) dates.push(iso(reverse));
    }
    const due = unique(dates) || '';
    const amounts = s => [...s.matchAll(/([\d,]+)\s*원/g)].map(m => C.parseNum(m[1])).filter(B.validAmount);
    const labeled = [...flat.matchAll(/(?:납부\s*(?:금액|할\s*금액)|청구\s*금액|합계|총\s*보험료|보험료)\s*[:：]?\s*([\d,]+)\s*원/g)].map(m => C.parseNum(m[1]));
    const amount = unique(labeled.length ? labeled : amounts(src));
    const isNotice = !!(subject || /고지서|납부|납기|증권|보험기간|보험\s*만기|보험료/.test(src));
    const pay = !!subject || /납부|납입/.test(src), name = subject ? subject.replace(/\s/g, '') + ' 납부' : insurance && !pay ? '보험 만기' : String(title || '').trim().slice(0, 100);
    return { isNotice, vehicleId, detected: !!vehicle, conflict: hasVehicle && !vehicle, title: name, due, amount,
      kind: pay ? 'tax' : 'task', category: insurance ? 'insurance' : tax ? 'tax' : 'other' };
  }
  function suggest(d, rows) {
    const norm = s => String(s || '').replace(/[\d,]+\s*원|\s|납부|고지서/g, '').toLowerCase();
    const term = norm(d.title);
    if (!term) return null;
    const scored = rows.filter(r => !r.completedAt && !(d.isNotice && B.isAppointment(r))).map(r => {
      const name = norm(r.title), related = name && (name.includes(term) || term.includes(name));
      return { r, score: related ? 1 + Number(d.due === r.due) + Number(!!d.amount && d.amount === B.amountOf(r)) : 0 };
    }).filter(x => x.score).sort((a, b) => b.score - a.score);
    return scored.length && (!scored[1] || scored[0].score > scored[1].score) ? scored[0].r : null;
  }
  const escape = s => String(s).replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,');
  // RFC 5545: UTF-8 문자를 자르지 않고 75옥텟에서 접는다.
  function fold(line) {
    const enc = new TextEncoder(); let out = '', bytes = 0;
    for (const ch of line) { const n = enc.encode(ch).length; if (bytes + n > 75) { out += '\r\n '; bytes = 1; } out += ch; bytes += n; }
    return out;
  }
  function calendars(entries, alarmDays = [7, 1]) {
    if (!entries.length) throw Error('내보낼 날짜가 없습니다.');
    const day = s => s.replace(/-/g, ''), stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const alarms = [...new Set(alarmDays)].filter(n => Number.isSafeInteger(n) && n >= 0);
    const events = entries.flatMap(({ v, r }) => {
      const due = r && B.nextDue(r);
      if (!r || v.id !== r.vehicleId || !B.validDate(due)) throw new Error('확인한 일정과 기한이 필요합니다.');
      // 직접 입력한 시각은 기기 현지 시각(floating time). 날짜만 있는 기존 기한은 계속 종일 일정이다.
      if (B.isAppointment(r) && r.time && !B.validTime(r.time)) throw Error('일정 시각을 확인해 주세요.');
      const start = B.isAppointment(r) && r.time ? ['DTSTART:' + day(due) + 'T' + r.time.replace(':', '') + '00'] :
        ['DTSTART;VALUE=DATE:' + day(due), 'DTEND;VALUE=DATE:' + day(C.addDays(due, 1))];
      return ['BEGIN:VEVENT', 'UID:' + encodeURIComponent(v.id) + '.' + encodeURIComponent(r.id) + '@my-car-log', 'DTSTAMP:' + stamp,
        ...start, 'SUMMARY:' + escape(v.name + ' · ' + r.title),
        ...alarms.flatMap(n => ['BEGIN:VALARM', 'ACTION:DISPLAY', n ? 'TRIGGER:-P' + n + 'D' : 'TRIGGER:PT0M', 'DESCRIPTION:' + escape('차량 일정 ' + (n ? 'D-' + n : '당일') + ': ' + r.title), 'END:VALARM']), 'END:VEVENT'];
    });
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//My Car Log//Deadlines KO//EN', 'CALSCALE:GREGORIAN', ...events, 'END:VCALENDAR', ''].map(fold).join('\r\n');
  }
  const calendar = (v, r, days) => calendars([{ v, r }], days);
  function downloadCalendars(entries, alarmDays, name) {
    const href = URL.createObjectURL(new Blob([calendars(entries, alarmDays)], { type: 'text/calendar;charset=utf-8' }));
    const a = document.createElement('a'); a.href = href; a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(href), 60000);
  }
  const downloadCalendar = (v, r, days) => downloadCalendars([{ v, r }], days, '차량일정-' + B.nextDue(r) + '.ics');
  global.NOTICE = { draft, suggest, calendar, downloadCalendar, downloadCalendars };
})(typeof window !== 'undefined' ? window : globalThis);
