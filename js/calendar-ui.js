/* 차량 캘린더. 날짜/필터 선택은 조회만 하며 개인 일정 이외의 수정은 원본 화면으로 연결한다. */
(function (global) {
  'use strict';
  const C = global.CORE, B = global.BOOK, DB = global.DB, M = global.CAR_CALENDAR, { $, esc } = C;
  const week = ['일', '월', '화', '수', '목', '금', '토'];
  const car = vid => DB.vehicles().find(v => v.id === vid);
  const shortDate = d => Number(d.slice(5, 7)) + '월 ' + Number(d.slice(8)) + '일';
  const monthTitle = m => m.slice(0, 4) + '년 ' + Number(m.slice(5)) + '월';
  const dateButton = (act, label) => `<button type="button" data-act="cal-${act}" aria-label="${label}">${act === 'prev' ? '‹' : act === 'next' ? '›' : label}</button>`;
  const action = (act, label, e, extra = '') => `<button type="button" class="mini" data-act="${act}" data-vid="${esc(e.vehicleId)}" data-id="${esc(e.id)}" ${extra}>${esc(label)}</button>`;
  const close = '<button type="button" class="btn ghost" data-close="1">닫기</button>';

  global.createCalendarUI = function ({ scope, renderAll, openSheet, closeSheet, confirmDelete, showToast, taskActions, openRecord }) {
    let selected = null, filter = 'all', model;
    const day = () => selected || C.todayISO();
    const visible = e => filter === 'all' || e.group === filter;
    function controls(e) {
      const v = car(e.vehicleId); if (!v) return '';
      switch (e.origin) {
        case 'reminder': {
          const r = !e.virtual && DB.reminders(v.id).find(r => r.id === e.id);
          const refs = r ? DB.documents(v.id).filter(d => d.reminderId === r.id).map(d => action('lib-view', '📁 ' + d.title, d)).join('') : '';
          return (r ? taskActions(v, r) : e.virtual ? action('svc-car', '차량 정보 보기', e) : '') + (B.isAppointment(r) ?
            ((!r.completedAt ? action('cal-edit', '일정 수정', e) : '') + action('cal-remove', '삭제', e)) : '') +
            (!e.completedAt ? action('book-calendar', '폰 캘린더 (.ics)', e) : '') + refs;
        }
        case 'inspection': return action('svc-car', '차량 정보 보기', e);
        case 'warranty': return action('book-history', '정비 이력 보기', e);
        case 'service': return action('svc-go', '정비 기준 보기', e) + (e.date && e.date >= C.todayISO() ? action('svc-calendar', '날짜 알림 (.ics)', e) : '');
        case 'expense': return action('book-expense', '지출·영수증', { vehicleId: e.evidenceVehicleId, id: e.id }) + action('book-month', '월 정산 보기', e, `data-month="${esc(C.monthKey(e.date))}"`);
        case 'fuel': case 'maint': return action('cal-record', '기록 열기', e, `data-kind="${e.origin}"`);
        default: return '';
      }
    }
    function card(e) {
      return `<article class="cal-entry cal-${e.group}" data-origin="${esc(e.origin)}">
        <div class="cal-meta"><span class="cal-tag"><i></i>${esc(e.tag)}</span><span>${esc(e.vehicleName)} · ${esc(e.plate)}</span>${e.time ? `<time>${esc(e.time)}</time>` : ''}</div>
        <h3>${esc(e.title)}${e.completedAt ? '<small class="cal-done">완료</small>' : ''}</h3>
        ${e.note ? `<p>${esc(e.note)}</p>` : ''}${e.completedAt ? `<p>완료 기록 ${esc(e.completedAt)}</p>` : ''}
        <div class="cal-actions">${controls(e)}</div></article>`;
    }
    function draw() {
      const date = day(), month = C.monthKey(date), today = C.todayISO(), list = model.entries.filter(visible);
      const byDay = new Map();
      for (const e of list) { if (!byDay.has(e.date)) byDay.set(e.date, []); byDay.get(e.date).push(e); }
      const onDay = byDay.get(date) || [], loose = model.monthOnly.filter(visible), isToday = date === today;
      const nearby = list.find(e => e.date > date) || list.at(-1);
      const plans = list.filter(e => e.group === 'plan').length + loose.length;
      const tally = filter === 'all' ? `일정 ${plans}건 · 기록 ${list.length + loose.length - plans}건` : `${M.groups[filter]} ${list.length + loose.length}건`;
      const filters = Object.entries({ all: '전체', ...M.groups }).map(([k, text]) => `<button type="button" class="cal-choice cal-${k}" data-act="cal-filter" data-kind="${k}" aria-pressed="${k === filter}">${k !== 'all' ? '<i></i>' : ''}${text}</button>`).join('');
      const buttons = model.days.map(d => {
        if (!d) return '<span class="cal-pad" aria-hidden="true"></span>';
        const rows = byDay.get(d) || [], kinds = [...new Set(rows.map(e => e.group))];
        const label = monthTitle(month) + ' ' + Number(d.slice(8)) + '일 ' + C.weekdayKo(d) + '요일 · ' + (rows.length ? rows.length + '건' : '항목 없음');
        return `<button type="button" data-act="cal-day" data-date="${d}" aria-label="${esc(label)}" aria-pressed="${d === date}" tabindex="${d === date ? 0 : -1}" ${d === today ? 'aria-current="date"' : ''}>
          <span class="cal-num">${Number(d.slice(8))}</span><span class="cal-dots" aria-hidden="true">${kinds.map(k => `<i class="cal-${k}"></i>`).join('')}</span></button>`;
      }).join('');
      $('#view-calendar').innerHTML = `<header class="cal-head"><div><div class="cal-kicker">월간 차계부 <span>／</span> ${esc(scope() === null ? '전체 차량' : car(scope())?.name || '선택 차량')}</div><h1>차량 캘린더</h1></div>
        <button type="button" class="btn primary" data-act="cal-add">＋ 일정 추가</button></header>
        <section class="cal-paper" aria-label="월간 달력"><div class="cal-toolbar"><div><h2><button type="button" data-act="cal-jump" title="연월 선택" aria-label="${monthTitle(month)}, 연월 선택">${monthTitle(month)} <span>⌄</span></button></h2><div class="cal-tally">${tally}</div></div>
        <div class="cal-nav">${dateButton('prev', '이전 달')}${dateButton('today', '오늘')}${dateButton('next', '다음 달')}</div></div>
        <div class="cal-week" aria-hidden="true">${week.map(w => `<span>${w}</span>`).join('')}</div>
        <div class="cal-grid" id="calGrid" role="group" aria-label="날짜 선택, 방향키로 이동">${buttons}</div>
        <div class="cal-filters" role="group" aria-label="표시할 항목 종류">${filters}</div></section>
        <section class="cal-day-list" id="calDay" aria-labelledby="calDayTitle"><header><div class="cal-kicker">${isToday ? '오늘의 내역' : '선택한 날'}</div><h2 id="calDayTitle" tabindex="-1">${shortDate(date)} <small>${C.weekdayKo(date)}요일</small></h2><span class="cal-total">${onDay.length}건</span></header>
        ${onDay.length ? onDay.map(card).join('') : `<div class="cal-empty"><strong>${filter === 'all' ? '이 날짜에는 일정이나 기록이 없어요.' : '이 날짜에는 ' + M.groups[filter] + ' 항목이 없어요.'}</strong>${nearby ? `<button type="button" class="cal-near" data-act="cal-list-day" data-date="${nearby.date}">${nearby.date > date ? '다음' : '이전'} 항목 · ${shortDate(nearby.date)} ${esc(nearby.title)} ›</button>` : '<span>새 일정을 추가하거나 다른 달을 선택하세요.</span>'}</div>`}</section>
        ${loose.length ? `<section class="cal-unscheduled"><h2>이달 중 <small>날짜 미정 · ${loose.length}건</small></h2>${loose.map(card).join('')}</section>` : ''}
        <details class="cal-overview"><summary>이달 전체 목록 <b>${list.length}건</b></summary>
          ${list.length ? [...byDay].map(([d, rows]) => `<button type="button" data-act="cal-list-day" data-date="${d}"><time>${Number(d.slice(8))}일 (${C.weekdayKo(d)})</time><span>${esc(rows[0].title)}</span><b>${rows.length}건 ›</b></button>`).join('') : '<p class="muted">표시할 날짜별 항목이 없습니다.</p>'}</details>
        <p class="cal-footnote">거리만 정해진 정비와 운행 전 점검은 🔔에서 확인하세요. 달력에는 날짜를 추정해 넣지 않습니다.</p>`;
      $('#calGrid').onkeydown = ev => {
        if (!ev.target.matches('[data-date]') || ev.altKey || ev.ctrlKey || ev.metaKey) return;
        const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[ev.key];
        if (offset != null) { ev.preventDefault(); move(C.addDays(ev.target.dataset.date, offset), 'day'); }
      };
    }
    function render() { model = M.month(C.monthKey(day()), scope()); draw(); }
    function move(date, focus) {
      if (date !== null && !B.validDate(date)) return;
      selected = date;
      if (!model?.days.includes(day())) render(); else draw();
      const sel = focus === 'day' ? '#calGrid [aria-pressed="true"]' : `[data-act="cal-${focus}"]`;
      $(sel, $('#view-calendar'))?.focus({ preventScroll: true });
    }
    function jump() {
      openSheet('연월 선택', `<form id="calJumpForm"><label class="field"><span>표시할 연월</span><input type="month" id="calMonth" value="${C.monthKey(day())}" required placeholder="YYYY-MM"></label></form>`,
        close + '<button class="btn primary" form="calJumpForm">이동</button>', () => {
          $('#calJumpForm').onsubmit = ev => { ev.preventDefault(); const m = $('#calMonth').value;
            if (!M.validMonth(m)) return showToast('연월을 확인하세요.', 'err');
            closeSheet(); move(m === C.monthKey(C.todayISO()) ? null : m + '-01', 'jump'); };
        });
    }
    function edit(vid, id) {
      const r = id && DB.reminders(vid).find(r => B.isAppointment(r) && r.id === id);
      if (id && (!r || r.completedAt)) return showToast('수정할 수 있는 내 일정이 아닙니다.');
      const locked = r ? vid : scope();
      const options = DB.vehicles().map(v => `<option value="${esc(v.id)}" ${v.id === locked ? 'selected' : ''}>${esc(v.name)} · ${esc(v.plate)}</option>`).join('');
      openSheet(r ? '내 일정 수정' : '내 일정 추가', `<form id="calForm"><label class="field"><span>차량</span><select id="calVehicle" required ${locked !== null ? 'disabled' : ''}>${locked === null ? '<option value="">차량 선택</option>' : ''}${options}</select></label>
        <label class="field"><span>일정 이름</span><input id="calTitle" required maxlength="100" value="${esc(r?.title)}" placeholder="예: 정비소 방문 예약"></label>
        <div class="form-grid"><label class="field"><span>날짜</span><input id="calDate" type="date" required value="${esc(r?.due || day())}"></label>
        <label class="field"><span>시각 (비우면 종일)</span><input id="calTime" type="time" value="${esc(r?.time)}"></label></div>
        <label class="field"><span>메모 (선택)</span><textarea id="calNote" maxlength="1000" placeholder="장소나 준비물을 적어 두세요.">${esc(r?.note)}</textarea></label>
        <p class="tiny muted">이 기기의 차량 일정에 저장합니다. 완료 표시만으로 지출이나 정비 이력을 만들지 않습니다.</p><div id="calError" role="alert"></div></form>`,
        close + '<button class="btn primary" form="calForm" id="calSave">일정 저장</button>', () => {
          const form = $('#calForm'); form.onsubmit = async ev => {
            ev.preventDefault(); const btn = $('#calSave'), msg = $('#calError'); if (btn.disabled) return; btn.disabled = true;
            try {
              const saved = await DB.saveAppointment(locked ?? $('#calVehicle').value, { title: $('#calTitle').value, due: $('#calDate').value, time: $('#calTime').value, note: $('#calNote').value }, id);
              if (form.isConnected && !$('#sheet').hidden) { selected = saved.due; if (!['all','plan'].includes(filter)) filter = 'plan'; closeSheet(); }
              renderAll(); showToast('일정을 저장했습니다.', 'ok');
            } catch (err) { msg.textContent = err.message; btn.disabled = false; }
          };
        });
    }
    function handle(t) {
      const { act, vid, id, kind, date } = t.dataset;
      if (act === 'cal-prev' || act === 'cal-next') move(C.addMonths(day(), act === 'cal-prev' ? -1 : 1), act.slice(4));
      if (act === 'cal-today') move(null, 'today');
      if (act === 'cal-jump') jump();
      if (act === 'cal-day' || act === 'cal-list-day') { move(date, 'day'); if (act === 'cal-list-day') { $('#calDayTitle').focus({ preventScroll: true }); $('#calDay').scrollIntoView({ block: 'start' }); } }
      if (act === 'cal-filter' && (kind === 'all' || Object.hasOwn(M.groups, kind))) { filter = kind; draw(); $('.cal-choice[aria-pressed="true"]').focus({ preventScroll: true }); }
      if (act === 'cal-add') edit();
      if (!vid || !car(vid) || (scope() !== null && scope() !== vid)) return;
      if (act === 'cal-edit') edit(vid, id);
      if (act === 'cal-remove') confirmDelete('이 일정을 삭제할까요? 연결된 자료는 자료실에 남습니다.', async () => {
        try { await DB.removeAppointment(vid, id); renderAll(); showToast('일정을 삭제했습니다.'); } catch (err) { showToast(err.message, 'err'); }
      });
      if (act === 'cal-record') openRecord(vid, kind, id);
    }
    return { render, handle, reset(date) { selected = B.validDate(date) ? date : null; filter = 'all'; } };
  };
})(window);
