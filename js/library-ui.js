/* 차량 정보 저장소 시트. 비동기 파일 읽기/저장은 시트를 열 때의 차량에 고정한다. */
(function (global) {
  'use strict';
  const { $, esc } = global.CORE, DB = global.DB, L = global.LIBRARY;
  const B = global.BOOK, N = global.NOTICE;
  global.createLibraryUI = function ({ openSheet, showToast, renderAll, confirmDelete }) {
    const lookup = vid => DB.vehicles().find(v => v.id === vid);
    const key = (vid, id) => `data-vid="${esc(vid)}" data-id="${esc(id || '')}"`;
    const docFor = (vid, id) => DB.documents(vid).find(d => d.id === id);
    const label = v => esc(v.name) + ' · ' + esc(v.plate);
    const back = vid => `<button class="btn ghost" data-act="lib-open" ${key(vid)}>자료 목록</button>`;

    function entry(v) {
      if (!v) return '';
      return `<button class="library-entry" data-act="lib-open" ${key(v.id)}>
        <span class="library-icon" aria-hidden="true">📁</span><span class="library-caption"><strong>${esc(v.name)} 정보 저장소</strong>
        <small>자료 ${DB.documents(v.id).length}건 · AI 답변에 참조</small></span><span aria-hidden="true">›</span></button>`;
    }
    function open(vid) {
      const v = lookup(vid);
      if (!v) return showToast('차량을 찾지 못했습니다.', 'err');
      const docs = DB.documents(vid);
      openSheet(v.name + ' 정보 저장소', `<div class="mcard-top"><span class="mcat">${label(v)}</span><span class="pill">자료 ${docs.length}건</span></div>
        <p class="muted">이 차량의 고지서, 정비 명세서, 메모를 보관하세요. AI가 질문과 관련된 본문을 찾아 출처와 함께 답합니다.</p>
        ${docs.length ? docs.map(d => `<button class="doc-row" data-act="lib-view" ${key(vid, d.id)}><strong>${esc(d.title)}</strong>
          <small>${esc(d.file ? d.file.name : '직접 입력한 메모')} · ${esc(d.updatedAt || '')}</small></button>`).join('')
          : '<div class="file-drop"><b>아직 등록한 자료가 없습니다</b><br>파일을 올리거나 내용을 직접 입력해 보세요.</div>'}`,
        `<button class="btn primary" data-act="lib-edit" ${key(vid)}>＋ 자료 추가</button>`);
    }
    function view(vid, id) {
      const d = docFor(vid, id), v = lookup(vid);
      if (!d || !v) return showToast('이 차량에서 자료를 찾지 못했습니다.', 'err');
      const reminder = DB.reminders(vid).find(r => r.id === d.reminderId);
      openSheet(d.title, `<div class="mcard-top"><span class="mcat">${label(v)}</span><span class="tiny muted">${esc(d.updatedAt)}</span></div>
        <div class="doc-text">${esc(d.text)}</div>${d.file ? `<button class="mini" id="docDownload">원본 내려받기 · ${esc(d.file.name)}</button>` : ''}
        <div class="form-note">${reminder ? '연결 일정: <b>' + esc(reminder.title) + '</b><br>' + esc(global.TASKS.status(reminder)) : '기한이 있는 자료는 홈의 챙길 일정에 연결할 수 있습니다.'}
          <button class="mini" id="docLink">${reminder ? '연결 변경' : '일정 초안 검토·연결'}</button>
          ${reminder && B.validDate(reminder.due) ? `<button class="mini" data-act="book-calendar" ${key(vid, reminder.id)}>폰 캘린더 (.ics)</button><p class="tiny muted">파일을 휴대폰 캘린더에서 가져오세요. D−7·D−1 알림 지원과 알림 권한은 캘린더마다 다릅니다.</p>` : ''}</div>
        <div class="btn-row"><button class="mini" data-act="lib-edit" ${key(vid, id)}>수정</button><button class="mini" id="docDelete">삭제</button></div>`, back(vid), () => {
        $('#docLink').onclick = () => link(v, d);
        if (d.file) $('#docDownload').onclick = () => {
          const a = document.createElement('a'); a.href = d.file.dataUrl; a.download = d.file.name; a.click();
        };
        $('#docDelete').onclick = () => confirmDelete('「' + d.title + '」 자료와 첨부 파일을 삭제할까요?', async () => {
          try { await DB.removeDocument(vid, id); renderAll(); open(vid); showToast('자료를 삭제했습니다.'); }
          catch (e) { showToast(e.message, 'err'); }
        });
      });
    }
    function link(v, doc) {
      const rows = DB.linkableReminders(v.id), d = N.draft(doc.title, doc.text, v.id), suggested = N.suggest(d, rows);
      const selected = doc.reminderId || (suggested && suggested.id) || (!rows.length || d.isNotice ? 'new' : '');
      const hint = `차량: ${label(v)} · 금액: ${d.amount ? global.CORE.won(d.amount) : '미확인'} · 기한: ${esc(d.due || '미확인')}`;
      openSheet('일정 초안 검토', `<div class="form-note"><b>${esc(doc.title)}</b><br>${hint}<br>문서에서 읽은 후보입니다. 확인 전에는 일정·지출을 만들지 않습니다.</div>
        ${suggested ? `<div class="book-line"><b>기존 일정 연결 추천</b><p>${esc(suggested.title)} · ${esc(suggested.due)}</p></div>` : ''}
        <form id="docLinkForm"><label class="field"><span>대상 일정</span><select id="docTask" required><option value="" disabled ${!selected ? 'selected' : ''}>연결할 일정을 선택하세요</option>${rows.map(r => `<option value="${esc(r.id)}" ${r.id === selected ? 'selected' : ''}>${esc(r.title)} · ${esc(r.due)}${r.completedAt ? ' (완료)' : ''}</option>`).join('')}<option value="new" ${selected === 'new' ? 'selected' : ''}>＋ 새 일정 만들기</option></select></label>
        <label id="docUpdateRow" class="book-check"><input type="checkbox" id="docUpdate"> 기존 일정의 이름·기한·금액도 아래 값으로 수정</label>
        <div id="docNewTask"><label class="field"><span>일정 이름</span><input id="docTaskTitle" maxlength="100" value="${esc(d.title)}"></label>
        <div class="form-grid"><label class="field"><span>기한</span><input type="date" id="docDue" value="${esc(d.due)}"></label>
        <label class="field"><span>고지 금액 (선택 · 원)</span><input type="number" min="1" step="1" id="docAmount" value="${esc(d.amount)}"></label></div>
        <label class="field" id="docKindRow"><span>종류</span><select id="docKind"><option value="task">일반 일정</option><option value="tax" ${d.kind === 'tax' ? 'selected' : ''}>납부 일정</option></select></label>
        <label class="field"><span>납부 시 비용 분류</span><select id="docCategory">${['insurance','tax','other'].map(k => `<option value="${k}" ${d.category === k ? 'selected' : ''}>${B.categories[k]}</option>`).join('')}</select></label></div>
        <div class="hint" id="linkMessage" role="status"></div></form>`, back(v.id) + '<button class="btn primary" type="submit" form="docLinkForm" id="linkSave">확인하고 연결</button>', () => {
        const sel = $('#docTask'), update = $('#docUpdate'), form = $('#docLinkForm'), save = $('#linkSave'), msg = $('#linkMessage');
        function sync(reset) {
          const current = rows.find(r => r.id === sel.value);
          if (reset) update.checked = false;
          $('#docUpdateRow').hidden = !current || !!current.completedAt || B.isFollowUp(current) || B.isAppointment(current) || current.source === 'policy';
          const edit = sel.value === 'new' || update.checked;
          $('#docNewTask').hidden = !edit; $('#docNewTask').querySelectorAll('input,select').forEach(el => { el.disabled = !edit; });
          $('#docKindRow').hidden = sel.value !== 'new'; $('#docDue').required = $('#docTaskTitle').required = edit;
          if (edit) { $('#docTaskTitle').value = current ? current.title.replace(/[\d,]+\s*원\s*/g, '').trim() : d.title;
            $('#docDue').value = d.due || (current && current.due) || ''; $('#docAmount').value = d.amount || (current && B.amountOf(current)) || ''; }
          msg.textContent = current && !edit ? '기존 일정에 자료만 연결합니다. 기한과 지출은 바뀌지 않습니다.' : '기한과 금액을 원문과 대조해 주세요.';
        }
        sync(true); sel.onchange = () => sync(true); update.onchange = () => sync(false);
        form.onsubmit = async e => {
          e.preventDefault(); if (save.disabled) return; save.disabled = true;
          try {
            await DB.linkDocument(v.id, doc.id, sel.value === 'new' ? null : sel.value, { title: $('#docTaskTitle').value, due: $('#docDue').value, kind: $('#docKind').value,
              amount: $('#docAmount').value ? Number($('#docAmount').value) : null, category: $('#docCategory').value, updateExisting: update.checked });
            renderAll(); if (form.isConnected && !$('#sheet').hidden) view(v.id, doc.id); showToast('차량 일정에 자료를 연결했습니다.', 'ok');
          } catch (err) { msg.textContent = err.message; save.disabled = false; }
        };
      });
    }

    function edit(vid, id) {
      const v = lookup(vid), d = id && docFor(vid, id);
      if (!v || (id && !d)) return showToast('차량이나 자료를 찾지 못했습니다.', 'err');
      let file = (d && d.file) || null;
      openSheet(d ? '차량 자료 수정' : '차량 자료 추가', `<div class="mcard-top"><span class="mcat">${label(v)}</span></div>
        <form id="docEditor"><label class="field"><span>파일 (선택 · 최대 2MB)</span><input type="file" id="docFile" accept="${L.accept}"></label>
        <p class="tiny muted">TXT·MD·CSV(UTF-8)는 자동으로 본문을 읽습니다. PDF·사진은 참고할 내용을 적거나 Gemini로 읽어 주세요.</p>
        <div class="form-note" id="docFileInfo" hidden></div><button class="mini" type="button" id="docRead" hidden>Google로 파일 보내 본문 읽기</button>
        <label class="field"><span>자료 제목</span><input id="docTitle" type="text" maxlength="${L.MAX_TITLE}" value="${esc(d && d.title)}" placeholder="예: 11월 환경개선부담금 고지서" required></label>
        <label class="field"><span>AI가 참조할 본문 · 최대 5만 자</span><textarea id="docText" maxlength="${L.MAX_TEXT}" placeholder="기한, 금액, 정비소 등 나중에 찾을 내용을 적어 주세요." required>${esc(d && d.text)}</textarea></label>
        ${!d ? `<label class="field"><span>자료와 일정을 보관할 차량</span><select id="docVehicle" required><option value="" disabled>대상 차량 확인 필요</option>${DB.vehicles().map(it => `<option value="${esc(it.id)}" ${it.id === vid ? 'selected' : ''}>${label(it)}</option>`).join('')}</select></label>` : ''}
        <div id="docPreview" class="form-note" hidden></div><div id="docMessage" class="hint" role="status"></div></form>`,
        back(vid) + '<button class="btn primary" type="submit" form="docEditor" id="docSave">자료 저장</button>', () => {
        const form = $('#docEditor'), title = $('#docTitle'), body = $('#docText'), input = $('#docFile'),
          save = $('#docSave'), read = $('#docRead'), info = $('#docFileInfo'), msg = $('#docMessage');
        const mounted = () => form.isConnected && !$('#sheet').hidden;
        const choose = $('#docVehicle'), preview = $('#docPreview'); let manualVehicle = false;
        function refreshDraft() {
          const info = N.draft(title.value, body.value, vid);
          if (choose && !manualVehicle) choose.value = info.vehicleId === vid ? vid : '';
          preview.hidden = !info.isNotice;
          preview.textContent = '일정 초안 · 문서 차량 ' + (info.detected ? lookup(info.vehicleId).name : info.conflict ? '식별 불가' : '미확인') + ' · 금액 ' + (info.amount ? global.CORE.won(info.amount) : '미확인') + ' · 기한 ' + (info.due || '미확인') + '. 보관 차량을 확인하세요. 자료 저장 후 기존 일정 연결 또는 새 일정을 선택합니다.';
        }
        if (choose) choose.onchange = () => { manualVehicle = true; };
        title.oninput = body.oninput = refreshDraft; refreshDraft();
        function busy(on) { save.disabled = input.disabled = read.disabled = body.disabled = title.disabled = on; }
        function fileInfo() {
          info.hidden = !file;
          info.textContent = file ? '첨부: ' + file.name : '';
          read.hidden = !file || L.mimeFor(file.name).startsWith('text/') || !global.AI.geminiKey();
        }
        fileInfo();
        input.onchange = async () => {
          const f = input.files[0]; if (!f) return;
          busy(true); msg.textContent = '파일을 읽는 중…';
          try {
            const draft = await L.readUpload(f);
            if (!mounted()) return;
            if (draft.text || file) body.value = draft.text; // 메모를 먼저 적고 사진을 첨부한 경우 메모 보존
            file = draft.file;
            if (!title.value.trim()) title.value = f.name.slice(0, L.MAX_TITLE);
            fileInfo(); refreshDraft(); msg.textContent = draft.text.length > L.MAX_TEXT ? '본문이 깁니다. 참조할 부분을 5만 자 이내로 줄여 주세요.' : '본문을 확인한 뒤 저장해 주세요.';
          } catch (e) { input.value = ''; msg.textContent = e.message; }
          finally { busy(false); }
        };
        read.onclick = async () => {
          busy(true); msg.textContent = '첨부 파일에서 본문을 읽는 중…';
          try { const text = await global.AI.readDocument(file); if (mounted()) { body.value = text; refreshDraft(); msg.textContent = '읽은 내용을 확인·수정한 뒤 저장해 주세요.'; } }
          catch (e) { msg.textContent = '본문 읽기 실패: ' + e.message + ' 내용을 직접 입력할 수 있습니다.'; }
          finally { busy(false); }
        };
        form.onsubmit = async e => {
          e.preventDefault(); if (save.disabled) return;
          busy(true);
          try {
            const dest = choose ? choose.value : vid, info = N.draft(title.value, body.value, dest);
            const saved = await DB.saveDocument(dest, { title: title.value, text: body.value, file }, id);
            renderAll(); if (mounted()) {
              if (info.isNotice && (info.due || info.amount) && !saved.reminderId) link(lookup(dest), saved); else open(dest);
            }
            showToast(lookup(dest).name + ' 정보 저장소에 저장했습니다.', 'ok');
          } catch (err) { msg.textContent = err.message; }
          finally { busy(false); }
        };
      });
    }
    function handle(t) {
      const { act, vid, id } = t.dataset;
      if (act === 'lib-open') open(vid);
      if (act === 'lib-view') view(vid, id);
      if (act === 'lib-edit') edit(vid, id);
    }
    return { entry, open, handle };
  };
})(window);
