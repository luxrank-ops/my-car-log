/* app.js — 화면 렌더링·이벤트 */
(function () {
  'use strict';
  const C = window.CORE, DB = window.DB, AI = window.AI, MAN = window.MANUALS, SEED = window.SEED, EXPORT = window.EXPORT;
  const $ = C.$, $$ = C.$$;
  const esc = C.esc, num = C.num, won = C.won, r1 = C.round1, fmtDate = C.fmtDate, fmtShort = C.fmtDateShort;

  const S = { tab: 'home', vid: null, calendarFleet: false, catVeh: 'all', cat: '전체', query: '', chat: [], sw: 'none', installPrompt: null, editing: null, quickPhotos: [], editPhotos: [], zoomPhotos: [], ocrQueue: null, ocrTotal: 0, ocrSeq: 0, ocrPhotoIdx: null, agentChat: [], agentPending: {} };
  const B = window.BOOK;
  const MAX_PHOTOS = 4;
  let deferredPrompt = null, chatVehicle = null;
  const libraryUI = window.createLibraryUI({ openSheet, renderAll, showToast, confirmDelete });

  const bookUI = window.createBookUI({ openSheet, renderAll, showToast, confirmDelete, active: () => S.vid });

  const serviceUI = window.createServiceUI({ openSheet, closeSheet, openMaintForm, openVehicleForm, renderAll, confirmDelete, showToast,
    selectMaint: vid => { S.tab = 'maint'; selectVehicle(vid); } });

  const calendarUI = window.createCalendarUI({ scope: () => S.calendarFleet ? null : S.vid, openSheet, closeSheet, renderAll, confirmDelete, showToast, taskActions,
    openRecord(vid, kind, id) {
      if (kind !== 'fuel' && kind !== 'maint') return;
      const rec = (kind === 'fuel' ? DB.fuelLogs(vid) : DB.maintLogs(vid)).find(r => r.id === id);
      if (!rec) return;
      S.tab = kind; selectVehicle(vid);
      if (kind === 'fuel') openFuelForm(rec); else openMaintForm(rec);
    } });

  function resetChats() {
    chatVehicle = S.vid;
    S.chat = [{ role: 'a', text: '차량의 기록·저장 자료·설명서를 함께 보고 있습니다. 자료 제목이나 궁금한 내용을 물어보세요. 완료한 일정을 말하면 앱 기록에 반영합니다.' }];
    S.agentChat = [];
    S.agentPending = {};
  }
  function agentContext(thread) {
    const last = thread[thread.length - 1];
    return { vehicles: DB.vehicles(), vehicleId: S.vid, today: C.todayISO(), focus: last && last.focus };
  }

  /* ================= 부트 ================= */
  async function boot() {
    try {
      await DB.init();
    } catch (e) {
      document.querySelector('#boot .boot-text').textContent = '저장소를 열지 못했습니다: ' + e.message;
      return;
    }
    const vs = DB.vehicles();
    S.vid = DB.settings().activeVehicle && DB.vehicle(DB.settings().activeVehicle) ? DB.settings().activeVehicle : (vs[0] && vs[0].id);
    if (location.hash === '#calendar') S.tab = 'calendar';
    bindEvents();
    if (window.SYNC) window.SYNC.schedule(1500); // 앱 열 때 자동 동기화(설정한 경우만)
    renderAll();
    $('#boot').hidden = true;
    $('#app').hidden = false;
    registerSW();
    if (new URLSearchParams(location.search).get('service') === 'due') serviceUI.center();
  }

  function registerSW() {
    if (!('serviceWorker' in navigator)) { S.sw = 'unsupported'; return; }
    navigator.serviceWorker.register('sw.js', { scope: './' }).then(reg => {
      S.sw = reg.active ? 'active' : 'registered';
      navigator.serviceWorker.addEventListener('controllerchange', () => { S.sw = 'active'; });
    }).catch(err => {
      S.sw = 'error:' + err.message;
      console.warn('SW 등록 실패', err);
    });
  }

  /* ================= 이벤트 ================= */
  function bindEvents() {
    // 슬립·백그라운드 타이머 제한과 자정 경과 모두 처리한다. 열린 입력 폼은 재생성하지 않는다.
    let lastDay = C.todayISO(), timer;
    function resume() {
      clearTimeout(timer);
      const day = C.todayISO();
      if (day !== lastDay) { lastDay = day; renderAll(); } else serviceUI.refresh();
      const midnight = new Date(); midnight.setHours(24, 0, 0, 100);
      timer = setTimeout(resume, Math.max(100, midnight.getTime() - Date.now()));
    }
    resume(); window.addEventListener('pageshow', resume); window.addEventListener('focus', resume);
    // 탭을 닫거나 백그라운드로 갈 때는 60ms 디바운스 저장을 기다리지 않고 즉시 저장한다.
    function flushNow() { const p = DB.flush(); if (p && p.catch) p.catch(() => {}); }
    window.addEventListener('pagehide', flushNow);
    window.addEventListener('beforeunload', flushNow);
    document.addEventListener('visibilitychange', () => { if (document.hidden) flushNow(); else resume(); });
    navigator.serviceWorker?.addEventListener('message', e => { if (e.data?.kind === 'service-due') serviceUI.center(); });
    document.addEventListener('click', onClick);
    document.addEventListener('input', onInput);
    $('#chatForm').addEventListener('submit', e => {
      e.preventDefault();
      const q = $('#chatInput').value.trim();
      if (!q) return;
      $('#chatInput').value = '';
      ask(q);
    });
    $('#btnQuickTop').addEventListener('click', () => openQuickInput());
    window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; S.installPrompt = true; });
    window.addEventListener('car-log-storage-error', () => showToast('기기 저장 실패 · 저장 공간과 권한을 확인해 주세요.', 'err'));
    window.addEventListener('online', () => showToast('온라인 · 오프라인 기록도 그대로입니다', 'ok'));
    const pv = $('#photoViewClose');
    if (pv) pv.addEventListener('click', closePhotoViewer);
    const pvs = $('#photoViewScroll');
    if (pvs) pvs.addEventListener('scroll', updatePhotoCounter, { passive: true });
    $('#agentFab').addEventListener('click', openAgent);
    $('#agentClose').addEventListener('click', closeAgent);
    $('#agentBackdrop').addEventListener('click', closeAgent);
    $('#agentForm').addEventListener('submit', e => {
      e.preventDefault();
      const q = $('#agentInput').value.trim();
      if (!q) return;
      $('#agentInput').value = '';
      sendAgent(q);
    });
  }

  function onClick(e) {
    const t = e.target.closest('[data-act]');
    const tabBtn = e.target.closest('[data-tab]');
    if (tabBtn) {
      S.tab = tabBtn.dataset.tab;
      renderAll();
      window.scrollTo({ top: 0 });
      return;
    }
    if (e.target.closest('[data-close]')) { closeSheet(); return; }
    if (!t) return;
    const act = t.dataset.act, id = t.dataset.id;
    if (act === 'cal-fleet') { S.calendarFleet = true; renderAll(); return; }
    if (act === 'cal-open') { S.tab = 'calendar'; S.calendarFleet = false; calendarUI.reset(t.dataset.date); renderAll(); window.scrollTo({ top: 0 }); return; }
    if (act.startsWith('cal-')) { calendarUI.handle(t); return; }
    if (act.startsWith('book-')) { bookUI.handle(t); return; }
    if (act.startsWith('svc-')) { serviceUI.handle(t); return; }
    if (act.startsWith('lib-')) { libraryUI.handle(t); return; }
    switch (act) {
      case 'vehicle': selectVehicle(id); break;
      case 'quick': openQuickInput(); break;
      case 'add-fuel': openFuelForm(); break;
      case 'edit-fuel': openFuelForm(DB.getState().fuelLogs.find(f => f.id === id)); break;
      case 'del-fuel': confirmDelete('주유 기록을 삭제할까요?', () => { DB.removeFuel(id); renderAll(); showToast('삭제했습니다'); }); break;
      case 'add-maint': openMaintForm(); break;
      case 'edit-maint': openMaintForm(DB.getState().maintLogs.find(m => m.id === id)); break;
      case 'del-maint': confirmDelete('정비 기록을 삭제할까요?', () => { DB.removeMaint(id); renderAll(); showToast('삭제했습니다'); }); break;
      case 'ask': ask(t.dataset.q); break;
      case 'ref': openManualDetail(id); break;
      case 'gemini': geminiDeep(t.dataset.q, t.dataset.vid, t.dataset.chat === 'agent'); break;
      case 'task-toggle': toggleTask(t); break;
      case 'fill-odo': fillOdometerSuggestion(Number(t.dataset.v)); break;
      case 'confirm-odo': {
        const field = t.closest('.field').querySelector('input');
        if (field.value === '' || window.SERVICE.kmValue(Number(field.value)) == null) { showToast('실제 계기판 km를 입력하세요.'); break; }
        field.dataset.estimated = '0'; t.hidden = true; showToast('실측 거리로 확인했습니다. 등록해야 저장됩니다.'); break;
      }
      case 'qi-sample': fillQuickSample(); break;
      case 'qi-photo': $('#fileReceipt').click(); break;
      case 'qi-photo-del': removeQuickPhoto(Number(t.dataset.idx)); break;
      case 'qi-photo-view': openPhotoViewer(S.quickPhotos, Number(t.dataset.idx)); break;
      case 'qi-analyze': analyzeQuick(); break;
      case 'qi-save': saveQuickDraft(); break;
      case 'ep-add': { const fi = $('#fileEditPhotos'); if (fi) fi.click(); break; }
      case 'ep-del': removeEditPhoto(Number(t.dataset.idx)); break;
      case 'ep-view': openPhotoViewer(S.editPhotos, Number(t.dataset.idx)); break;
      case 'view-photo': viewRecordPhotos(t.dataset.kind, id, Number(t.dataset.idx || 0)); break;
      case 'sync-save': syncAction('save'); break;
      case 'sync-now': syncAction('now'); break;
      case 'sync-ics': syncAction('ics'); break;
      case 'sync-test': syncAction('test'); break;
      case 'clear-patterns': window.AGENT.clearPatterns(); renderSettings(); showToast('학습한 패턴을 지웠습니다'); break;
      case 'agask': sendAgent(t.dataset.q); break;
      case 'agent-ok': confirmAgentAction(id); break;
      case 'agent-no': cancelAgentAction(id); break;
      case 'filter-veh': S.catVeh = id; renderManual(); break;
      case 'filter-cat': S.cat = id; renderManual(); break;
      case 'manual-clear': $('#manualSearch').value = ''; S.query = ''; S.cat = '전체'; S.catVeh = 'all'; renderManual(); break;
      case 'export-xlsx': doExportXlsx(); break;
      case 'export-json': doExportJson(); break;
      case 'import-json': $('#fileImport').click(); break;
      case 'save-key': saveKey(); break;
      case 'clear-key': clearKey(); break;
      case 'add-vehicle': openVehicleForm(); break;
      case 'edit-vehicle': openVehicleForm(DB.vehicle(id)); break;
      case 'del-vehicle': confirmDelete('이 차량과 기록을 모두 삭제할까요?', () => { DB.removeVehicle(id); S.vid = DB.vehicles()[0] && DB.vehicles()[0].id; renderAll(); showToast('삭제했습니다'); }); break;
      case 'reset': confirmDelete('모든 기록을 기본 데이터로 되돌릴까요? (내가 추가한 기록은 사라집니다)', () => { DB.reset().then(() => { S.vid = DB.vehicles()[0].id; resetChats(); renderAll(); closeSheet(); showToast('기본 데이터로 되돌렸습니다', 'ok'); }); }); break;
      case 'install': promptInstall(); break;
      case 'save-fuel': saveFuelForm(); break;
      case 'save-maint': saveMaintForm(); break;
      case 'save-vehicle': saveVehicleForm(); break;
      default: break;
    }
  }

  function onInput(e) {
    if (/^vf_(year|engine|trans|full)$/.test(e.target.id) && $('#vf_profile')) $('#vf_profile').value = '';
    if (['mf_odo', 'ff_odo'].includes(e.target.id)) {
      e.target.dataset.estimated = '0'; const confirm = e.target.closest('.field').querySelector('[data-act="confirm-odo"]');
      if (confirm) confirm.hidden = true;
    }
    if (e.target.id === 'manualSearch') {
      S.query = e.target.value;
      renderManualList();
    }
    if (['geminiKey', 'geminiModel', 'syncUrl', 'syncKey'].includes(e.target.id)) return;
    // 폼 자동 계산
    if (/^ff_(unit|liters|amount)$/.test(e.target.id)) autoCalcFuel();
    if (/^mf_(parts|labor|total)$/.test(e.target.id)) autoCalcMaint();
  }

  function selectVehicle(id) {
    S.calendarFleet = false;
    S.vid = id;
    DB.setSetting('activeVehicle', id);
    renderAll();
  }

  /* ================= 렌더 ================= */
  function renderAll() {
    const empty = DB.vehicles().length === 0;
    if (empty) S.tab = 'settings';
    $('#btnQuickTop').disabled = empty; $('#agentFab').disabled = empty;
    if (S.vid !== chatVehicle) resetChats();
    renderVehTabs();
    serviceUI.refresh();
    $$('#tabbar [data-tab]').forEach(b => {
      const current = b.dataset.tab === S.tab;
      b.classList.toggle('active', current); b.setAttribute('aria-current', current ? 'page' : 'false');
      document.getElementById('view-' + b.dataset.tab).hidden = !current;
    });
    if (S.tab === 'home') renderHome();
    if (S.tab === 'fuel') renderFuel();
    if (S.tab === 'maint') renderMaint();
    if (S.tab === 'calendar') calendarUI.render();
    if (S.tab === 'manual') renderManual();
    if (S.tab === 'settings') renderSettings();
  }

  function renderVehTabs() {
    const vs = DB.vehicles();
    const d = new Date();
    $('#todayLabel').textContent = d.getFullYear() + '년 ' + (d.getMonth() + 1) + '월 ' + d.getDate() + '일 ' + C.weekdayKo(C.todayISO()) + '요일 · ' + (vs.length) + '대 관리 중';
    const fleet = S.tab === 'calendar' && S.calendarFleet;
    $('#vehTabs').innerHTML = (S.tab === 'calendar' ? `<button class="veh-chip ${fleet ? 'on' : ''}" data-act="cal-fleet" aria-pressed="${fleet}">전체 차량</button>` : '') + vs.map(v => `
      <button class="veh-chip ${!fleet && v.id === S.vid ? 'on' : ''}" aria-pressed="${!fleet && v.id === S.vid}" data-act="vehicle" data-id="${esc(v.id)}" style="--c:${esc(v.color || '#7aa2ff')}">
        <span class="dot"></span>${esc(v.name)} ${esc(v.plate)}
      </button>`).join('');
  }

  function vehEmoji(v) { return (v && v.emoji) || '🚗'; }

  function taskActions(v, r) {
    const key = `data-vid="${esc(v.id)}" data-id="${esc(r.id)}"`;
    if (B.isFollowUp(r)) return `<button class="mini" data-act="book-follow-edit" ${key}>후속 기록</button>`;
    const e = DB.paymentFor(v.id, r.id);
    return (e ? bookUI.linkHTML({ type: 'expense', vid: v.id, id: e.id }) : '') + `<button class="mini" data-act="task-toggle" ${key} data-done="${r.completedAt ? 0 : 1}">${r.completedAt ? '되돌리기' : B.payable(r) ? '납부 완료' : '완료'}</button>`;
  }

  /* ---------- 홈 ---------- */
  function renderHome() {
    const v = DB.vehicle(S.vid);
    if (!v) { $('#briefingCard').innerHTML = '<div class="card empty">차량을 먼저 추가해 주세요.</div>'; return; }
    $('#homeLibrary').innerHTML = libraryUI.entry(v);
    $('#homeBook').innerHTML = bookUI.home(v);
    const items = AI.briefing(v.id);
    const stats = AI.fuelStats(v.id);

    $('#briefingCard').innerHTML = `
      <div class="brief">
        <div class="brief-head">
          <span style="font-size:16px">🤖</span>
          <div class="brief-title">오늘의 AI 차량 브리핑 · ${esc(v.name)}</div>
          <div class="brief-upd">${esc(C.nowStamp().slice(11))} 갱신</div>
        </div>
        ${items.length ? items.map(it => `
          <div class="brief-item ${it.level === 'hi' ? 'hi' : it.level === 'mid' ? 'mid' : ''}">
            <div class="brief-ic">${esc(it.icon)}</div>
            <div style="flex:1;min-width:0">
              <div class="t">${esc(it.title)}</div>
              <div class="d">${esc(it.detail)}</div>
            </div>
            <div class="p">${it.level === 'hi' ? '긴급' : it.level === 'mid' ? '주의' : '참고'}</div>
          </div>`).join('') : `<div class="brief-item"><div class="brief-ic">✅</div><div><div class="t">지금 급한 항목이 없습니다</div><div class="d">다음 주유 때 주행거리만 넣어 주세요.</div></div></div>`}
        <div class="brief-foot">
          <button class="btn small" data-act="quick" style="background:rgba(255,255,255,.16);border-color:rgba(255,255,255,.22);color:#fff">🤖 AI 빠른 입력</button>
          <button class="btn small" data-act="add-maint" style="background:rgba(255,255,255,.16);border-color:rgba(255,255,255,.22);color:#fff">🔧 정비 기록</button>
        </div>
      </div>`;

    const ins = C.dday(v.inspectionEnd);
    const insurance = v.insurance && v.insurance.end ? C.dday(v.insurance.end) : null;
    $('#homeStats').innerHTML = `
      <div class="stat">
        <div class="k">누적 주유비</div>
        <div class="v">${stats.totalAmount ? num(Math.round(stats.totalAmount)) : '-'}<small>원</small></div>
        <div class="s">${stats.count}회 · ${r1(stats.totalLiters)}L</div>
      </div>
      <div class="stat">
        <div class="k">평균 실연비</div>
        <div class="v">${stats.avgEco ? r1(stats.avgEco) : '-'}<small>km/L</small></div>
        <div class="s">${stats.lastEco ? '최근 ' + r1(stats.lastEco) + 'km/L' : '가득→가득 자료 부족'}</div>
      </div>
      <div class="stat">
        <div class="k">정기검사</div>
        <div class="v" style="color:${ins != null && ins <= 30 ? '#dd3b3b' : ins != null && ins <= 60 ? '#d98300' : 'inherit'}">${C.ddayLabel(v.inspectionEnd)}</div>
        <div class="s">${fmtDate(v.inspectionEnd)} 만료</div>
      </div>
      <div class="stat">
        <div class="k">보험 만기</div>
        <div class="v" style="color:${insurance != null && insurance <= 30 ? '#dd3b3b' : 'inherit'}">${insurance != null ? C.ddayLabel(v.insurance.end) : '미확인'}</div>
        <div class="s">${v.insurance ? esc(v.insurance.company) : '-'}</div>
      </div>
      <div class="stat">
        <div class="k">주행거리</div>
        <div class="v">${v.odometer != null ? num(v.odometer) : '-'}<small>km</small></div>
        <div class="s">${fmtDate(v.odometerDate)} 기준</div>
      </div>
      <div class="stat">
        <div class="k">다음 주유</div>
        <div class="v">${stats.nextFuel ? C.ddayLabel(stats.nextFuel.date) : '-'}</div>
        <div class="s">${stats.nextFuel ? fmtDate(stats.nextFuel.date) + ' 예상' : '기록 부족'}</div>
      </div>`;

    const dues = AI.dues(v.id).slice(0, 6);
    const docs = DB.documents(v.id);
    const taskRefs = id => id ? docs.filter(d => d.reminderId === id).map(d => `<button class="mini" data-act="lib-view" data-vid="${esc(v.id)}" data-id="${esc(d.id)}">📁 ${esc(d.title)}</button>`).join(' ') : '';
    const calendarBtn = r => r.id && r.date ? `<button class="mini" data-act="book-calendar" data-vid="${esc(v.id)}" data-id="${esc(r.id)}">폰 캘린더 (.ics)</button>` : '';
    const done = DB.reminders(v.id).filter(r => r.completedAt).sort((a, b) => b.completedAt.localeCompare(a.completedAt));
    $('#dueCard').innerHTML = `
      <div class="vhead">
        <div class="badge" style="--cbg:${esc(v.color)}22;--c:${esc(v.color)}">${vehEmoji(v)}</div>
        <div>
          <div class="nm">${esc(v.fullName || v.name)}</div>
          <div class="sub">${esc(v.yearLabel || '')} · ${esc(v.engine || '')} · ${esc(v.transmission || '')}</div>
        </div>
      </div>
      <div class="cal-home-link"><h2>챙길 일정</h2><button class="mini" data-act="cal-open">캘린더 보기 ›</button></div>
      ${dues.length ? dues.map(d => `
        <div class="kv-row" style="padding:7px 0;border-top:1px solid var(--line)">
          <span>${esc(d.icon)} ${esc(d.title)}<div class="tiny" style="color:var(--ink3)">${esc([d.time, d.note].filter(Boolean).join(' · '))}</div>${taskRefs(d.id)}${calendarBtn(d)}</span>
          <span class="task-end"><button class="cal-dday" data-act="cal-open" data-date="${esc(d.date)}" aria-label="${esc(d.date)} 캘린더 보기" style="color:${d.days < 0 ? '#dd3b3b' : d.days <= 30 ? '#d98300' : 'var(--ink)'}">${C.ddayLabel(d.date)}</button>${d.id && !d.virtual ? taskActions(v, DB.reminders(v.id).find(r => r.id === d.id)) : ''}</span>
        </div>`).join('') : '<div class="muted">등록된 일정이 없습니다.</div>'}
      ${done.length ? `<details class="task-history"><summary>완료한 일정 ${done.length}건</summary>${done.map(r => `<div class="kv-row"><span>${esc(r.title)}<small>${esc(window.TASKS.status(r))}</small>${taskRefs(r.id)}</span><span class="task-end">${taskActions(v, r)}</span></div>`).join('')}</details>` : ''}
    `;

    const recent = recentRecords(v.id, 4);
    $('#recentCard').innerHTML = `
      <div class="row-split" style="margin-bottom:8px"><h2 style="font-size:13px">최근 기록</h2>
        <button class="mini" data-act="quick">＋ 빠른 입력</button></div>
      ${recent.length ? recent.map(recCard).join('') : '<div class="muted">아직 기록이 없습니다. 주유할 때 AI 빠른 입력을 써 보세요.</div>'}
    `;
  }

  async function toggleTask(btn, confirmed) {
    btn.disabled = true;
    const done = btn.dataset.done === '1';
    const payment = DB.paymentFor(btn.dataset.vid, btn.dataset.id);
    if (!done && payment && B.completeExpense(payment) && !confirmed) {
      btn.disabled = false;
      return confirmDelete('납부 완료를 되돌리고 연결된 ' + won(payment.amount) + ' 지출을 정산에서 뺄까요? 증빙 자료는 남습니다.', () => toggleTask(btn, true));
    }
    try {
      const { expense } = await DB.setReminderDone(btn.dataset.vid, btn.dataset.id, done);
      if (expense) bookUI.expense(btn.dataset.vid, expense.id);
      renderAll(); showToast(done ? '앱에 완료로 기록했습니다.' : '미완료 일정으로 되돌렸습니다.', 'ok');
    } catch (e) { btn.disabled = false; showToast(e.message, 'err'); }
  }

  function recentRecords(vid, n) {
    const f = DB.fuelLogs(vid).map(x => Object.assign({ _kind: 'fuel' }, x));
    const m = DB.maintLogs(vid).map(x => Object.assign({ _kind: 'maint' }, x));
    return f.concat(m).sort((a, b) => a.date < b.date ? 1 : -1).slice(0, n);
  }

  function recCard(r) {
    if (r._kind === 'fuel') {
      return `<div class="rec" style="box-shadow:none;border:1px solid var(--line);padding:10px 11px">
        <div class="ric">⛽</div>
        <div class="rmain">
          <div class="rt"><div class="rname">${esc(r.station || '주유')}</div><div class="ramt">${won(r.amount)}</div></div>
          <div class="rsub"><span>${fmtDate(r.date)}</span><span>${r.odometer ? num(r.odometer) + 'km' : '주행거리 미입력'}</span><span>${r.liters ? r1(r.liters) + 'L' : ''}</span>${r.photos && r.photos.length ? `<span>📷 ${r.photos.length}</span>` : ''}</div>
        </div>
      </div>`;
    }
    return `<div class="rec" style="box-shadow:none;border:1px solid var(--line);padding:10px 11px">
      <div class="ric">🔧</div>
      <div class="rmain">
        <div class="rt"><div class="rname">${esc(r.item || '정비')}</div><div class="ramt">${r.total ? won(r.total) : ''}</div></div>
        <div class="rsub"><span>${fmtDate(r.date)}</span><span>${esc(r.shop || '')}</span>${r.photos && r.photos.length ? `<span>📷 ${r.photos.length}</span>` : ''}</div>
      </div>
    </div>`;
  }

  /* ---------- 주유 ---------- */
  function quickBoxHTML() {
    const lastQ = S.lastQuickType || '자동';
    return `<div class="card" style="border:1px solid #dbe6ff;background:linear-gradient(180deg,#f7faff,#fff)">
      <div class="row-split" style="margin-bottom:8px">
        <h2 style="font-size:13.5px">🤖 AI 빠른 입력</h2>
        <span class="pill b">오프라인 동작</span>
      </div>
      <p class="tiny muted" style="margin:0 0 8px">카드 결제 문자·메모를 붙여넣거나 영수증 사진을 첨부하면 날짜·주유소·금액·단가·수량·주행거리를 자동으로 뽑아냅니다.</p>
      <button class="btn block primary" data-act="quick">문자·사진으로 빠른 입력</button>
    </div>`;
  }

  function renderFuel() {
    const v = DB.vehicle(S.vid);
    const st = AI.fuelStats(v.id);
    $('#quickBoxFuel').innerHTML = quickBoxHTML();
    $('#fuelSummary').innerHTML = `
      <div class="row-split"><h2 style="font-size:13px">${esc(v.name)} 주유 요약</h2>
        <button class="mini" data-act="add-fuel">＋ 직접 입력</button></div>
      <div class="stat-grid" style="margin:10px 0 0">
        <div class="stat" style="box-shadow:none;border:1px solid var(--line);min-height:66px">
          <div class="k">누적 주유비</div><div class="v" style="font-size:17px">${num(Math.round(st.totalAmount))}<small>원</small></div>
          <div class="s">${st.count}회 · ${r1(st.totalLiters)}L</div></div>
        <div class="stat" style="box-shadow:none;border:1px solid var(--line);min-height:66px">
          <div class="k">평균 실연비</div><div class="v" style="font-size:17px">${st.avgEco ? r1(st.avgEco) : '-'}<small>km/L</small></div>
          <div class="s">${!st.avgEco ? '가득→가득 자료 부족 · ' : ''}평균 단가 ${st.avgUnitPrice ? num(Math.round(st.avgUnitPrice)) + '원' : '-'}</div></div>
      </div>
      <div class="kv" style="margin:10px 0 0">
        <div class="kv-row"><span>이번 달</span><b>${won(st.monthAmount)}${st.monthKm ? ' · ' + num(Math.round(st.monthKm)) + 'km' : ''}</b></div>
        <div class="kv-row"><span>다음 주유 예상</span><b>${st.nextFuel ? fmtDate(st.nextFuel.date) + ' (' + C.ddayLabel(st.nextFuel.date) + ')' : '-'}</b></div>
        <div class="kv-row"><span>일평균 주행</span><b>${st.dailyKm ? r1(st.dailyKm) + 'km/일' : '-'}</b></div>
      </div>`;

    const rows = st.rows.slice().reverse();
    $('#fuelList').innerHTML = rows.length ? rows.map(r => {
      const ecoPill = r.eco ? `<span class="pill ${r.eco < (st.avgEco || 0) * 0.85 ? 'r' : 'b'}">${r1(r.eco)}km/L</span>` : '';
      return `<div class="rec">
        <div class="ric">⛽</div>
        <div class="rmain">
          <div class="rt"><div class="rname">${esc(r.station || '주유소 미입력')}</div><div class="ramt">${won(r.amount)}</div></div>
          <div class="rsub">
            <span>${fmtDate(r.date)}</span>
            <span>${r.odometer ? num(r.odometer) + 'km' : '<b style="color:#d98300">주행거리 미입력</b>'}</span>
            <span>${r.liters ? r1(r.liters) + 'L' : ''}</span>
            <span>${r.unitPrice ? num(r.unitPrice) + '원/L' : ''}</span>
            <span class="pill">${B.fills[r.fillType]}</span>${ecoPill}
            ${r.intervalKm ? `<span>+${num(r.intervalKm)}km</span>` : ''}
          </div>
          ${photoRowHTML(r, 'fuel')}
          <div class="rec-actions">
            <button class="mini" data-act="edit-fuel" data-id="${esc(r.id)}">수정</button>
            <button class="mini" data-act="del-fuel" data-id="${esc(r.id)}">삭제</button>
          </div>
        </div>
      </div>`;
    }).join('') : '<div class="card empty">주유 기록이 없습니다.<br>AI 빠른 입력으로 첫 기록을 남겨 보세요.</div>';
  }

  /* ---------- 정비 ---------- */
  function renderMaint() {
    const v = DB.vehicle(S.vid);
    const cons = AI.consumables(v.id);
    $('#maintTools').innerHTML = bookUI.linkHTML({ type: 'history', vid: v.id }) + bookUI.linkHTML({ type: 'follow', vid: v.id });
    $('#consumableBox').innerHTML = serviceUI.panel(v, cons);

    const ms = DB.maintLogs(v.id);
    $('#maintList').innerHTML = ms.length ? ms.map(m => {
      const wd = m.warrantyUntil ? C.dday(m.warrantyUntil) : null;
      return `<div class="rec">
        <div class="ric">🔧</div>
        <div class="rmain">
          <div class="rt"><div class="rname">${esc(m.item)}</div><div class="ramt">${m.total ? won(m.total) : '-'}</div></div>
          <div class="rsub">
            <span>${fmtDate(m.date)}</span>
            ${m.odometer != null ? `<span>${num(m.odometer)}km${m.odometerEstimated ? ' (추정)' : ''}</span>` : ''}
            <span>${esc(m.shop || '')}</span>
            ${wd != null && wd >= -3 ? `<span class="pill ${wd <= 7 ? 'a' : 'g'}">보증 ${C.ddayLabel(m.warrantyUntil)}</span>` : ''}
          </div>
          ${(m.parts || m.labor) ? `<div class="rsub"><span>부품 ${m.parts ? num(m.parts) : '-'}</span><span>공임 ${m.labor ? num(m.labor) : '-'}</span>${m.vat ? `<span>부가세 ${num(m.vat)}</span>` : ''}</div>` : ''}
          ${m.note ? `<div class="rsub"><span>${esc(m.note)}</span></div>` : ''}
          ${photoRowHTML(m, 'maint')}
          <div class="rec-actions">
            <button class="mini" data-act="edit-maint" data-id="${esc(m.id)}">수정</button>
            <button class="mini" data-act="del-maint" data-id="${esc(m.id)}">삭제</button>
          </div>
        </div>
      </div>`;
    }).join('') : '<div class="card empty">정비 기록이 없습니다.</div>';
  }

  /* ---------- 설명서 · AI ---------- */
  function renderManual() {
    $('#manualLibrary').innerHTML = libraryUI.entry(DB.vehicle(S.vid));
    const vs = DB.vehicles();
    $('#manualCatChips').innerHTML = MAN.CATS.map(c =>
      `<button class="chip ${S.cat === c ? 'on' : ''}" data-act="filter-cat" data-id="${esc(c)}">${esc(c)}</button>`).join('');
    // 차량 필터
    let vehChips = `<div class="chips" style="padding-top:0">
      <button class="chip ${S.catVeh === 'all' ? 'on' : ''}" data-act="filter-veh" data-id="all">전체</button>` +
      vs.map(v => `<button class="chip ${S.catVeh === v.id ? 'on' : ''}" data-act="filter-veh" data-id="${esc(v.id)}">${esc(v.name)}</button>`).join('') +
      `</div>`;
    if (!$('#vehFilterRow')) {
      const div = document.createElement('div');
      div.id = 'vehFilterRow';
      $('.search-wrap').insertBefore(div, $('#manualCatChips'));
    }
    $('#vehFilterRow').innerHTML = vehChips;
    renderChat();
    renderManualList();
  }

  function referencesHTML(m, chat) {
    const manuals = (m.refs || []).map(id => {
      const it = MAN.get(id);
      return it ? `<button data-act="ref" data-id="${esc(id)}">📖 ${esc(it.title.slice(0, 18))}</button>` : '';
    }).join('');
    const docs = (m.docRefs || []).map(d => `<button data-act="lib-view" data-vid="${esc(d.vehicleId)}" data-id="${esc(d.id)}">📁 ${esc(d.title)}</button>`).join('');
    const deep = m.canGemini && AI.geminiKey() ? `<button data-act="gemini" data-chat="${chat}" data-vid="${esc(m.vehicleId)}" data-q="${esc(m.q)}">🔮 Gemini로 더 깊게</button>` : '';
    return bookUI.linkHTML(m.bookLink) + manuals + docs + deep;
  }

  function renderChat() {
    const log = $('#chatLog');
    log.innerHTML = S.chat.map(m => {
      if (m.role === 'q') return `<div class="msg q">${esc(m.text)}</div>`;
      const refs = referencesHTML(m, 'manual');
      return `<div class="msg a">${esc(m.text)}${refs ? `<div class="mref">${refs}</div>` : ''}</div>`;
    }).join('');
    log.scrollTop = log.scrollHeight;
    const chips = ['이번 달 세 대에 얼마 썼어?', '레이 브레이크 이력 보여줘', '레이 엔진오일 몇 리터야?', '브레이크 소음 나는데 보증 남았어?', '콜로라도 4H 언제 써?', '연비 왜 떨어졌지?', '다음 정비 뭐 있어?', '차박 안전하게 자는 법'];
    $('#chatSuggest').innerHTML = chips.map(c => `<button data-act="ask" data-q="${esc(c)}">${esc(c)}</button>`).join('');
  }

  function renderManualList() {
    const res = MAN.search(S.query, { vehicleId: S.catVeh, cat: S.cat });
    const terms = S.query.trim().split(/\s+/).filter(Boolean);
    const label = S.catVeh === 'all' ? '전체 차량' : (DB.vehicle(S.catVeh) ? DB.vehicle(S.catVeh).name : '');
    $('#searchMeta').innerHTML = `${esc(label)} · ${res.length}건${S.query ? ' · "' + esc(S.query) + '" 검색' : ''}`;
    if (!res.length) {
      $('#manualList').innerHTML = '<div class="card empty">검색 결과가 없습니다.<br>예) 공기압, 엔진오일, 4H, 퓨즈, 견인, 겨울, 차박</div>';
      return;
    }
    $('#manualList').innerHTML = res.slice(0, 40).map(r => {
      const it = r.item;
      const vnames = it.v.indexOf('all') >= 0 ? '공통' : it.v.map(id => (DB.vehicle(id) || {}).name || id).join('·');
      return `<div class="mcard">
        <div class="mcard-top">
          <span class="mcat">${esc(it.cat)}</span>
          <span class="mveh">${esc(vnames)}</span>
          ${it.conf === 'official' ? '<span class="pill g" style="font-size:10px">설명서 확인</span>' : it.conf === 'ref' ? '<span class="pill b" style="font-size:10px">자료 정리</span>' : '<span class="pill a" style="font-size:10px">일반 기준</span>'}
        </div>
        <div class="mtitle">${C.highlight(it.title, terms)}</div>
        <div class="mbody">${C.highlight(it.body, terms)}</div>
        <div class="mtags">${it.tags.map(t => `<span class="tag">#${esc(t)}</span>`).join('')}</div>
        ${it.src ? `<div class="msrc"><a href="${esc(it.src.url)}" target="_blank" rel="noopener noreferrer">원문 보기 · ${esc(it.src.label)}</a></div>` : ''}
      </div>`;
    }).join('');
  }

  function openManualDetail(id) {
    const it = MAN.get(id);
    if (!it) return;
    openSheet(it.title, `
      <div class="mcard-top"><span class="mcat">${esc(it.cat)}</span><span class="mveh">${esc(it.v.indexOf('all') >= 0 ? '공통' : it.v.map(i => (DB.vehicle(i) || {}).name || i).join('·'))}</span></div>
      <div class="mbody" style="font-size:13.5px;white-space:pre-wrap">${esc(it.body)}</div>
      <div class="mtags">${it.tags.map(t => `<span class="tag">#${esc(t)}</span>`).join('')}</div>
      ${it.src ? `<div class="msrc" style="margin-top:12px"><a href="${esc(it.src.url)}" target="_blank" rel="noopener noreferrer">원문 보기 · ${esc(it.src.label)}</a></div>` : ''}
    `, '');
  }

  async function ask(q) {
    const thread = S.chat, ctx = agentContext(thread);
    const msg = { role: 'a', text: '⏳ 확인 중…' };
    thread.push({ role: 'q', text: q }, msg);
    renderChat();
    try {
      const r = await window.AGENT.manageReminder(q, ctx);
      const a = r || AI.answer(q, ctx.vehicleId);
      Object.assign(msg, { text: r ? r.say : a.text, refs: a.refs, docRefs: a.docRefs, focus: a.focus, bookLink: a.bookLink,
        vehicleId: a.vehicleId || ctx.vehicleId, canGemini: !r || (!!r.docRefs && r.changed == null), q });
      if (r && r.changed) renderAll();
    } catch (e) { msg.text = '처리하지 못했습니다: ' + e.message; }
    if (thread === S.chat) renderChat();
  }

  async function geminiDeep(q, vid, agent) {
    if (!AI.geminiKey()) { showToast('설정에서 Gemini 키를 먼저 넣어 주세요', 'err'); return; }
    const thread = agent ? S.agentChat : S.chat, render = agent ? renderAgentLog : renderChat;
    const msg = { role: 'a', text: '🔮 Gemini가 해당 차량의 기록과 관련 자료를 읽는 중…' };
    thread.push(msg); render();
    try {
      const r = await AI.geminiChat(q, vid);
      Object.assign(msg, { text: '🔮 ' + r.text, refs: r.refs, docRefs: r.docRefs });
    } catch (e) { msg.text = 'Gemini 호출에 실패했습니다: ' + e.message + '\n위의 로컬 답변은 그대로 사용할 수 있습니다.'; }
    render();
  }

  /* ---------- 동기화(선택) ---------- */
  function renderSync() {
    const SY = window.SYNC; if (!SY || !$('#syncState')) return;
    const c = SY.config();
    if (document.activeElement !== $('#syncUrl')) $('#syncUrl').value = c.url;
    if (document.activeElement !== $('#syncKey')) $('#syncKey').value = c.key;
    const last = SY.lastSync();
    $('#syncState').textContent = SY.enabled() ? '켜짐 · 데이터를 바꾸거나 앱을 열 때 자동 동기화' + (last ? ' · 마지막 ' + last.slice(0, 16).replace('T', ' ') + ' (UTC)' : '') : '꺼짐 · URL과 키를 저장하면 켜집니다';
  }
  async function syncAction(kind) {
    const SY = window.SYNC;
    try {
      if (kind === 'save') {
        SY.setConfig($('#syncUrl').value, $('#syncKey').value.trim());
        renderSync();
        if (!SY.enabled()) { showToast('동기화를 껐습니다'); return; }
        await SY.push(); showToast('저장하고 동기화했습니다');
      } else if (kind === 'now') { const r = await SY.push(); showToast('동기화 완료 · 일정 ' + (r.events ?? '-') + '건'); }
      else if (kind === 'test') { await SY.testNotify(); showToast('텔레그램으로 테스트 알림을 보냈습니다'); }
      else if (kind === 'ics') {
        const url = await SY.icsUrl();
        try { await navigator.clipboard.writeText(url); showToast('구독 URL을 복사했습니다. 구글 캘린더 → 다른 캘린더 + → URL로 추가'); }
        catch (e) { window.prompt('아래 URL을 복사하세요', url); }
      }
    } catch (e) { showToast(e.message || '동기화 실패', 'err'); }
    renderSync();
  }

  /* ---------- 설정 ---------- */
  function renderSettings() {
    renderSync();
    const s = DB.settings();
    $('#geminiKey').value = s.geminiKey || '';
    $('#geminiModel').value = s.geminiModel || 'gemini-3.1-flash-lite';
    $('#keyState').innerHTML = s.geminiKey
      ? '<span class="pill g">키 저장됨 · 이 폰에만 보관</span> 영수증 사진 OCR과 심층 답변이 켜졌습니다.'
      : '<span class="pill">키 없음</span> 문자·메모 파서, 진단·예측, 매뉴얼 검색은 키 없이 모두 동작합니다.';
    const pats = (window.AGENT && window.AGENT.patternCount) ? window.AGENT.patternCount() : 0;
    $('#keyState').innerHTML += '<div style="margin-top:8px">🤖 AI 비서: <b>' + (s.geminiKey ? '로컬 우선 · 애매한 요청만 Gemini' : '로컬 오프라인 엔진만') + '</b>'
      + (pats ? ' · <span class="pill b">학습 패턴 ' + pats + '개</span> <button class="mini" data-act="clear-patterns">삭제</button>' : '') + '</div>';
    $('#vehicleAdmin').innerHTML = DB.vehicles().map(v => `
      <div class="veh-admin-row">
        <div class="badge" style="width:34px;height:34px;border-radius:10px;display:grid;place-items:center;background:${esc(v.color)}22;color:${esc(v.color)}">${vehEmoji(v)}</div>
        <div style="flex:1"><div class="nm">${esc(v.name)} ${esc(v.plate)}</div><div class="sub">${esc(v.fullName || '')} · ${v.odometer != null ? num(v.odometer) + 'km' : '주행거리 미입력'}</div></div>
        <button class="mini" data-act="lib-open" data-vid="${esc(v.id)}">자료실</button>
        <button class="mini" data-act="edit-vehicle" data-id="${esc(v.id)}">수정</button>
        ${DB.vehicles().length > 1 ? `<button class="mini" data-act="del-vehicle" data-id="${esc(v.id)}">삭제</button>` : ''}
      </div>`).join('');
    DB.storageEstimate().then(e => {
      const usedKb = e && e.usage ? (e.usage / 1024).toFixed(1) + 'KB' : null;
      $('#storageState').innerHTML = `
        <div class="kv-row"><span>저장 방식</span><b>${DB.mode() === 'idb' ? 'IndexedDB(폰 로컬)' : 'localStorage(폰 로컬)'}</b></div>
        <div class="kv-row"><span>차량 / 주유 / 정비</span><b>${DB.vehicles().length} / ${DB.getState().fuelLogs.length} / ${DB.getState().maintLogs.length}건</b></div>
        <div class="kv-row"><span>사용 용량</span><b>${usedKb || '-'}</b></div>
        <div class="kv-row"><span>기본 데이터</span><b>${esc((DB.getState().meta && DB.getState().meta.seededAt) || SEED.version)}</b></div>`;
    });
    const swTxt = { active: '<span class="pill g">동작 중</span> 오프라인에서도 열립니다.', registered: '<span class="pill b">등록됨</span>', unsupported: '<span class="pill a">지원 안 함</span>', none: '<span class="pill">확인 중</span>' }[S.sw] || `<span class="pill">${esc(S.sw)}</span>`;
    const inst = deferredPrompt || S.installPrompt ? '<button class="btn small" data-act="install">📲 홈 화면에 추가</button>' : '<span class="tiny muted">브라우저 메뉴 → "홈 화면에 추가"로 설치할 수 있습니다.</span>';
    $('#storageState').innerHTML += `<div class="kv-row" style="margin-top:8px"><span>서비스워커</span><b>${swTxt}</b></div><div class="kv-row"><span>설치</span><b>${inst}</b></div>`;
  }

  function doExportXlsx() {
    try {
      const r = EXPORT.exportFile();
      showToast('엑셀 생성 · ' + r.sheets.join(', ') + ' (' + Math.round(r.bytes / 1024) + 'KB)', 'ok');
    } catch (e) {
      showToast('엑셀 생성 실패: ' + e.message, 'err');
    }
  }
  function doExportJson() {
    const obj = DB.exportJSON();
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '차계부_백업_' + C.todayISO() + '.json';
    document.body.appendChild(a); a.click();
    setTimeout(() => a.remove(), 800);
    showToast('JSON 백업 파일을 만들었습니다', 'ok');
  }

  function saveKey() {
    const k = $('#geminiKey').value.trim();
    const m = $('#geminiModel').value.trim() || 'gemini-3.1-flash-lite';
    DB.setSetting('geminiKey', k);
    DB.setSetting('geminiModel', m);
    renderSettings();
    showToast(k ? 'Gemini 키를 이 폰에 저장했습니다' : '키를 비웠습니다', 'ok');
  }
  function clearKey() { DB.setSetting('geminiKey', ''); $('#geminiKey').value = ''; renderSettings(); showToast('키를 삭제했습니다'); }

  async function promptInstall() {
    if (!deferredPrompt) { showToast('브라우저 메뉴에서 "홈 화면에 추가"를 선택하세요'); return; }
    deferredPrompt.prompt();
    const r = await deferredPrompt.userChoice;
    if (r.outcome === 'accepted') showToast('홈 화면에 추가했습니다', 'ok');
    deferredPrompt = null;
  }

  /* ================= 시트 ================= */
  function openSheet(title, body, foot, onMount) {
    bookUI.clearPrint();
    $('#sheetTitle').textContent = title;
    $('#sheetBody').innerHTML = body;
    $('#sheetFoot').innerHTML = foot || '';
    $('#sheet').hidden = false;
    document.body.style.overflow = 'hidden';
    if (onMount) onMount();
  }
  function closeSheet() {
    bookUI.clearPrint();
    $('#sheet').hidden = true;
    document.body.style.overflow = $('#agentWrap').hidden ? '' : 'hidden';
  }
  function confirmDelete(msg, fn) {
    openSheet('확인', `<p style="font-size:13.5px;line-height:1.6">${esc(msg)}</p>`,
      `<button class="btn ghost" data-close="1">취소</button><button class="btn danger" id="confirmYes">확인</button>`);
    $('#confirmYes').onclick = () => { closeSheet(); fn(); };
  }

  /* ================= 주유 폼 ================= */
  const fillOptions = type => Object.entries(B.fills).map(([k, label]) => `<option value="${k}" ${k === B.fillType(type) ? 'selected' : ''}>${label}</option>`).join('');
  function meterField(id, rec) {
    return `<div class="field"><label for="${id}">주행거리(km)</label><input type="number" inputmode="numeric" min="0" step="1" id="${id}" data-estimated="${rec.odometerEstimated ? 1 : 0}" value="${esc(rec.odometer)}" placeholder="계기판 실측값">
        <button type="button" class="mini" data-act="confirm-odo" ${rec.odometerEstimated ? '' : 'hidden'}>추정값 → 실측 km로 확인</button></div>`;
  }
  function fuelFields(d) {
    const rec = d || {};
    return `<div class="form-grid">
      <label class="field"><span>날짜</span><input type="date" id="ff_date" value="${esc(rec.date || C.todayISO())}"></label>
      ${meterField('ff_odo', rec)}
      <label class="field full"><span>주유소</span><input type="text" id="ff_station" value="${esc(rec.station || '')}" placeholder="예: 예시주유소"></label>
      <label class="field"><span>단가(원/L)</span><input type="number" id="ff_unit" value="${rec.unitPrice || ''}" placeholder="1816"></label>
      <label class="field"><span>수량(L)</span><input type="number" step="0.001" id="ff_liters" value="${rec.liters || ''}" placeholder="33.04"></label>
      <label class="field"><span>금액(원)</span><input type="number" id="ff_amount" value="${rec.amount || ''}" placeholder="60000"></label>
      <label class="field"><span>채움 상태</span><select id="ff_fill">${fillOptions(rec.fillType)}</select></label>
      <label class="field"><span>메모</span><input type="text" id="ff_note" value="${esc(rec.note || '')}" placeholder="선택"></label>
    </div>
    <div class="form-note" id="ff_note_calc">단가·수량·금액 중 두 개는 자동 계산할 수 있습니다. 실연비는 가득→가득 실측 거리와 그 사이 보충량(마지막 포함)으로 계산합니다.</div>`;
  }

  function odometerSuggestionHTML() {
    const v = DB.vehicle(S.vid);
    const est = window.PARSER.estimateOdometer(v, DB.fuelLogs(S.vid), C.todayISO());
    if (!est) return '';
    return `<div class="form-note">🤖 평소 일평균 <b>${r1(AI.fuelStats(S.vid).dailyKm || 0)}km</b> 기준 예상 주행거리 <b>${num(est)}km</b> <button class="mini" data-act="fill-odo" data-v="${est}">넣기</button></div>`;
  }

  function openFuelForm(rec) {
    const isEdit = !!(rec && rec.id);
    S.editPhotos = (rec && rec.photos) ? rec.photos.slice() : [];
    openSheet(isEdit ? '주유 기록 수정' : '주유 기록 추가',
      `<div class="form-note">${esc(DB.vehicle(S.vid).name)} · ${esc(DB.vehicle(S.vid).plate)}</div>` +
      fuelFields(rec || {}) + (isEdit ? '' : odometerSuggestionHTML()) + photoManageHTML(),
      `<button class="btn ghost" data-close="1">취소</button><button class="btn primary" data-act="save-fuel">${isEdit ? '저장' : '등록'}</button>`,
      () => {
        if (isEdit) S.editing = rec.id; else S.editing = null;
        renderPhotoStrip($('#editPhotoStrip'), S.editPhotos, 'ep-del', 'ep-view');
        $('#fileEditPhotos').addEventListener('change', onEditPhotos);
      });
  }

  function fillOdometerSuggestion(est) {
    const el = $('#ff_odo');
    if (el && window.SERVICE.kmValue(est) != null) {
      el.dataset.estimated = '1'; el.value = est; el.closest('.field').querySelector('[data-act="confirm-odo"]').hidden = false;
      showToast('예상 주행거리 ' + num(est) + 'km를 넣었습니다', 'ok');
    }
  }

  function autoCalcFuel() {
    const u = Number($('#ff_unit').value), l = Number($('#ff_liters').value), a = Number($('#ff_amount').value);
    let msg = '';
    if (u && l && !a) { $('#ff_amount').value = Math.round(u * l); msg = '금액 = 단가 × 수량'; }
    else if (u && a && !l) { $('#ff_liters').value = Math.round((a / u) * 1000) / 1000; msg = '수량 = 금액 ÷ 단가'; }
    else if (l && a && !u) { $('#ff_unit').value = Math.round(a / l); msg = '단가 = 금액 ÷ 수량'; }
    if (msg && $('#ff_note_calc')) $('#ff_note_calc').innerHTML = '자동 계산: ' + msg;
  }

  function readFuelForm() {
    const vId = S.editing ? (DB.getState().fuelLogs.find(f => f.id === S.editing) || {}).vehicleId || S.vid : S.vid;
    return {
      vehicleId: vId,
      date: $('#ff_date').value,
      odometer: $('#ff_odo').value ? Number($('#ff_odo').value) : null,
      station: $('#ff_station').value.trim(), fillType: $('#ff_fill').value, odometerEstimated: $('#ff_odo').dataset.estimated === '1',
      unitPrice: $('#ff_unit').value ? Number($('#ff_unit').value) : null,
      liters: $('#ff_liters').value ? Number($('#ff_liters').value) : null,
      amount: $('#ff_amount').value ? Number($('#ff_amount').value) : null,
      note: $('#ff_note').value.trim(),
      photos: (S.editPhotos && S.editPhotos.length) ? S.editPhotos.slice() : null
    };
  }

  function fuelReady(r) {
    const problem = !B.validAmount(r.amount) ? '양의 원 단위 금액을 확인해 주세요.' :
      !B.validDate(r.date) || r.date > C.todayISO() ? '실제 주유한 날짜를 확인해 주세요.' :
      r.odometer != null && window.SERVICE.kmValue(r.odometer) == null ? '계기판 km는 0 이상의 정수로 입력하세요.' : '';
    if (problem) showToast(problem, 'err');
    return !problem;
  }
  function saveFuelForm() {
    const r = readFuelForm();
    if (!fuelReady(r)) return;
    if (!r.liters && r.unitPrice) r.liters = Math.round((r.amount / r.unitPrice) * 1000) / 1000;
    if (!r.unitPrice && r.liters) r.unitPrice = Math.round(r.amount / r.liters);
    if (S.editing) { DB.updateFuel(S.editing, r); showToast('주유 기록을 수정했습니다', 'ok'); }
    else { DB.addFuel(r); showToast('주유 기록을 등록했습니다', 'ok'); }
    S.editing = null;
    closeSheet();
    S.tab = 'fuel';
    renderAll();
  }

  /* ================= 정비 폼 ================= */
  function maintFields(d) {
    const rec = d || {};
    const opts = Object.keys(SEED.CONSUMABLES).map(k =>
      `<option value="${k}" ${rec.itemKey === k ? 'selected' : ''}>${esc(SEED.CONSUMABLES[k].label)}</option>`).join('');
    return `<div class="form-grid">
      <label class="field"><span>날짜</span><input type="date" id="mf_date" value="${esc(rec.date || C.todayISO())}"></label>
      ${meterField('mf_odo', rec)}
      <label class="field full"><span>정비 항목</span><input type="text" id="mf_item" value="${esc(rec.item || '')}" placeholder="예: 엔진오일 교환"></label>
      <label class="field full"><span>정비 기준에 연결할 항목</span>
        <select id="mf_itemKey"><option value="">연결 안 함</option>${opts}</select></label>
      <label class="field full"><span>실제 작업 (점검은 교체 주기를 갱신하지 않습니다)</span><select id="mf_action">${serviceUI.actionOptions(window.SERVICE.actionOf(rec))}</select></label>
      <label class="field full"><span>정비소</span><input type="text" id="mf_shop" value="${esc(rec.shop || '')}" placeholder="예: 서부산서비스 기아오토큐"></label>
      <label class="field"><span>부품비</span><input type="number" id="mf_parts" value="${rec.parts != null ? rec.parts : ''}"></label>
      <label class="field"><span>공임</span><input type="number" id="mf_labor" value="${rec.labor != null ? rec.labor : ''}"></label>
      <label class="field"><span>부가세</span><input type="number" id="mf_vat" value="${rec.vat != null ? rec.vat : ''}"></label>
      <label class="field"><span>합계</span><input type="number" id="mf_total" value="${rec.total != null ? rec.total : ''}"></label>
      <label class="field"><span>실부담금 (합계와 다를 때)</span><input type="number" min="0" id="mf_paid" value="${esc(rec.outOfPocket)}"></label>
      <label class="field"><span>부품명·품번</span><input id="mf_partName" maxlength="120" value="${esc(rec.partName)}"></label>
      <label class="field"><span>명세서 번호</span><input id="mf_invoice" maxlength="100" value="${esc(rec.invoice)}"></label>
      <label class="field"><span>연결 명세서 (자료실)</span><select id="mf_statement"><option value="">선택 안 함</option>${DB.documents(rec.vehicleId || S.vid).map(d => `<option value="${esc(d.id)}" ${rec.statementId === d.id ? 'selected' : ''}>${esc(d.title)}</option>`).join('')}</select></label>
      <label class="field"><span>무상보증 만료</span><input type="date" id="mf_warranty" value="${esc(rec.warrantyUntil || '')}"></label>
      <label class="field"><span>다음 권장 km (명세서)</span><input type="number" min="0" step="1" id="mf_nextkm" value="${esc(rec.nextKm)}"></label>
      <div class="field"><label for="mf_precision">다음 권장 시점 (명세서)</label><select id="mf_precision"><option value="date">날짜 지정</option><option value="month" ${rec.nextMonthOnly ? 'selected' : ''}>월만 지정</option></select>
        <input type="${rec.nextMonthOnly ? 'month' : 'date'}" aria-label="다음 권장 시점" id="mf_nextdate" value="${esc(rec.nextMonthOnly ? rec.nextDate?.slice(0, 7) : rec.nextDate)}"></div>
      <label class="field full"><span>메모</span><input type="text" id="mf_note" value="${esc(rec.note || '')}" placeholder="선택"></label>
    </div>
    <div class="form-note" id="mf_note_calc">부품비+공임을 넣으면 부가세·합계를 자동 계산합니다.</div>`;
  }

  function openMaintForm(rec) {
    const isEdit = !!(rec && rec.id);
    const draft = rec || {};
    S.editPhotos = (rec && rec.photos) ? rec.photos.slice() : [];
    openSheet(isEdit ? '정비 기록 수정' : '정비 기록 추가',
      `<div class="form-note">${esc(DB.vehicle(S.vid).name)} · ${esc(DB.vehicle(S.vid).plate)}</div>` + maintFields(draft) + photoManageHTML(),
      `<button class="btn ghost" data-close="1">취소</button><button class="btn primary" data-act="save-maint">${isEdit ? '저장' : '등록'}</button>`,
      () => {
        S.editing = isEdit ? rec.id : null;
        if (draft.itemKey) $('#mf_itemKey').value = draft.itemKey;
        if (draft.itemKey && !draft.item) $('#mf_item').value = (SEED.CONSUMABLES[draft.itemKey] || {}).label || '';
        renderPhotoStrip($('#editPhotoStrip'), S.editPhotos, 'ep-del', 'ep-view');
        $('#fileEditPhotos').addEventListener('change', onEditPhotos);
      });
  }

  function autoCalcMaint() {
    const p = Number($('#mf_parts').value), l = Number($('#mf_labor').value);
    if (!p && !l) return;
    const supply = (p || 0) + (l || 0);
    const vat = Math.round(supply * 0.1);
    const total = supply + vat;
    if (!$('#mf_vat').value) $('#mf_vat').value = vat;
    if (!$('#mf_total').value) $('#mf_total').value = total;
    if ($('#mf_note_calc')) $('#mf_note_calc').innerHTML = '자동 계산: 공급가 ' + num(supply) + ' + 부가세 ' + num(vat) + ' = <b>' + num(total) + '원</b>';
  }

  function readMaintForm() {
    const vId = S.editing ? (DB.getState().maintLogs.find(m => m.id === S.editing) || {}).vehicleId || S.vid : S.vid;
    return {
      vehicleId: vId,
      date: $('#mf_date').value,
      item: $('#mf_item').value.trim() || (SEED.CONSUMABLES[$('#mf_itemKey').value] || {}).label || '정비',
      itemKey: $('#mf_itemKey').value || null, serviceAction: $('#mf_action').value, odometerEstimated: $('#mf_odo').dataset.estimated === '1',
      odometer: $('#mf_odo').value ? Number($('#mf_odo').value) : null,
      shop: $('#mf_shop').value.trim(),
      parts: $('#mf_parts').value ? Number($('#mf_parts').value) : null,
      labor: $('#mf_labor').value ? Number($('#mf_labor').value) : null,
      vat: $('#mf_vat').value ? Number($('#mf_vat').value) : null,
      total: $('#mf_total').value ? Number($('#mf_total').value) : null,
      outOfPocket: $('#mf_paid').value === '' ? null : Number($('#mf_paid').value), partName: $('#mf_partName').value.trim(),
      invoice: $('#mf_invoice').value.trim(), statementId: $('#mf_statement').value || null,
      warrantyUntil: $('#mf_warranty').value || null,
      nextKm: $('#mf_nextkm').value ? Number($('#mf_nextkm').value) : null,
      nextDate: $('#mf_nextdate').value ? $('#mf_nextdate').value + ($('#mf_precision').value === 'month' ? '-01' : '') : null,
      nextMonthOnly: !!$('#mf_nextdate').value && $('#mf_precision').value === 'month',
      note: $('#mf_note').value.trim(),
      photos: (S.editPhotos && S.editPhotos.length) ? S.editPhotos.slice() : null
    };
  }

  function maintReady(r) {
    const badKm = r.nextKm != null && (window.SERVICE.kmValue(r.nextKm) == null || !r.odometerEstimated && r.nextKm <= (r.odometer ?? -1));
    const problem = !B.validDate(r.date) || r.date > C.todayISO() ? '실시한 정비 날짜를 확인해 주세요.' :
      r.odometer != null && window.SERVICE.kmValue(r.odometer) == null ? '실측 km는 0 이상의 정수로 입력하세요.' :
      (r.nextKm != null || r.nextDate) && (!r.itemKey || !r.serviceAction) ? '다음 권장을 알리려면 항목과 실제 작업을 선택하세요.' :
      badKm || r.nextDate && !window.SERVICE.validTargetDate(r) ? '다음 권장 날짜와 거리가 작업 시점보다 앞서는지 확인해 주세요.' : '';
    if (problem) showToast(problem, 'err');
    return !problem;
  }
  function saveMaintForm() {
    const r = readMaintForm(); if (!maintReady(r)) return;
    if (S.editing) { DB.updateMaint(S.editing, r); showToast('정비 기록을 수정했습니다', 'ok'); }
    else { DB.addMaint(r); showToast('정비 기록을 등록했습니다', 'ok'); }
    S.editing = null;
    closeSheet();
    S.tab = 'maint';
    renderAll();
  }

  /* ================= 차량 폼 ================= */
  function openVehicleForm(v) {
    const isEdit = !!(v && v.id);
    const d = v || {};
    openSheet(isEdit ? '차량 정보 수정' : '차량 추가', `
      <div class="form-grid">
        <label class="field"><span>번호판</span><input type="text" id="vf_plate" value="${esc(d.plate || '')}" placeholder="예: 12가3456"></label>
        <label class="field"><span>이름</span><input type="text" id="vf_name" value="${esc(d.name || '')}" placeholder="예: 레이"></label>
        <label class="field full"><span>차종 전체 이름</span><input type="text" id="vf_full" value="${esc(d.fullName || '')}" placeholder="예: 기아 레이 VAN"></label>
        <label class="field"><span>연식</span><input type="number" id="vf_year" value="${d.year || ''}" placeholder="2012"></label>
        <label class="field"><span>연료탱크(L)</span><input type="number" step="0.1" id="vf_tank" value="${d.tankL || ''}"></label>
        <label class="field"><span>엔진</span><input type="text" id="vf_engine" value="${esc(d.engine || '')}" placeholder="1.0 가솔린"></label>
        <label class="field"><span>변속기</span><input type="text" id="vf_trans" value="${esc(d.transmission || '')}" placeholder="자동 4단"></label>
        <label class="field full"><span>정비 알림에 쓸 설명서 (연식·사양 변경 시 다시 선택)</span><select id="vf_profile">${serviceUI.profileOptions(d.serviceProfile)}</select></label>
        <label class="field full"><span>차대번호</span><input type="text" id="vf_vin" value="${esc(d.vin || '')}"></label>
        <label class="field"><span>주행거리(km)</span><input type="number" id="vf_odo" min="0" step="1" value="${esc(d.odometer)}"></label>
        <label class="field"><span>주행거리 기준일</span><input type="date" id="vf_ododate" value="${esc(d.odometerDate || '')}"></label>
        <label class="field"><span>검사 만료일</span><input type="date" id="vf_insp" value="${esc(d.inspectionEnd || '')}"></label>
        <label class="field"><span>보험 만료일</span><input type="date" id="vf_insend" value="${esc((d.insurance && d.insurance.end) || '')}"></label>
        <label class="field full"><span>보험 계약번호</span><input type="text" id="vf_inspolicy" value="${esc((d.insurance && d.insurance.policy) || '')}"></label>
      </div>`,
      `<button class="btn ghost" data-close="1">취소</button><button class="btn primary" data-act="save-vehicle">${isEdit ? '저장' : '추가'}</button>`,
      () => { S.editing = isEdit ? v.id : null; });
  }

  function saveVehicleForm() {
    const plate = $('#vf_plate').value.trim();
    if (!plate) { showToast('번호판을 넣어 주세요', 'err'); return; }
    const prev = S.editing ? DB.vehicle(S.editing) : {};
    const rec = {
      plate,
      name: $('#vf_name').value.trim() || plate,
      fullName: $('#vf_full').value.trim(), serviceProfile: $('#vf_profile').value,
      year: $('#vf_year').value ? Number($('#vf_year').value) : null,
      tankL: $('#vf_tank').value ? Number($('#vf_tank').value) : null,
      engine: $('#vf_engine').value.trim(),
      transmission: $('#vf_trans').value.trim(),
      vin: $('#vf_vin').value.trim(),
      odometer: $('#vf_odo').value ? Number($('#vf_odo').value) : null,
      odometerDate: $('#vf_ododate').value || null,
      inspectionEnd: $('#vf_insp').value || null,
      insurance: Object.assign({}, prev.insurance || {}, {
        end: $('#vf_insend').value || null,
        policy: $('#vf_inspolicy').value.trim()
      }),
      color: prev.color || '#2b57e6',
      emoji: prev.emoji || '🚗'
    };
    if (rec.odometer != null && (window.SERVICE.kmValue(rec.odometer) == null || !B.validDate(rec.odometerDate) || rec.odometerDate > C.todayISO())) { showToast('계기판 km와 실제 확인일을 함께 입력하세요.', 'err'); return; }
    if (rec.odometer !== prev.odometer || rec.odometerDate !== prev.odometerDate) { rec.odometerEstimated = false; rec.odometerSource = '직접 입력'; }
    if (S.editing) { DB.updateVehicle(S.editing, rec); showToast('차량 정보를 저장했습니다', 'ok'); }
    else {
      const added = DB.addVehicle(rec);
      S.vid = added.id;
      DB.setSetting('activeVehicle', added.id);
      showToast('차량을 추가했습니다', 'ok');
    }
    S.editing = null;
    closeSheet();
    renderAll();
  }

  /* ================= AI 빠른 입력 ================= */
  const SAMPLES = [
    '[삼성카드] 60,000원 승인 예시주유소 11/19 일시불',
    '11/19 1816원 6만원 140311km 예시주유소',
    '10/26 레이 브레이크 디스크 교환 421344원 서부산서비스 기아오토큐',
    '엔진오일 교환 8만원 141000km 카센터'
  ];
  let sampleIdx = 0;

  function openQuickInput(prefill) {
    S.editing = null;
    S.quickPhotos = [];
    S.editPhotos = [];
    S.ocrQueue = null;
    S.ocrTotal = 0;
    S.ocrSeq = 0;
    S.ocrPhotoIdx = null;
    const hasKey = !!AI.geminiKey();
    openSheet('🤖 AI 빠른 입력', `
      <p class="tiny muted" style="margin-top:0">카드 결제 문자, 메모를 붙여넣거나 영수증 사진을 첨부하세요. 이 폰 안에서 바로 분석합니다.${hasKey ? '' : ' 사진 자동 읽기는 설정에서 Gemini 키를 넣으면 켜집니다.'}</p>
      <textarea id="qiText" placeholder="예) [삼성카드] 60,000원 승인 예시주유소 11/19&#10;예) 11/19 1816원 6만원 140311km&#10;예) 10/26 브레이크 패드 교환 53350원 오토큐">${esc(prefill || '')}</textarea>
      <div class="chips" style="margin-top:8px">
        <button class="chip" data-act="qi-sample">예시 넣기</button>
        <button class="chip" data-act="qi-photo">📷 사진 첨부</button>
      </div>
      <div class="qphoto-strip" id="qiPhotoStrip" hidden></div>
      <div class="form-note" id="qiPhotoNote" hidden></div>
      <input type="file" id="fileReceipt" accept="image/*" multiple hidden>
      <div class="btn-row">
        <button class="btn primary" data-act="qi-analyze">AI 분석</button>
      </div>
      <div id="qiResult"></div>
    `, `<button class="btn ghost" data-close="1">닫기</button>`, () => {
      $('#fileReceipt').addEventListener('change', onQuickPhotos);
    });
  }

  function fillQuickSample() {
    $('#qiText').value = SAMPLES[sampleIdx % SAMPLES.length];
    sampleIdx++;
    $('#qiResult').innerHTML = '';
  }

  function analyzeQuick() {
    const txt = $('#qiText').value.trim();
    if (!txt) {
      if (S.quickPhotos.length && AI.geminiKey()) { runQuickOCR(); return; }
      showToast(S.quickPhotos.length
        ? '사진 자동 읽기에는 Gemini 키가 필요합니다 · 내용을 직접 적으면 사진과 함께 등록됩니다'
        : '내용을 붙여넣거나 사진을 첨부해 주세요', 'err');
      return;
    }
    if (B.nonFuel(txt)) {
      S.quickDraft = null;
      const v = C.vehicleScope(txt, DB.vehicles(), S.vid);
      $('#qiResult').innerHTML = `<div class="form-note">납부·기타 비용은 주유로 등록하지 않습니다. 고지서는 정보 저장소에서 원본을 올려 일정을 검토하세요. 실제 납부는 기존 일정을 먼저 확인하고, 별도 지출만 월 정산에서 추가하세요.${v ? `<div class="book-tools"><button class="mini" data-act="lib-open" data-vid="${esc(v.id)}">정보 저장소</button>${bookUI.linkHTML({ type: 'month', vid: v.id })}</div>` : ' 대상 차량을 확인해 주세요.'}</div>`;
      return;
    }
    if (!C.vehicleScope(txt, DB.vehicles(), S.vid)) {
      S.quickDraft = null; $('#qiResult').innerHTML = '<div class="form-note">기록할 차량의 번호판 하나만 지정해 주세요.</div>'; return;
    }
    const p = window.PARSER.parse(txt, { vehicles: DB.vehicles(), today: C.todayISO() });
    if (!p.ok) { $('#qiResult').innerHTML = '<div class="form-note">금액을 찾지 못했습니다. 금액을 포함해 다시 시도해 주세요.</div>'; return; }
    S.quickDraft = p;
    if (!p.vehicleId) p.vehicleId = S.vid;
    const v = DB.vehicle(p.vehicleId);
    const conf = p.confidence === 'high' ? '<span class="pill g">정확도 높음</span>' : p.confidence === 'mid' ? '<span class="pill b">확인 필요</span>' : '<span class="pill a">직접 확인</span>';
    const head = `<div class="form-note" style="border-style:solid;background:#f3f7ff">
      🤖 <b>${p.type === 'fuel' ? '주유' : '정비'}</b> 기록으로 읽었습니다 ${conf}<br>
      차량: <b>${esc(v.name)} ${esc(v.plate)}</b>${p.vehicleBy ? ' (번호판·차명에서 찾음)' : ' (현재 선택 차량)'}<br>
      ${S.ocrTotal > 1 ? '📑 일괄 읽기 <b>' + S.ocrSeq + ' / ' + S.ocrTotal + '</b> — 등록하면 다음 영수증으로 넘어갑니다.<br>' : ''}
      ${S.quickPhotos.length ? '첨부 사진 <b>' + S.quickPhotos.length + '장</b> — 기록에 함께 저장됩니다.<br>' : ''}
      ${p.missing && p.missing.length ? '비어 있는 항목: <b>' + p.missing.join(', ') + '</b> — 아래에서 채워 주세요.<br>' : ''}
      ${p.notes && p.notes.length ? p.notes.map(n => '· ' + esc(n)).join('<br>') : ''}
    </div>`;

    if (p.type === 'fuel') {
      const est = window.PARSER.estimateOdometer(v, DB.fuelLogs(v.id), p.date || C.todayISO());
      const draft = {
        date: p.date, odometer: p.odometer != null ? p.odometer : null, station: p.station,
        unitPrice: p.unitPrice, liters: p.liters, amount: p.amount, fillType: p.fillType, odometerEstimated: p.odometerGuess, note: ''
      };
      $('#qiResult').innerHTML = head + fuelFields(draft) +
        (p.odometer == null && est ? `<div class="form-note">🤖 일평균 기준 예상 주행거리 <b>${num(est)}km</b> <button class="mini" data-act="fill-odo" data-v="${est}">넣기</button></div>` : '') +
        `<div class="btn-row"><button class="btn primary" data-act="qi-save">이대로 등록</button></div>`;
    } else {
      const draft = {
        vehicleId: p.vehicleId, date: p.date, item: p.itemText || p.item || '', itemKey: p.itemKey, odometer: p.odometer, odometerEstimated: !!p.odometerGuess, serviceAction: p.serviceAction,
        shop: p.shop, parts: p.parts, labor: p.labor, total: p.total, note: ''
      };
      $('#qiResult').innerHTML = head + maintFields(draft) +
        `<div class="btn-row"><button class="btn primary" data-act="qi-save">이대로 등록</button></div>`;
    }
  }

  function saveQuickDraft() {
    const p = S.quickDraft;
    if (!p) return;
    const batch = S.ocrTotal > 1;
    const photos = batch
      ? (S.ocrPhotoIdx != null && S.quickPhotos[S.ocrPhotoIdx] ? [S.quickPhotos[S.ocrPhotoIdx]] : null)
      : (S.quickPhotos.length ? S.quickPhotos.slice() : null);
    const seqTag = batch ? ' (' + S.ocrSeq + '/' + S.ocrTotal + ')' : '';
    if (p.type === 'fuel') {
      const r = readFuelForm();
      r.vehicleId = p.vehicleId || S.vid;
      r.photos = photos;
      if (!fuelReady(r)) return;
      if (!r.liters && r.unitPrice) r.liters = Math.round((r.amount / r.unitPrice) * 1000) / 1000;
      if (!r.unitPrice && r.liters) r.unitPrice = Math.round(r.amount / r.liters);
      DB.addFuel(r);
      showToast('주유 등록 · ' + won(r.amount) + (r.liters ? ' / ' + r1(r.liters) + 'L' : '') + (r.photos ? ' / 📷' + r.photos.length : '') + seqTag, 'ok');
    } else {
      const r = readMaintForm();
      r.vehicleId = p.vehicleId || S.vid;
      r.photos = photos; if (!maintReady(r)) return;
      DB.addMaint(r);
      showToast('정비 등록 · ' + (r.total ? won(r.total) : r.item) + (r.photos ? ' / 📷' + r.photos.length : '') + seqTag, 'ok');
    }
    S.quickDraft = null;
    S.vid = p.vehicleId || S.vid;
    DB.setSetting('activeVehicle', S.vid);
    // 일괄 읽기: 다음 영수증으로 자동 진행
    if (batch && S.ocrQueue && S.ocrQueue.length) {
      const next = S.ocrQueue.shift();
      renderAll();
      applyOcrRecord(next, S.ocrSeq + 1);
      return;
    }
    S.ocrQueue = null;
    S.ocrTotal = 0;
    S.ocrSeq = 0;
    S.ocrPhotoIdx = null;
    S.quickPhotos = [];
    closeSheet();
    renderAll();
  }

  /* ---------- 사진 첨부 ---------- */
  function renderPhotoStrip(el, photos, delAct, viewAct) {
    if (!el) return;
    el.hidden = !(photos && photos.length);
    el.innerHTML = (photos || []).map((p, i) => `
      <div class="qphoto">
        <img src="${p}" alt="첨부 사진 ${i + 1}" data-act="${viewAct}" data-idx="${i}">
        <button type="button" class="qphoto-x" data-act="${delAct}" data-idx="${i}" aria-label="사진 삭제">✕</button>
      </div>`).join('');
  }

  function updateQuickPhotoUI() {
    renderPhotoStrip($('#qiPhotoStrip'), S.quickPhotos, 'qi-photo-del', 'qi-photo-view');
    const note = $('#qiPhotoNote');
    if (note) {
      if (S.quickPhotos.length) {
        note.hidden = false;
        note.innerHTML = AI.geminiKey()
          ? '📷 사진 <b>' + S.quickPhotos.length + '/' + MAX_PHOTOS + '장</b> 첨부됨 · 등록하면 기록에 함께 저장됩니다.'
          : '📷 사진 <b>' + S.quickPhotos.length + '/' + MAX_PHOTOS + '장</b> 첨부됨 · 기록에 함께 저장됩니다. 자동으로 읽으려면 설정에서 Gemini 키를 넣어 주세요.';
      } else {
        note.hidden = true;
        note.innerHTML = '';
      }
    }
  }

  function removeQuickPhoto(i) {
    if (i >= 0 && i < S.quickPhotos.length) S.quickPhotos.splice(i, 1);
    updateQuickPhotoUI();
  }

  async function onQuickPhotos(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = ''; // 같은 사진을 다시 고를 수 있게 초기화
    if (!files.length) return;
    const room = MAX_PHOTOS - S.quickPhotos.length;
    if (room <= 0) { showToast('사진은 기록당 ' + MAX_PHOTOS + '장까지 첨부할 수 있습니다', 'err'); return; }
    if (files.length > room) showToast('최대 ' + MAX_PHOTOS + '장까지라 ' + room + '장만 추가했습니다');
    try {
      for (const f of files.slice(0, room)) {
        S.quickPhotos.push(await fileToDataUrl(f, 1280, 0.8));
        updateQuickPhotoUI();
      }
    } catch (err) {
      showToast(err.message, 'err');
    }
    if (!S.quickPhotos.length) return;
    if (AI.geminiKey()) {
      runQuickOCR();
    } else {
      showToast('사진 ' + S.quickPhotos.length + '장을 첨부했습니다 · 내용을 적고 AI 분석을 눌러 주세요', 'ok');
    }
  }

  async function runQuickOCR() {
    if (!S.quickPhotos.length) return;
    $('#qiResult').innerHTML = '<div class="form-note">📷 영수증 사진 ' + S.quickPhotos.length + '장을 읽는 중…</div>';
    try {
      const recs = await AI.geminiOCR(S.quickPhotos);
      if (!recs.length) {
        $('#qiResult').innerHTML = '<div class="form-note">사진에서 날짜·금액을 찾지 못했습니다. 내용을 직접 적어 주세요 — 사진은 그대로 첨부됩니다.</div>';
        return;
      }
      S.ocrQueue = recs.slice(1);
      S.ocrTotal = recs.length;
      applyOcrRecord(recs[0], 1);
    } catch (err) {
      $('#qiResult').innerHTML = '<div class="form-note">사진 분석 실패: ' + esc(err.message) + '<br>사진은 첨부된 상태이니 내용을 직접 적어 등록할 수 있습니다.</div>';
    }
  }

  function ocrRecordToText(j) {
    const parts = [];
    if (j.date) parts.push(j.date);
    if (j.plate) parts.push(String(j.plate));
    if (j.station) parts.push(j.station);
    if (j.amount) parts.push(String(j.amount) + '원');
    if (j.unitPrice) parts.push(String(j.unitPrice) + '원/L');
    if (j.liters) parts.push(String(j.liters) + 'L');
    // OCR 거리는 직접 대조하기 전까지 실측으로 쓰지 않는다. 재분석해도 추정 표지가 남는다.
    if (window.SERVICE.kmValue(j.odometer) != null) parts.push('추정 ' + j.odometer + 'km');
    if (j.item) parts.push(j.item);
    return parts.join(' ');
  }

  function applyOcrRecord(j, seq) {
    const txt = ocrRecordToText(j);
    const pi = Number(j.photo);
    S.ocrSeq = seq;
    S.ocrPhotoIdx = (S.ocrTotal > 1 && pi >= 1 && pi <= S.quickPhotos.length) ? pi - 1 : null;
    if (!txt.trim()) {
      $('#qiText').value = '';
      $('#qiResult').innerHTML = '<div class="form-note">' + seq + '/' + S.ocrTotal + '번째 사진에서 날짜·금액을 찾지 못했습니다. 내용을 직접 적어 주세요.</div>';
      return;
    }
    $('#qiText').value = txt;
    showToast(S.ocrTotal > 1
      ? '영수증 ' + S.ocrTotal + '건 읽음 · ' + seq + '/' + S.ocrTotal + '번째'
      : '사진에서 ' + txt.split(' ').length + '개 항목을 읽었습니다', 'ok');
    analyzeQuick();
  }

  function photoRowHTML(r, kind) {
    if (!r.photos || !r.photos.length) return '';
    return `<div class="qphoto-strip">${r.photos.map((p, i) => `
      <div class="qphoto sm"><img src="${p}" alt="첨부 사진 ${i + 1}" data-act="view-photo" data-kind="${kind}" data-id="${esc(r.id)}" data-idx="${i}" loading="lazy"></div>`).join('')}</div>`;
  }

  function viewRecordPhotos(kind, id, idx) {
    const list = kind === 'maint' ? DB.getState().maintLogs : DB.getState().fuelLogs;
    const rec = list.find(x => x.id === id);
    if (rec && rec.photos && rec.photos.length) openPhotoViewer(rec.photos, idx || 0);
  }

  function openPhotoViewer(photos, idx) {
    if (!photos || !photos.length) return;
    S.zoomPhotos = photos;
    $('#photoViewScroll').innerHTML = photos.map((p, i) => `<img src="${p}" alt="첨부 사진 ${i + 1}">`).join('');
    $('#photoView').hidden = false;
    document.body.style.overflow = 'hidden';
    const sc = $('#photoViewScroll');
    requestAnimationFrame(() => {
      sc.scrollLeft = sc.clientWidth * (idx || 0);
      updatePhotoCounter();
    });
  }
  function updatePhotoCounter() {
    const sc = $('#photoViewScroll');
    if (!sc || $('#photoView').hidden) return;
    const i = sc.clientWidth ? Math.round(sc.scrollLeft / sc.clientWidth) : 0;
    $('#photoViewCount').textContent = (Math.max(0, Math.min(i, S.zoomPhotos.length - 1)) + 1) + ' / ' + S.zoomPhotos.length;
  }
  function closePhotoViewer() {
    $('#photoView').hidden = true;
    S.zoomPhotos = [];
    if ($('#sheet').hidden) document.body.style.overflow = '';
  }

  function photoManageHTML() {
    return `<div class="form-note" style="border-style:solid">📷 첨부 사진 (최대 ${MAX_PHOTOS}장) — 영수증·부품 사진을 기록과 함께 보관합니다.
      <div class="qphoto-strip" id="editPhotoStrip" hidden></div>
      <button type="button" class="mini" data-act="ep-add" style="margin-top:7px">＋ 사진 추가</button>
      <input type="file" id="fileEditPhotos" accept="image/*" multiple hidden>
    </div>`;
  }

  function removeEditPhoto(i) {
    if (i >= 0 && i < S.editPhotos.length) S.editPhotos.splice(i, 1);
    renderPhotoStrip($('#editPhotoStrip'), S.editPhotos, 'ep-del', 'ep-view');
  }

  async function onEditPhotos(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    const room = MAX_PHOTOS - S.editPhotos.length;
    if (room <= 0) { showToast('사진은 기록당 ' + MAX_PHOTOS + '장까지 첨부할 수 있습니다', 'err'); return; }
    if (files.length > room) showToast('최대 ' + MAX_PHOTOS + '장까지라 ' + room + '장만 추가했습니다');
    try {
      for (const f of files.slice(0, room)) {
        S.editPhotos.push(await fileToDataUrl(f, 1280, 0.8));
      }
      renderPhotoStrip($('#editPhotoStrip'), S.editPhotos, 'ep-del', 'ep-view');
      showToast('사진을 첨부했습니다', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  function fileToDataUrl(file, maxW, quality) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const reader = new FileReader();
      reader.onload = () => { img.src = reader.result; };
      reader.onerror = () => reject(new Error('파일을 읽지 못했습니다'));
      img.onload = () => {
        const scale = Math.min(1, (maxW || 1280) / img.width);
        const cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.round(img.width * scale));
        cv.height = Math.max(1, Math.round(img.height * scale));
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        resolve(cv.toDataURL('image/jpeg', quality || 0.85));
      };
      img.onerror = () => reject(new Error('이미지를 열지 못했습니다'));
      reader.readAsDataURL(file);
    });
  }

  /* ================= AI 비서 (앱 컨트롤) ================= */
  const AGENT_SUGGEST = ['이번 달 세 대에 얼마 썼어?', '레이 브레이크 이력 보여줘', '남은 일정 알려줘', '정보 저장소 열어줘', '주유 탭 열어줘', '11/28 5만원 예시주유소 주유 넣어줘', '엔진오일 교환 8만원 오토큐 정비 등록', '엑셀 내보내줘', '콜로라도로 바꿔줘', '연비 어때?'];

  function openAgent() {
    $('#agentWrap').hidden = false;
    document.body.style.overflow = 'hidden';
    $('#agentEngine').textContent = AI.geminiKey() ? '로컬 + Gemini' : '오프라인 엔진';
    $('.apanel-sub').textContent = (DB.vehicle(S.vid) || {}).name + ' · 자료 조회 및 일정 관리';
    if (!S.agentChat.length) {
      S.agentChat.push({
        role: 'a',
        text: '차량 자료를 찾아 답하고, 완료한 일정은 앱에 바로 기록합니다. 실제 결제는 하지 않습니다.\n\n예) "콜로라도 환경개선부담금 납부했어"\n예) "저장소에 어떤 자료가 있어?"\n예) "주유 탭 열어줘"\n예) "11/28 5만원 예시주유소 주유 넣어줘"\n예) "엔진오일 교환 8만원 오토큐 정비 등록"\n예) "엑셀 내보내줘" · "설명서에서 공기압 찾아줘"' + (AI.geminiKey() ? '\n\n확실한 명령은 폰 안에서 즉시 처리하고, 애매한 말만 Gemini가 이해합니다. Gemini가 처리한 표현은 학습해 둡니다.' : '\n\n지금은 오프라인 엔진으로 동작합니다. 설정에서 Gemini 키를 넣으면 애매한 말도 이해하고, 배운 표현은 다음부터 스스로 처리합니다.')
      });
    }
    renderAgentLog();
    setTimeout(() => { const el = $('#agentInput'); if (el) el.focus(); }, 120);
  }
  function closeAgent() {
    $('#agentWrap').hidden = true;
    if ($('#sheet').hidden) document.body.style.overflow = '';
  }

  function renderAgentLog() {
    const log = $('#agentLog');
    if (!log) return;
    log.innerHTML = S.agentChat.map(m => {
      if (m.role === 'q') return `<div class="msg q">${esc(m.text)}</div>`;
      if (m.card) return `<div class="msg a" style="width:100%;max-width:100%">${agentCardHTML(m.card)}</div>`;
      const badge = m.source === 'gemini'
        ? '<span class="pill" style="background:#f0eafe;color:#6a3fd4">✨ Gemini</span>'
        : m.learned ? '<span class="pill g">학습 패턴</span>' : '';
      const refs = referencesHTML(m, 'agent');
      return `<div class="msg a">${badge ? `<div class="mref" style="margin:0 0 5px">${badge}</div>` : ''}${esc(m.text)}${refs ? `<div class="mref">${refs}</div>` : ''}</div>`;
    }).join('');
    log.scrollTop = log.scrollHeight;
    $('#agentSuggest').innerHTML = AGENT_SUGGEST.map(c => `<button data-act="agask" data-q="${esc(c)}">${esc(c)}</button>`).join('');
  }

  function agentCardHTML(card) {
    const a = card.action;
    const v = DB.vehicle(a.vehicleId || S.vid) || { name: '-' };
    let title = '', lines = [];
    if (a.do === 'add_fuel') {
      title = '⛽ 주유 기록 등록';
      lines = [
        fmtDate(a.date) + ' · ' + esc(v.name),
        esc(a.station || '주유소 미입력'),
        won(a.amount) + (a.liters ? ' · ' + r1(a.liters) + 'L' : '') + (a.unitPrice ? ' · ' + num(a.unitPrice) + '원/L' : '') + (a.odometer != null ? ' · ' + num(a.odometer) + 'km' + (a.odometerEstimated ? ' (추정 · 거리 알림 제외)' : '') : '')
      ];
    } else if (a.do === 'add_maint') {
      title = '🔧 정비 기록 등록';
      lines = [
        fmtDate(a.date) + ' · ' + esc(v.name),
        esc(a.item || '정비') + (a.shop ? ' · ' + esc(a.shop) : ''),
        (a.total ? won(a.total) : '금액 미입력') + (a.odometer != null ? ' · ' + num(a.odometer) + 'km' + (a.odometerEstimated ? ' (추정 · 거리 알림 제외)' : '') : '')
      ];
    }
    const body = lines.filter(Boolean).join('\n');
    if (card.status === 'done') {
      return `<div class="acard done"><div class="at">${title}</div><div class="al">${body}</div><div class="al" style="margin-top:5px;color:#0b7a58;font-weight:800">✅ 등록했습니다</div></div>`;
    }
    if (card.status === 'canceled') {
      return `<div class="acard canceled"><div class="at">${title}</div><div class="al">${body}</div><div class="al" style="margin-top:5px">취소했습니다</div></div>`;
    }
    return `<div class="acard"><div class="at">${title}</div><div class="al">${body}</div>
      ${a.do === 'add_fuel' ? `<label class="field"><span>채움 상태</span><select id="fill_${esc(card.id)}">${fillOptions(a.fillType)}</select></label>` : ''}
      ${a.do === 'add_maint' ? `<label class="field"><span>실제 작업</span><select id="service_${esc(card.id)}">${serviceUI.actionOptions(window.SERVICE.actionOf(a))}</select></label>` : ''}
      <div class="abtns"><button class="mini" data-act="agent-no" data-id="${card.id}">취소</button><button class="mini" style="background:#2b57e6;border-color:#2b57e6;color:#fff" data-act="agent-ok" data-id="${card.id}">등록</button></div></div>`;
  }

  async function sendAgent(q) {
    q = String(q || '').trim();
    if (!q) return;
    const thread = S.agentChat, ctx = agentContext(thread);
    const msg = { role: 'a', text: '⏳ 처리 중…' };
    thread.push({ role: 'q', text: q }, msg);
    renderAgentLog();
    let r;
    try { r = await window.AGENT.handle(q, ctx); }
    catch (e) { r = { say: '처리에 실패했습니다: ' + e.message, actions: [] }; }
    if (r.changed) renderAll();
    if (thread !== S.agentChat) return;
    Object.assign(msg, { text: r.say, refs: r.refs, docRefs: r.docRefs, focus: r.focus, bookLink: r.bookLink, source: r.source,
      learned: r.learned, canGemini: r.source === 'local' && r.docRefs && r.docRefs.length && !r.changed,
      vehicleId: r.vehicleId || ctx.vehicleId, q });
    const writes = [];
    (r.actions || []).forEach(a => { if (window.AGENT.isWrite(a)) writes.push(a); else runAgentAction(a); });
    writes.forEach(a => {
      const card = { id: C.uid('ag'), action: a, status: 'pending' };
      S.agentPending[card.id] = card;
      S.agentChat.push({ role: 'a', card });
    });
    renderAgentLog();
  }

  function runAgentAction(a) {
    switch (a.do) {
      case 'navigate':
        S.tab = a.tab; renderAll(); closeAgent();
        showToast(window.AGENT.TABS[a.tab] + ' 화면으로 이동했습니다');
        break;
      case 'select_vehicle': {
        const v = DB.vehicle(a.vehicleId);
        selectVehicle(a.vehicleId);
        closeAgent();
        showToast((v ? v.name : '차량') + '로 전환했습니다');
        break;
      }
      case 'export_xlsx': doExportXlsx(); break;
      case 'export_json': doExportJson(); break;
      case 'open_library': closeAgent(); libraryUI.open(a.vehicleId); break;
      case 'open_quick': closeAgent(); openQuickInput(); break;
      case 'search_manual':
        S.tab = 'manual'; S.query = a.query; renderAll();
        closeAgent();
        showToast('설명서에서 "' + a.query + '" 검색');
        break;
      default: break;
    }
  }

  function confirmAgentAction(id) {
    const card = S.agentPending[id];
    if (!card || card.status !== 'pending') return;
    const a = card.action;
    if (a.do === 'add_fuel') {
      const r = {
        vehicleId: a.vehicleId || S.vid, date: a.date || C.todayISO(), odometer: a.odometer ?? null,
        station: a.station || '', fillType: ($('#fill_' + id) || {}).value || a.fillType, odometerEstimated: !!a.odometerEstimated, unitPrice: a.unitPrice || null, liters: a.liters || null,
        amount: a.amount || null, note: a.note || ''
      };
      if (!fuelReady(r)) return;
      if (!r.liters && r.unitPrice) r.liters = Math.round((r.amount / r.unitPrice) * 1000) / 1000;
      if (!r.unitPrice && r.liters) r.unitPrice = Math.round(r.amount / r.liters);
      DB.addFuel(r);
      showToast('주유 등록 · ' + won(r.amount), 'ok');
    } else if (a.do === 'add_maint') {
      const r = {
        vehicleId: a.vehicleId || S.vid, date: a.date || C.todayISO(), item: a.item || '정비',
        itemKey: a.itemKey || null, serviceAction: ($('#service_' + id) || {}).value || '', odometer: a.odometer ?? null, odometerEstimated: !!a.odometerEstimated, shop: a.shop || '',
        parts: a.parts || null, labor: a.labor || null, vat: null, total: a.total || null,
        warrantyUntil: null, nextKm: null, note: a.note || ''
      };
      if (!maintReady(r)) return;
      DB.addMaint(r);
      showToast('정비 등록 · ' + (a.total ? won(a.total) : (a.item || '')), 'ok');
    }
    card.status = 'done';
    renderAll();
    renderAgentLog();
  }

  function cancelAgentAction(id) {
    const card = S.agentPending[id];
    if (card && card.status === 'pending') { card.status = 'canceled'; renderAgentLog(); }
  }

  /* ================= 기타 ================= */
  let toastTimer;
  function showToast(msg, type) {
    const el = $('#toast');
    el.textContent = msg;
    el.className = 'toast' + (type ? ' ' + type : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
  }

  // JSON 복원
  document.addEventListener('change', e => {
    if (e.target.id === 'mf_precision') {
      const input = $('#mf_nextdate'), prev = input.value; input.type = e.target.value;
      input.value = e.target.value === 'month' ? prev.slice(0, 7) : ''; // 월만 알 때 1일을 확정일로 만들지 않는다.
    }
    if (e.target.id.startsWith('fill_ag_')) { const card = S.agentPending[e.target.id.slice(5)]; if (card) card.action.fillType = B.fillType(e.target.value); }
    if (e.target.id === 'fileImport') {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const obj = JSON.parse(reader.result);
          DB.importJSON(obj).then(() => {
            S.vid = DB.settings().activeVehicle || DB.vehicles()[0].id;
            resetChats();
            renderAll();
            showToast('백업을 복원했습니다 · 차량 ' + DB.vehicles().length + '대', 'ok');
          }).catch(err => showToast('복원 실패: ' + err.message, 'err'));
        } catch (err) {
          showToast('복원 실패: ' + err.message, 'err');
        }
      };
      reader.readAsText(f);
    }
  });

  // 노출 (테스트용)
  window.APP = { S, renderAll, ask, openQuickInput, analyzeQuick, saveQuickDraft, runQuickOCR, doExportXlsx, selectVehicle, openAgent, closeAgent, sendAgent, boot };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
