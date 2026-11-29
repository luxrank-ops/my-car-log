/* 홈 장부와 후속 관리. 모든 폼은 열 때의 대상 ID를 캡처한다. */
(function (global) {
  'use strict';
  const C = global.CORE, B = global.BOOK, DB = global.DB, L = global.LIBRARY, { $, esc, won, num } = C;
  const attr = (v, id) => `data-vid="${esc(v || '')}" data-id="${esc(id || '')}"`;
  const car = id => DB.vehicles().find(v => v.id === id);
  const monthNow = () => C.monthKey(C.todayISO());
  const options = (labels, val) => Object.entries(labels).map(([k, text]) => `<option value="${esc(k)}" ${k === val ? 'selected' : ''}>${esc(text)}</option>`).join('');
  const carOptions = selected => DB.vehicles().map(v => `<option value="${esc(v.id)}" ${v.id === selected ? 'selected' : ''}>${esc(v.name)} · ${esc(v.plate)}</option>`).join('');
  const field = (title, input) => `<label class="field"><span>${title}</span>${input}</label>`;
  const text = (id, value, rest = '') => `<input id="${id}" value="${esc(value)}" ${rest}>`;
  const mini = (act, label, vid, id, extra = '') => `<button type="button" class="mini" data-act="book-${act}" ${attr(vid, id)} ${extra}>${esc(label)}</button>`;
  const button = (act, label, vid, id) => `<button class="btn primary" data-act="book-${act}" ${attr(vid, id)}>${esc(label)}</button>`;
  const sourceButton = (vid, d) => `<button type="button" class="mini" data-act="lib-view" ${attr(vid, d.id)}>📁 ${esc(d.title)}</button>`;
  global.createBookUI = function ({ openSheet, renderAll, showToast, confirmDelete, active }) {
    function home(v) {
      const report = B.monthly(), open = DB.reminders(v.id).filter(r => B.isFollowUp(r) && r.followUp.stage !== 'done').length;
      return `<div class="book-hero"><div><span class="book-kicker">${esc(report.month)} · 전체 ${report.rows.length}대</span><h2>이번 달 차량 지출</h2><div class="book-total">${won(report.total)}</div><small>전월 대비 ${B.diff(report.delta)}${report.pending ? ' · 배정/금액 대기 ' + report.pending + '건' : ''}</small></div>
        <button class="btn small" data-act="book-month">월 정산 보기 ›</button></div>
        <div class="book-tools">${mini('expense', '＋ 보험·세금·기타 지출', v.id)}${mini('history', '정비 이력 한 장', v.id)}${mini('follow', '리콜·무상수리' + (open ? ' · ' + open : ''), v.id)}</div>`;
    }
    function linkHTML(l) {
      if (!l) return '';
      const labels = { month: '월 정산 보기', history: '정비소용 한 장 보기', expense: '지출·영수증', follow: '후속 관리 열기' };
      return labels[l.type] ? mini(l.type, labels[l.type], l.vid, l.id, `data-month="${esc(l.month || '')}" data-topic="${esc(l.topic || '')}"`) : '';
    }
    function month(value = monthNow(), vid = '') {
      const r = B.monthly(value, vid), ledger = DB.expenses().filter(e => C.monthKey(e.date) === value && (!vid || e.vehicleId === vid || (!e.vehicleId && DB.evidenceOwner(e) === vid))).sort((a, b) => b.date.localeCompare(a.date));
      const chips = Object.keys(B.categories).map(k => `<div><small>${B.categories[k]}</small><b>${won(r.amounts[k])}</b></div>`).join('');
      const pend = e => !B.completeExpense(e) ? `<span class="pill a">${!e.vehicleId ? '차량 배정 대기' : '금액 확인 대기'}</span>` : '';
      openSheet('월별 차량 정산', `<div class="form-grid book-controls">${field('정산 월', text('bookMonth', value, 'type="month" required'))}${field('차량 범위', `<select id="bookScope"><option value="">전체 차량</option>${carOptions(vid)}</select>`)}</div>
        <section class="book-summary"><div class="book-kicker">기록된 지출 · ${r.rows.length}대</div><div class="book-total">${won(r.total)}</div><div>전월 대비 ${B.diff(r.delta)}</div><small>가장 많이 늘어난 항목: ${r.largest ? B.categories[r.largest] + ' ' + B.diff(r.changes[r.largest]) : '증가 항목 없음'}</small></section>
        <div class="book-cats">${chips}</div>
        <h4>차량별 정산</h4>${r.rows.map(v => `<div class="book-line"><div class="row-split"><b>${esc(v.name)}</b><strong>${won(v.total)}</strong></div><p>${B.breakdown(v.amounts)}</p><small>전월 대비 ${B.diff(v.delta)} · 원/km: ${B.rate(v.perKm)}${v.km ? ' (' + num(v.km) + 'km)' : ''}</small></div>`).join('')}
        <p class="form-note">전체 원/km: <b>${B.rate(r.perKm)}</b><br>월초(또는 전월 말)와 월말(진행 중이면 오늘)의 실제 계기판 차이가 필요합니다. 금액 미상 ${r.unknown}건 · 차량/금액 대기 ${r.pending}건 제외. 증권 보험료나 고지서만으로 지출을 만들지 않습니다.</p>
        <h4>보험·세금·기타 내역</h4>${ledger.length ? ledger.map(e => `<div class="book-line row-split"><div><b>${esc(e.title)}</b> ${pend(e)}<p>${esc(e.date)} · ${esc((car(e.vehicleId) || {}).name || '미배정')} · ${B.categories[e.category]} · ${e.amount ? won(e.amount) : '금액 미확인'}</p></div>${mini('expense', '지출·증빙', DB.evidenceOwner(e), e.id)}</div>`).join('') : '<p class="muted">이 달에 직접 기록한 납부·기타 지출이 없습니다.</p>'}
        <p class="tiny muted">주유·정비는 해당 탭에 입력한 금액을 한 번만 합산합니다. 다시 지출로 입력하지 마세요.</p>`,
        `<button class="btn primary" id="newExpense">＋ 보험·세금·기타 지출</button>`, () => {
          $('#bookMonth').onchange = e => { if (B.validDate(e.target.value + '-01')) month(e.target.value, vid); };
          $('#bookScope').onchange = e => month(value, e.target.value);
          $('#newExpense').onclick = () => expense(vid || active(), null, value === monthNow() ? C.todayISO() : value + '-01');
        });
    }
    function expense(scope, id, date) {
      const e = id && DB.expenses().find(x => x.id === id && DB.evidenceOwner(x) === scope);
      if (!car(scope) || (id && !e)) return showToast('이 지출은 되돌렸거나 삭제했습니다.', 'err');
      const src = e && e.reminderId && DB.reminders(e.sourceVehicleId).find(r => r.id === e.reminderId);
      const vid = e ? e.vehicleId : scope, owner = src ? e.sourceVehicleId : vid;
      const docs = DB.documents(owner), refs = src ? docs.filter(d => d.reminderId === src.id || d.id === e.documentId) : docs.filter(d => e && d.id === e.documentId);
      const docOpts = vid => '<option value="">선택 안 함</option>' + DB.documents(vid).map(d => `<option value="${esc(d.id)}" ${e && e.documentId === d.id ? 'selected' : ''}>${esc(d.title)}</option>`).join('');
      const form = `<form id="expenseForm">${src ? `<div class="form-note">연결 일정 · ${esc(car(scope).name)}<br><b>${esc(src.title)}</b> (기한 ${esc(src.due)})<br>${esc(src.note || '')}</div>` : ''}
        ${field(vid ? '비용 차량' : '비용은 어느 차에 넣을까요?', `<select id="expVehicle" required><option value="" disabled ${vid ? '' : 'selected'}>비용 차량 선택</option>${carOptions(vid)}</select>`)}
        <div class="form-grid">${field('납부·지출일', text('expDate', (e && e.date) || date || C.todayISO(), `type="date" max="${C.todayISO()}" required`))}${field('분류', `<select id="expCat">${options({ insurance: '보험', tax: '세금', other: '기타' }, e ? e.category : 'other')}</select>`)}</div>
        ${field('지출 이름', text('expTitle', e && e.title, 'required maxlength="100" placeholder="예: 공영주차장 주차료"'))}${field('실제 낸 금액 (원)', text('expAmount', e && e.amount, 'type="number" inputmode="numeric" min="1" step="1" required'))}
        <h4>영수증·증빙</h4>${refs.length ? `<div class="book-tools">${refs.map(d => sourceButton(owner, d)).join('')}</div>` : ''}
        ${field('기존 자료를 영수증으로 지정', `<select id="expDoc">${docOpts(owner)}</select>`)}${field('또는 영수증 첨부 (선택 · 2MB)', `<input type="file" id="expFile" accept="${L.accept}">`)}
        <p class="tiny muted">영수증은 ${src ? esc(car(scope).name) + ' 일정의' : '비용 차량의'} 정보 저장소에 보관합니다. 원본은 외부로 보내지 않습니다. 고지서와 납부 영수증은 별개입니다.</p>
        <div class="hint" id="expMsg" role="status"></div></form>`;
      openSheet(e ? '지출·영수증' : '지출 기록 추가', form,
        (e && !src ? '<button class="btn ghost" id="expDelete">삭제</button>' : '') + '<button class="btn primary" form="expenseForm" id="expSave">지출 저장</button>', () => {
          const f = $('#expenseForm'), msg = $('#expMsg'), save = $('#expSave');
          if (!src) $('#expVehicle').onchange = ev => { $('#expDoc').innerHTML = docOpts(ev.target.value); };
          if ($('#expDelete')) $('#expDelete').onclick = () => confirmDelete('이 지출을 삭제할까요? 영수증 자료는 남습니다.', async () => {
            try { await DB.removeExpense(scope, id); renderAll(); month(C.monthKey(e.date)); } catch (err) { showToast(err.message, 'err'); }
          });
          f.onsubmit = async ev => {
            ev.preventDefault(); if (save.disabled) return; save.disabled = true;
            const input = { vehicleId: $('#expVehicle').value, date: $('#expDate').value, title: $('#expTitle').value, category: $('#expCat').value, amount: Number($('#expAmount').value), documentId: $('#expDoc').value };
            const file = $('#expFile').files[0];
            try {
              let receipt;
              if (file) { const upload = await L.readUpload(file); receipt = { file: upload.file, title: (input.title + ' 영수증').slice(0, L.MAX_TITLE), text: (upload.text || input.date + ' · ' + input.title + ' · ' + won(input.amount)).slice(0, L.MAX_TEXT) }; }
              await DB.saveExpense(scope, input, id, receipt); renderAll(); if (f.isConnected && !$('#sheet').hidden) month(C.monthKey(input.date)); showToast('지출과 증빙을 저장했습니다.', 'ok');
            } catch (err) { msg.textContent = err.message; save.disabled = false; }
          };
        });
    }
    function history(vid, topic = '', page = 0) {
      const h = B.serviceHistory(vid, topic), size = 4, pages = Math.max(1, Math.ceil(h.rows.length / size));
      page = Math.min(Math.max(0, page), pages - 1);
      const rows = h.rows.slice(page * size, page * size + size);
      const originals = rows.flatMap(r => [r.statementId ? sourceButton(vid, { id: r.statementId, title: r.statement }) : '',
        r.photos ? `<button type="button" class="mini" data-act="view-photo" data-kind="maint" data-id="${esc(r.recordId)}">${esc(r.item)} · 사진 ${r.photos}장</button>` : '']).filter(Boolean);
      const sheet = `<article class="service-paper" id="servicePaper"><div class="book-kicker">정비소 전달용 · 개인 정비 메모</div><h2>${esc(h.name)} · ${esc(h.topic || '전체 정비')} 이력</h2>
        <p class="paper-meta">번호판 / 차대번호 가림 · ${esc(C.todayISO())} 작성</p>
        ${rows.map(r => `<section><small>${esc(r.date)} · ${r.odometer != null ? num(r.odometer) + 'km' : '주행거리 미입력'}</small><h3>${esc(r.item)}</h3>
          ${r.partName ? `<div>부품: ${esc(r.partName)}</div>` : ''}<div>${esc(r.shop || '정비소 미입력')} · ${r.total == null ? '금액 미입력' : won(r.total)}</div><div>보증 만료: ${esc(r.warranty || '미입력')}</div><div>명세서: ${esc([r.invoice, r.statement, r.photos ? '기록 사진 ' + r.photos + '장' : ''].filter(Boolean).join(' · ') || '미등록')}</div></section>`).join('') || '<section>이 조건에 맞는 정비 기록이 없습니다.</section>'}
        <footer>차계부에 등록한 기록입니다. 공식 정비 증명서가 아닙니다. · ${page + 1}/${pages}</footer></article>`;
      openSheet('정비 이력 한 장', `<form id="historyFilter" class="paper-filter">${field('보여 줄 정비 항목', text('historyTopic', topic, 'maxlength="80" placeholder="예: 브레이크 (비우면 전체)"'))}<button class="mini">조회</button></form>${sheet}
        ${originals.length ? `<details><summary>관련 원본 보기 (인쇄에서 제외)</summary><p class="tiny muted">원본에는 식별 정보가 있을 수 있습니다.</p><div class="book-tools">${originals.join('')}</div></details>` : ''}
        ${pages > 1 ? `<div class="book-tools"><button class="mini" id="histPrev" ${page ? '' : 'disabled'}>이전 한 장</button><button class="mini" id="histNext" ${page + 1 < pages ? '' : 'disabled'}>다음 한 장</button></div>` : ''}`,
        '<button class="btn primary" id="histPrint">이 한 장 인쇄 / PDF 저장</button>', () => {
          $('#historyFilter').onsubmit = ev => { ev.preventDefault(); history(vid, $('#historyTopic').value); };
          if ($('#histPrev')) { $('#histPrev').onclick = () => history(vid, topic, page - 1); $('#histNext').onclick = () => history(vid, topic, page + 1); }
          const print = $('#historyPrint'); print.replaceChildren($('#servicePaper').cloneNode(true)); print.firstChild.removeAttribute('id');
          document.body.classList.add('print-history');
          $('#histPrint').onclick = () => global.print();
        });
    }
    function clearPrint() { document.body.classList.remove('print-history'); $('#historyPrint').replaceChildren(); }
    function follow(vid) {
      const v = car(vid); if (!v) return;
      const rows = DB.reminders(vid).filter(B.isFollowUp);
      openSheet(v.name + ' 리콜·무상수리', `<div class="form-note">통지와 공식 리콜 판정은 다릅니다. 번호판·차대번호를 자동 전송하지 않습니다.<br><a href="${B.officialURL}" target="_blank" rel="noopener noreferrer">자동차리콜센터 공식 조회 ↗</a></div>
        ${rows.map(r => `<div class="book-line"><span class="pill ${r.followUp.stage === 'done' ? 'g' : 'a'}">${B.stages[r.followUp.stage]}</span> <small>${B.types[r.followUp.type]}</small><h4>${esc(r.title)}</h4><p>${esc(r.note || '')}</p>
          <p>마지막 공식 조회: ${esc(r.followUp.checkedOn || '미확인')}<br>직접 입력한 결과: ${esc(r.followUp.result || '미기록')}</p>${r.followUp.bookedOn ? `<p>예약일: ${esc(r.followUp.bookedOn)}</p>` : ''}${r.completedAt ? `<p>조치 완료 기록: ${esc(r.completedAt)}</p>` : ''}${r.previousTaskCompletedAt ? `<p>이전 확인 일정 완료: ${esc(r.previousTaskCompletedAt)} (수리 여부 미확인)</p>` : ''}
          ${mini('follow-edit', '조회·진행 기록', vid, r.id)}</div>`).join('') || '<p class="muted">등록한 항목이 없습니다. 리콜 대상이 없다는 뜻은 아닙니다.</p>'}`, button('follow-edit', '＋ 후속 항목 등록', vid));
    }
    function followEdit(vid, id) {
      const r = id && DB.reminders(vid).find(r => r.id === id && B.isFollowUp(r)); if (!car(vid) || (id && !r)) return;
      const f = r ? r.followUp : { type: 'unknown', stage: 'check' };
      openSheet('리콜·무상수리 후속 기록', `<form id="followForm">${field('차량 · 항목 이름', text('fuTitle', r && r.title, `required maxlength="100" placeholder="${esc(car(vid).name)} 정비 통지"`))}
        <div class="form-grid">${field('항목 구분', `<select id="fuType">${options(B.types, f.type)}</select>`)}${field('내 진행 상태', `<select id="fuStage">${options(B.stages, f.stage)}</select>`)}</div>
        <div class="form-grid">${field('다음 확인 기한', text('fuDue', r && r.due, 'type="date"'))}${field('정비 예약일', text('fuBooked', f.bookedOn, 'type="date"'))}</div>
        <h4>공식 조회 기록 (직접 확인)</h4><p class="tiny muted">예약·조치 완료로 바꿔도 공식 조회 결과나 확인일은 자동으로 바뀌지 않습니다. <a href="${B.officialURL}" target="_blank" rel="noopener noreferrer">자동차리콜센터 열기 ↗</a></p>
        ${field('마지막 공식 조회일', text('fuChecked', f.checkedOn, `type="date" max="${C.todayISO()}"`))}${field('화면에서 확인한 결과', `<textarea id="fuResult" maxlength="1000" placeholder="직접 확인한 내용만 입력하세요.">${esc(f.result)}</textarea>`)}<div class="hint" id="fuMsg" role="status"></div></form>`,
        mini('follow', '목록', vid) + '<button class="btn primary" id="fuSave" form="followForm">기록 저장</button>', () => {
          const form = $('#followForm'); form.onsubmit = async ev => {
            ev.preventDefault(); const save = $('#fuSave'), msg = $('#fuMsg'); if (save.disabled) return; save.disabled = true;
            try { await DB.saveFollowUp(vid, id, { title: $('#fuTitle').value, type: $('#fuType').value, stage: $('#fuStage').value, due: $('#fuDue').value, bookedOn: $('#fuBooked').value,
              checkedOn: $('#fuChecked').value, result: $('#fuResult').value.trim() }); renderAll(); if (form.isConnected && !$('#sheet').hidden) follow(vid); showToast('후속 기록을 저장했습니다.', 'ok'); }
            catch (err) { msg.textContent = err.message; save.disabled = false; }
          };
        });
    }
    function calendar(vid, id) {
      const v = car(vid), r = v && DB.linkableReminders(vid).find(r => r.id === id);
      if (!v || !r || !B.validDate(B.nextDue(r))) return showToast('확인된 기한을 찾지 못했습니다.', 'err');
      const href = URL.createObjectURL(new Blob([global.NOTICE.calendar(v, r)], { type: 'text/calendar;charset=utf-8' }));
      const a = document.createElement('a'); a.href = href; a.download = '차량일정-' + B.nextDue(r) + '.ics'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(href), 60000);
      showToast('캘린더에서 .ics를 열고 D−7·D−1 알림을 확인하세요.');
    }
    function handle(t) {
      const { act, vid, id, month: m, topic } = t.dataset;
      if (act === 'book-month') month(m || monthNow(), vid || '');
      if (act === 'book-expense') expense(vid, id);
      if (act === 'book-history') history(vid, topic);
      if (act === 'book-follow') follow(vid);
      if (act === 'book-follow-edit') followEdit(vid, id);
      if (act === 'book-calendar') calendar(vid, id);
    }
    return { home, handle, expense, linkHTML, clearPrint };
  };
})(window);
