/* 설명서 주기, 차량 전체 도래 알림. 기기 알림은 명시적으로 켠 뒤에만 요청한다. */
(function (global) {
  'use strict';
  const D = global.SERVICE, DB = global.DB, C = global.CORE, $ = C.$, esc = C.esc;
  const car = vid => DB.vehicles().find(v => v.id === vid);
  const numField = sel => $(sel).value === '' ? null : Number($(sel).value);
  const btn = (act, text, vid = '', id = '') => `<button class="mini" data-act="svc-${act}" data-vid="${esc(vid)}" data-id="${esc(id)}">${esc(text)}</button>`;
  const options = (obj, chosen, label) => Object.entries(obj).map(([k, v]) => `<option value="${esc(k)}"${k === chosen ? ' selected' : ''}>${esc(label(v))}</option>`).join('');
  const profileOptions = chosen => '<option value="">일치하는 설명서 없음 · 직접 등록</option>' + options(D.profiles, chosen, v => v.label);
  const actionOptions = chosen => '<option value="">기타 / 작업 미확인</option>' + options(D.actions, chosen, v => v);
  const origin = r => r.origin === 'order' ? '정비 기록 권장' : r.origin === 'userManual' ? '사용자 확인 설명서' : '차량 설명서';
  const title = r => r.label + (r.label.endsWith(r.actionLabel) ? '' : ' ' + r.actionLabel);
  const why = r => [r.reasons.join('·'), D.targets(r), ...r.needs].filter(Boolean).join(' · ');
  const rowId = r => 'service-' + r.vehicleId + '-' + r.id;
  const calendarReady = r => r.nextDate && !r.daily && !r.monthOnly && r.nextDate >= C.todayISO();
  const calendarEntry = (v, row) => ({ v, r: { id: 'service:' + row.id, vehicleId: v.id, title: title(row) + ' (날짜 기준 · 거리/계기판 선도래 가능)', due: row.nextDate } });
  const fleetCalendar = (all = D.fleetRows()) => all.filter(calendarReady).map(r => calendarEntry(car(r.vehicleId), r));
  function create({ openSheet, closeSheet, renderAll, openMaintForm, openVehicleForm, selectMaint, showToast, confirmDelete }) {
    const cancel = '<button class="btn ghost" data-close="1">닫기</button>';
    const submit = s => cancel + `<button class="btn primary" id="serviceSave">${esc(s)}</button>`;
    async function save(fn, text) {
      try { await fn(); closeSheet(); renderAll(); showToast(text, 'ok'); } catch (e) { showToast(e.message, 'err'); }
    }
    function ruleRow(r) {
      const pct = Math.max(0, Math.min(100, Math.round(100 * (r.progress || 0))));
      const vid = r.vehicleId, id = r.id, ready = D.reached(r);
      return `<details class="svc-row" id="${esc(rowId(r))}" data-key="${esc(id)}">
        <summary><span class="svc-line"><strong>${esc(r.icon)} ${esc(title(r))}</strong><span class="svc-status ${ready ? 'hit' : r.status === 'soon' ? 'near' : ''}">${esc(r.when && !r.daily ? r.when : D.statuses[r.status])}</span></span>
          <small>${r.origin === 'manual' ? '' : esc(origin(r)) + ' · '}${esc([r.origin !== 'order' && D.interval(r), why(r)].filter(Boolean).join(' · '))}</small></summary>
        <div class="svc-body"><p><b>${esc(origin(r))}</b> · ${esc(D.interval(r))}${r.first ? ' (최초)' : ''}</p>
          ${r.note ? `<p>${esc(r.note)}</p>` : ''}
          <p>근거: ${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.source)} ↗</a>` : esc(r.source)}</p>
          <p>기준 ${r.first ? '출고' : '작업'}: ${esc([r.lastDate, r.lastKm != null && C.num(r.lastKm) + 'km'].filter(Boolean).join(' · ') || '미확인')}${r.nextDate || r.nextKm != null ? '<br>다음: ' + esc(D.targets(r)) : ''}</p>
          ${r.progress != null ? `<div class="bar ${ready ? 'crit' : r.status === 'soon' ? 'warn' : ''}"><i style="width:${pct}%"></i></div>` : ''}
          <div class="svc-buttons">${btn('log', r.actionLabel + ' 기록', vid, id)}
          ${r.origin !== 'order' && !['condition','verify'].includes(r.status) && !r.daily ? btn('base', '기준일·거리 입력', vid, id) : ''}
          ${r.baseId && r.baseId !== 'base' ? btn('edit-log', '기준 정비 기록 수정', vid, id) : ''}
          ${r.when === '운행 전' ? btn('daily', r.daily ? '매일 운행 전 안내 끄기' : '매일 운행 전 안내 켜기', vid, id) : ''}
          ${r.monitor ? btn('signal', '오일 수명 표시 ' + (r.warning || r.reset ? '수정' : '입력'), vid, id) : ''}
          ${calendarReady(r) ? btn('calendar', '날짜 알림 .ics', vid, id) : ''}
          ${r.customId ? btn('edit', '주기 수정', vid, r.customId) : ''}</div></div></details>`;
    }
    function panel(v, rows) {
      const p = D.profiles[v.serviceProfile], mode = v.serviceMode === 'severe' ? '가혹' : '통상';
      const meter = D.latestReading(v, DB.getState().fuelLogs, DB.getState().maintLogs, C.todayISO());
      const stale = !meter || meter.stale || C.daysBetween(meter.date, C.todayISO()) > 120;
      const legacy = DB.schedules(v.id).filter(s => s.kind !== 'userManual');
      return `<div class="svc-head"><h2>설명서 점검·교체 주기</h2>${btn('center', '전체 차량 알림')}</div>
        <p><b>${esc(p ? p.label + ' · ' + mode + ' 조건' : '설명서 미지정')}</b><br>거리와 기간 중 먼저 도래한 기준으로 알립니다. 이력이 비어 있으면 항목을 열어 마지막 작업일 또는 계기판 km를 입력하세요.</p>
        <p>${meter ? '마지막 실측 ' + C.num(meter.odometer) + 'km · ' + esc(meter.date) : '실측 거리 없음'}${stale ? ' · 계기판 갱신 필요' : ''}</p>
        <p class="svc-help">${esc(p ? (v.serviceProfile === 'ray' ? '2013형 공개 사본에서 식별한 항목만 반영했습니다.' : '국내 차종별 게시본 기준입니다. 보유 차량의 연식별 인쇄판과 다를 수 있습니다.') : '')}</p>
        <div class="svc-buttons">${p ? btn('mode', '운행 조건 변경', v.id) : ''}${btn('edit', '＋ 내 설명서 주기', v.id)}${btn('car', '차량·계기판 수정', v.id)}</div>
        <div class="svc-list">${rows.length ? rows.map(ruleRow).join('') : '<p>이 차량의 연식·사양과 일치하는 설명서를 선택하거나, 보유 설명서에서 확인한 주기를 등록하세요.</p>'}</div>
        ${legacy.length ? `<details class="svc-legacy"><summary>이전 앱 참고 주기 (${legacy.length}개 · 알림 제외)</summary><p>일반 권장값과 확인되지 않은 기준 기록입니다. 보유 설명서와 대조한 뒤 위에서 등록하세요.</p>${legacy.map(s => `<p>${esc(global.SEED.CONSUMABLES[s.item]?.label || s.item)} · ${esc(D.interval(s))} · 이전 기준 ${esc(s.lastDate || '날짜 미상')} / ${s.lastKm == null ? '거리 미상' : C.num(s.lastKm) + 'km'}</p>`).join('')}</details>` : ''}
        <p class="svc-help">직접 확인된 항목만 탑재했습니다. 보유한 연식·사양의 설명서가 우선이며, 점검 알림은 교체 판정이 아닙니다.</p>`;
    }
    function center(all = D.fleetRows()) {
      const due = D.fleetDue(all), dates = fleetCalendar(all);
      const enabled = DB.settings().serviceNotifications && global.Notification?.permission === 'granted';
      openSheet('전체 차량 정비 알림', `<div id="serviceCenter"><p>거리 또는 기간이 도래한 항목 <b>${due.length}건</b></p>${DB.vehicles().map(v => {
        const list = due.filter(r => r.vehicleId === v.id), own = all.filter(r => r.vehicleId === v.id);
        const missing = own.filter(r => r.needs.length && !D.reached(r)).length, verify = own.filter(r => r.unverified || r.kmUnverified).length;
        return `<section><h3>${esc(v.name)} · ${esc(v.plate)}　${btn('manage', '기준 관리', v.id)}</h3>${list.length ? list.map(r => `<p><b>${esc(title(r))}</b> · ${esc(D.statuses[r.status])}<br>${esc(why(r))}<br><small>${esc(origin(r))}</small> ${btn('go', '항목 보기', v.id, r.id)}</p>`).join('') : '<p>확인된 도래 항목 없음</p>'}${missing ? `<p class="svc-help">기준·실측 확인이 필요한 항목 ${missing}건 · 위의 기준 관리에서 입력하세요.</p>` : ''}${verify ? `<p class="svc-help">보유 설명서 대조 필요 ${verify}건 · 미확인 거리로 알리지 않습니다.</p>` : ''}</section>`;
      }).join('')}<p class="svc-help">앱을 열거나 돌아올 때, 날짜가 바뀌거나 기록을 바꿀 때 확인합니다. 앱 종료 중 푸시나 주행거리 자동 수신은 지원하지 않습니다. 날짜가 정해진 항목은 .ics를 캘린더에 가져와 알림을 받을 수 있습니다.</p>
      <p>${dates.length ? btn('fleet-calendar', '전체 차량 날짜 알림 ' + dates.length + '건 (.ics)') : '캘린더로 내보낼 오늘·미래의 확정 날짜가 없습니다.'}</p>
      ${btn('notify', enabled ? '기기 알림 끄기' : '기기 알림 켜기')} <small>${!('Notification' in global) ? '미지원 환경 · 앱 안 알림 사용' : Notification.permission === 'denied' ? '권한 차단됨 · 앱 안 알림 사용' : enabled ? '사용 중' : '선택 사항'}</small></div>`, cancel);
    }
    let alertHTML = '', notifying = false, pending = false;
    async function systemAlerts(due) {
      if (notifying) { pending = true; return; }
      if (!DB.settings().serviceNotifications || global.Notification?.permission !== 'granted') return;
      const seen = Array.isArray(DB.settings().serviceNotified) ? DB.settings().serviceNotified : [];
      const cycles = due.map(r => r.cycle), fresh = due.filter(r => !seen.includes(r.cycle));
      if (!fresh.length && seen.length === cycles.length) return;
      notifying = true;
      try {
        if (fresh.length) {
          const first = fresh[0], name = car(first.vehicleId).name + ' · ' + title(first);
          const reg = await navigator.serviceWorker?.getRegistration();
          const options = { body: name + ' — ' + first.reasons.join('·') + ' 도래' + (fresh.length > 1 ? ' 외 ' + (fresh.length - 1) + '건' : ''), tag: 'service-due', data: { kind: 'service-due' } };
          if (reg?.active) await reg.showNotification('차계부 정비 알림', options);
          else { const n = new Notification('차계부 정비 알림', options); n.onclick = () => { global.focus(); center(); n.close(); }; }
        }
        DB.setSetting('serviceNotified', cycles); await DB.flush();
      } catch (_) { showToast('기기 알림을 전달하지 못했습니다. 앱 안에서 도래 항목을 확인하세요.'); }
      finally { notifying = false; if (pending) { pending = false; systemAlerts(D.fleetDue()); } }
    }
    function refresh() {
      const all = D.fleetRows(), due = D.fleetDue(all), el = $('#serviceAlert'), first = due[0];
      const bell = $('#serviceBell'), badge = bell.querySelector('b');
      const guide = $('#serviceGuide'), missing = all.filter(r => r.needs.length).length;
      guide.hidden = !!due.length || !missing;
      if (!guide.hidden) guide.textContent = '정비 기준·실측 확인 필요 ' + missing + '건 · 기준 입력 ›';
      badge.hidden = !due.length; badge.textContent = due.length; bell.setAttribute('aria-label', '전체 차량 정비 알림 ' + due.length + '건');
      const html = first ? `<button data-act="svc-center"><span>🔔 <b>정비 알림 ${due.length}건</b> · 전체 차량</span><strong>${esc(car(first.vehicleId).name)} · ${esc(title(first))}${due.length > 1 ? ' 외 ' + (due.length - 1) + '건' : ''}</strong><small>${esc(why(first))}　›</small></button>` : '';
      if (alertHTML !== html) { el.innerHTML = alertHTML = html; el.hidden = !html; }
      if ($('#serviceCenter') && !$('#sheet').hidden) center(all);
      systemAlerts(due);
    }
    function baseForm(v, r) {
      const b = v.serviceBases?.[D.key(r.item, r.action)];
      openSheet('알림 기준 입력', `<p><b>${esc(v.name)} · ${esc(title(r))}</b></p><p>마지막으로 실제 작업한 날짜·거리만 적어 주세요. 하나만 알아도 해당 기준으로 알립니다. 정비 이력이나 지출은 추가하지 않습니다.</p>
        <div class="form-grid"><label class="field"><span>기준 종류</span><select id="svcKind"><option value="last">마지막 작업</option><option value="first" ${b?.first ? 'selected' : ''}>최초 작업 전 · 출고 기준</option></select></label>
        <label class="field"><span>작업일 / 출고일</span><input id="svcDate" type="date" max="${C.todayISO()}" value="${esc(b ? b.date : r.lastDate)}"></label>
        <label class="field"><span>당시 계기판 (km)</span><input id="svcKm" type="number" min="0" step="1" value="${esc(b ? b.km : r.lastKm)}"></label></div>
        <p class="svc-help">같은 날이나 더 최근의 실제 정비 기록이 우선합니다. 그 기록의 누락·오기는 ‘기준 정비 기록 수정’에서 고치세요. 출고 기준은 이 항목을 아직 실시하지 않았음을 확인한 경우에만 사용하세요.</p>${b ? btn('clear-base', '입력한 기준 지우기', v.id, r.id) : ''}`, submit('기준 저장'), () => {
        $('#serviceSave').onclick = () => save(() => DB.saveServiceBase(v.id, r.id, { km: numField('#svcKm'), date: $('#svcDate').value, first: $('#svcKind').value === 'first' }), '알림 기준을 저장했습니다');
      });
    }
    function editRule(v, id) {
      const s = id && DB.schedules(v.id).find(s => s.id === id && s.kind === 'userManual'); if (id && !s) return;
      openSheet('내 설명서 주기', `<p><b>${esc(v.name)} · ${esc(v.plate)}</b><br>보유 설명서에서 직접 확인한 주기입니다. 같은 항목·작업의 제조사 주기를 끄지 않고, 별도 근거로 함께 알립니다.</p>
        <div class="form-grid"><label class="field"><span>항목</span><select id="svcItem">${options(global.SEED.CONSUMABLES, s?.item, v => v.label)}</select></label>
        <label class="field"><span>작업</span><select id="svcAction">${options(D.actions, s?.action, v => v)}</select></label>
        <label class="field"><span>거리 주기 (km)</span><input type="number" min="1" id="svcKm" value="${esc(s?.km)}"></label><label class="field"><span>기간 주기 (개월)</span><input type="number" min="1" id="svcMonths" value="${esc(s?.months)}"></label>
        <details class="field full" ${s?.firstKm || s?.firstMonths ? 'open' : ''}><summary>최초 주기가 다를 때 (선택)</summary><p>최초 작업 전 · 출고 기준을 선택할 때만 사용합니다. 빈 축은 반복 주기를 따릅니다.</p>
        <label class="field"><span>최초 거리 (km)</span><input type="number" min="1" id="svcFirstKm" value="${esc(s?.firstKm)}"></label><label class="field"><span>최초 기간 (개월)</span><input type="number" min="1" id="svcFirstMonths" value="${esc(s?.firstMonths)}"></label></details>
        <label class="field full"><span>설명서 연식·조건·쪽 (필수)</span><input id="svcSource" maxlength="140" value="${esc(s?.source)}" placeholder="예: 보유 차량 설명서, 통상 조건, 7-11쪽"></label></div>
        ${s ? btn('remove', '내 주기 삭제', v.id, s.id) : ''}`, submit('주기 저장'), () => {
        $('#serviceSave').onclick = () => save(() => DB.saveServiceRule(v.id, { item: $('#svcItem').value, action: $('#svcAction').value, km: numField('#svcKm'), months: numField('#svcMonths'), firstKm: numField('#svcFirstKm'), firstMonths: numField('#svcFirstMonths'), source: $('#svcSource').value }, id), '이 차량의 주기를 저장했습니다');
      });
    }
    function signalForm(v, r) {
      const recorded = r.warning || r.reset;
      openSheet('오일 수명 표시', `<p>${esc(v.name)} 계기판에서 직접 확인한 경우만 입력하세요. 오일 압력 경고등과는 다릅니다.</p>
        <div class="form-grid"><label class="field full"><span>확인한 상태</span><select id="svcSignal"><option value="warning">엔진오일 교환 메시지</option><option value="reset" ${r.reset ? 'selected' : ''}>교환하지 않고 실수로 수명을 리셋함</option></select></label>
        <label class="field"><span>확인일</span><input type="date" id="svcDate" max="${C.todayISO()}" value="${esc(recorded ? v.oilWarning.date : C.todayISO())}"></label>
        <label class="field"><span>교환 메시지 당시 km (선택)</span><input id="svcKm" type="number" min="0" step="1" value="${esc(recorded ? v.oilWarning.km : '')}"></label></div>
        <p>메시지는 표시 후 1,000km 이내 교환, 실수 리셋은 마지막 실제 오일 교환 후 5,000km 기준입니다. 둘 다 연 1회 기준을 연장하지 않습니다.</p>
        ${recorded ? btn('clear-signal', '잘못 입력한 표시 지우기', v.id, r.id) : ''}`, submit('표시 저장'), () => {
        const sync = () => { $('#svcKm').disabled = $('#svcSignal').value === 'reset'; }; $('#svcSignal').onchange = sync; sync();
        $('#serviceSave').onclick = () => save(() => DB.setOilWarning(v.id, { date: $('#svcDate').value, km: numField('#svcKm'), type: $('#svcSignal').value }), '계기판 표시를 반영했습니다');
      });
    }
    async function handle(t) {
      const { act, vid, id } = t.dataset;
      if (act === 'svc-center') return center();
      if (act === 'svc-fleet-calendar') {
        const entries = fleetCalendar(); if (!entries.length) return center();
        global.NOTICE.downloadCalendars(entries, [7, 1, 0], '차량별-정비알림-' + C.todayISO() + '.ics');
        showToast('캘린더에 가져오세요. 날짜 변경·완료는 자동 동기화되지 않습니다.'); return;
      }
      if (act === 'svc-notify') {
        if (DB.settings().serviceNotifications && global.Notification?.permission === 'granted') DB.setSetting('serviceNotifications', false);
        else {
          try { if (!global.Notification || await Notification.requestPermission() !== 'granted') return showToast('기기 알림을 사용할 수 없습니다. 앱 안 알림은 계속 표시합니다.'); }
          catch (_) { return showToast('이 환경은 기기 알림을 지원하지 않습니다.'); }
          DB.setSetting('serviceNotified', []); DB.setSetting('serviceNotifications', true);
        }
        refresh(); return;
      }
      const v = car(vid); if (!v) return;
      if (act === 'svc-manage') { closeSheet(); selectMaint(vid); return; }
      if (act === 'svc-car') return openVehicleForm(v);
      if (act === 'svc-mode') {
        openSheet('운행 조건', `<p>${esc(v.name)} · 보유 설명서의 정의에 맞춰 선택하세요. 잦은 단거리·정체·먼지·견인 등은 차량과 항목에 따라 가혹 조건이 될 수 있습니다.</p>
          <label class="field"><span>적용 조건</span><select id="svcMode"><option value="normal">통상</option><option value="severe" ${v.serviceMode === 'severe' ? 'selected' : ''}>가혹</option></select></label>`, submit('적용'), () => {
          $('#serviceSave').onclick = () => { DB.updateVehicle(vid, { serviceMode: $('#svcMode').value }); closeSheet(); renderAll(); };
        }); return;
      }
      if (act === 'svc-edit') return editRule(v, id);
      if (act === 'svc-remove') return confirmDelete('이 차량의 사용자 주기를 삭제할까요?', () => save(() => DB.saveServiceRule(vid, null, id), '주기를 삭제했습니다'));
      const r = D.rows(vid).find(r => r.id === id); if (!r) return;
      if (act === 'svc-go') { closeSheet(); selectMaint(vid); const el = document.getElementById(rowId(r)); if (el) { el.open = true; el.scrollIntoView({ block: 'center' }); } }
      if (act === 'svc-edit-log') { const m = DB.maintLogs(vid).find(m => m.id === r.baseId); if (m) { selectMaint(vid); openMaintForm(m); } }
      if (act === 'svc-log') { selectMaint(vid); openMaintForm({ vehicleId: vid, itemKey: r.item, serviceAction: r.action, item: title(r) }); }
      if (act === 'svc-daily' && r.when === '운행 전') { DB.updateVehicle(vid, { dailyServiceAlert: !r.daily }); renderAll(); }
      if (act === 'svc-base') baseForm(v, r);
      if (act === 'svc-clear-base') await save(() => DB.saveServiceBase(vid, id, null), '입력 기준을 지웠습니다');
      if (act === 'svc-signal') signalForm(v, r);
      if (act === 'svc-clear-signal') await save(() => DB.setOilWarning(vid, null), '표시 기록을 지웠습니다');
      if (act === 'svc-calendar' && calendarReady(r)) {
        global.NOTICE.downloadCalendar(v, calendarEntry(v, r).r, [7, 1, 0]);
        showToast('캘린더에 가져오세요. 정비 후 변경되는 날짜는 자동 동기화되지 않습니다.');
      }
    }
    return { panel, center, refresh, handle, profileOptions, actionOptions };
  }
  global.createServiceUI = create;
})(typeof window !== 'undefined' ? window : globalThis);
