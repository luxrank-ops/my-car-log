/* db.js — 폰 로컬 저장소 (IndexedDB → localStorage 폴백). 서버 없음 */
(function (global) {
  'use strict';

  const DB_NAME = 'car-log-pwa';
  const STORE = 'kv';
  const KEY = 'state';
  const LS_KEY = 'car-log-pwa-state';
  const SCHEMA = 6;
  const B = global.BOOK, C = global.CORE;

  const D = global.SERVICE;

  let dbPromise = null;
  let state = null;
  let persistTimer = null;
  let mode = 'idb';

  function openIDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!global.indexedDB) { reject(new Error('no-indexeddb')); return; }
      let req;
      try { req = global.indexedDB.open(DB_NAME, 1); } catch (e) { reject(e); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('idb-open-failed'));
      req.onblocked = () => reject(new Error('idb-blocked'));
    }).catch(err => { mode = 'local'; throw err; });
    return dbPromise;
  }

  function idbGet(key) {
    return openIDB().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const r = tx.objectStore(STORE).get(key);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    }));
  }

  function idbSet(key, val) {
    return openIDB().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(val, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('idb-abort'));
    }));
  }

  function lsGet() {
    try { const raw = global.localStorage.getItem(LS_KEY); return raw ? JSON.parse(raw) : null; }
    catch (e) { return null; }
  }
  function lsSet(val) {
    try { global.localStorage.setItem(LS_KEY, JSON.stringify(val)); return true; }
    catch (e) { return false; }
  }

  function ensureShape(s) {
    const base = global.SEED.build();
    if (!s || typeof s !== 'object') s = base;
    ['vehicles', 'fuelLogs', 'maintLogs', 'schedules', 'reminders'].forEach(k => {
      if (!Array.isArray(s[k])) s[k] = base[k];
    });
    s.settings = Object.assign({}, base.settings, s.settings || {});
    if (!s.vehicles.some(v => v.id === s.settings.activeVehicle)) s.settings.activeVehicle = (s.vehicles[0] || {}).id;
    if (s.documents == null) s.documents = []; // v3 백업·기존 설치에는 저장소가 없다
    if (!Array.isArray(s.documents) || s.documents.some(d => !d || !d.id ||
        !s.vehicles.some(v => v.id === d.vehicleId) || !validDocument(d))) throw new Error('차량 자료 형식이 올바르지 않습니다.');
    if (s.expenses == null) s.expenses = []; // 기존 완료 표시·증권 보험료는 실제 지출로 소급하지 않는다.
    const seen = new Set(), sources = new Set();
    if (!Array.isArray(s.expenses) || s.expenses.some(e => {
      if (!e || !e.id || seen.has(e.id) || !validExpense(e, s)) return true;
      seen.add(e.id);
      if (!e.reminderId) return false;
      const key = JSON.stringify([e.sourceVehicleId, e.reminderId]);
      if (sources.has(key)) return true;
      sources.add(key); return false;
    })) throw new Error('지출 또는 납부 연결 형식이 올바르지 않습니다.');
    // v5의 schedules.last*는 마지막으로 *입력한* 기록의 사본일 수 있다.
    // 원본은 보존하되 제조사 기준이나 확인된 작업 이력으로 자동 승격하지 않는다.
    for (const v of s.vehicles) {
      if (v.serviceProfile === undefined) {
        const seed = global.SEED.VEHICLES.find(x => x.id === v.id && x.fullName === v.fullName && x.engine === v.engine && x.year === v.year && x.transmission === v.transmission && x.drive === v.drive);
        v.serviceProfile = seed ? seed.serviceProfile : '';
      }
      if (v.serviceProfile && !Object.hasOwn(D.profiles, v.serviceProfile)) throw Error('차량 설명서 종류를 확인해 주세요.');
      if (v.serviceBases && Object.entries(v.serviceBases).some(([k, b]) => !validBase(k, b))) throw Error('정비 기준 기록 형식이 올바르지 않습니다.');
      if (v.oilWarning && !validSignal(v.oilWarning)) throw Error('계기판 기록 형식이 올바르지 않습니다.');
    }
    const userRules = new Set(), ruleIds = new Set();
    for (const r of s.schedules.filter(r => r.kind === 'userManual')) {
      const id = JSON.stringify([r.vehicleId, r.item, r.action]);
      if (!s.vehicles.some(v => v.id === r.vehicleId) || typeof r.id !== 'string' || !r.id || ruleIds.has(r.id) || !D.validRule(r) || userRules.has(id)) throw Error('차량별 사용자 정비 주기를 확인해 주세요.');
      userRules.add(id); ruleIds.add(r.id);
    }
    const ownerKey = r => JSON.stringify([r.vehicleId, r.id]);
    const otherIds = new Set(s.reminders.filter(r => !B.isAppointment(r)).map(ownerKey));
    for (const r of s.reminders.filter(B.isAppointment)) {
      if (!validAppointment(r) || typeof r.id !== 'string' || !r.id || r.id.startsWith('policy:') || !s.vehicles.some(v => v.id === r.vehicleId) ||
          otherIds.has(ownerKey(r))) throw Error('캘린더 일정 형식을 확인해 주세요.');
      otherIds.add(ownerKey(r));
    }
    s.fuelLogs.forEach(f => { f.fillType = B.fillType(f.fillType); });
    s.maintLogs.forEach(m => {
      if (m.id === 'm_ray_2610_3' && m.nextMonthOnly == null && m.nextDate === '2028-10-01' && /2028-10/.test(m.note)) m.nextMonthOnly = true;
      if (m.id === 'm_col_2511' && m.outOfPocket === undefined && /자기부담 50만원/.test(m.note)) m.outOfPocket = 500000;
    });
    // 이전 앱에서 삭제한 주유/정비 거리가 헤더에만 남았을 수도 있다. 원본에서 복원한다.
    s.vehicles.forEach(v => syncMeter(v, s));
    s.reminders.filter(B.isFollowUp).forEach(r => {
      if (!r.followUp) {
        // 구버전의 '확인 완료'는 수리 완료가 아니다. 이전 표시 시각은 보존한다.
        if (r.completedAt) { r.previousTaskCompletedAt = r.completedAt; r.completedAt = null; }
        r.followUp = { type: /무상수리/.test(r.title) ? 'service' : 'unknown', stage: 'check', checkedOn: '', result: '', bookedOn: '' };
      }
      r.kind = r.followUp.type === 'unknown' ? 'followup' : r.followUp.type;
      if (!validFollowUp(r.followUp)) throw new Error('리콜·무상수리 기록을 확인해 주세요.');
    });
    s.meta = Object.assign({ seeded: true, seededAt: global.CORE.nowStamp() }, s.meta, { schema: SCHEMA });
    return s;
  }

  async function init() {
    let saved = null;
    try {
      saved = await idbGet(KEY);
      mode = 'idb';
    } catch (e) {
      mode = 'local';
      saved = lsGet();
    }
    if (!saved) {
      // localStorage에만 있던 이전 데이터가 있으면 우선 사용
      const legacy = lsGet();
      if (legacy) saved = legacy;
    }
    state = ensureShape(saved);
    try {
      const lsKey = global.localStorage.getItem('car-log-gemini-key');
      const lsModel = global.localStorage.getItem('car-log-gemini-model');
      if (lsKey && !state.settings.geminiKey) state.settings.geminiKey = lsKey;
      if (lsModel && !state.settings.geminiModel) state.settings.geminiModel = lsModel;
    } catch (e) { /* noop */ }
    if (saved && !state.meta.seeded) state.meta.seeded = true;
    await persist();
    return state;
  }

  function persistNow() {
    const snapshot = state;
    // 이미 열린 DB의 쓰기 실패를 숨기고 localStorage로 바꾸면 다음 부팅 때 옛 DB를 읽게 된다.
    if (mode === 'idb') return idbSet(KEY, snapshot);
    if (!lsSet(snapshot)) return Promise.reject(new Error('저장 공간 또는 브라우저 저장 권한을 확인해 주세요.'));
    return Promise.resolve();
  }

  function persist() {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      persistNow().then(() => { if (typeof global.dispatchEvent === 'function') global.dispatchEvent(new Event('car-log-saved')); })
        .catch(() => global.dispatchEvent(new Event('car-log-storage-error')));
    }, 60);
    return Promise.resolve();
  }

  function flush() {
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    return persistNow();
  }

  function getState() { return state; }

  function vehicles() { return state.vehicles; }
  function vehicle(id) { return state.vehicles.find(v => v.id === id) || state.vehicles[0]; }
  function fuelLogs(vehicleId) {
    return global.CORE.sortBy(state.fuelLogs.filter(f => !vehicleId || f.vehicleId === vehicleId), f => f.date, 'asc');
  }
  function maintLogs(vehicleId) {
    return global.CORE.sortBy(state.maintLogs.filter(m => !vehicleId || m.vehicleId === vehicleId), m => m.date, 'desc');
  }
  function schedules(vehicleId) {
    return state.schedules.filter(s => !vehicleId || s.vehicleId === vehicleId);
  }
  function reminders(vehicleId) {
    return state.reminders.filter(r => !vehicleId || r.vehicleId === vehicleId);
  }
  function linkableReminders(vehicleId) {
    requireVehicle(vehicleId);
    const rows = reminders(vehicleId), policy = B.policyDeadline(vehicle(vehicleId));
    return policy && !rows.some(r => B.matchesPolicy(r, policy)) ? [...rows, { ...policy, virtual: true }] : rows;
  }
  // 자료와 완료 처리는 반드시 (차량 ID, 항목 ID) 쌍으로 접근한다.
  function documents(vehicleId) { return state.documents.filter(d => d.vehicleId === vehicleId).reverse(); }
  function requireVehicle(id) {
    if (!state.vehicles.some(v => v.id === id)) throw new Error('대상 차량을 찾지 못했습니다.');
  }
  function validDocument(d) {
    const L = global.LIBRARY;
    return typeof d.title === 'string' && d.title.trim() && d.title.length <= L.MAX_TITLE &&
      typeof d.text === 'string' && d.text.trim() && d.text.length <= L.MAX_TEXT && (!d.file || L.validFile(d.file));
  }

  // 이 변경들은 저장이 실제 끝난 후에만 성공을 알리고, 용량 초과 등 실패 시 되돌린다.
  async function storeChanges(...edits) {
    const undo = edits.map(([list, prev, next]) => {
      const index = prev ? list.indexOf(prev) : list.length;
      list.splice(index, prev ? 1 : 0, ...(next ? [next] : []));
      return () => {
        const at = next ? list.indexOf(next) : index;
        if (at >= 0) list.splice(at, next ? 1 : 0, ...(prev ? [prev] : []));
      };
    });
    try { await flush(); } catch (e) {
      undo.reverse().forEach(fn => fn());
      throw new Error('저장하지 못했습니다. 기기 저장 공간과 저장 권한을 확인해 주세요.');
    }
  }
  // 캘린더에 작성한 일정만 이 경로에서 편집한다. 보험·납부·정비 기준은 원본을 유지한다.
  function validAppointment(r) {
    return typeof r.title === 'string' && !!r.title.trim() && r.title.length <= 100 && B.validDate(r.due) &&
      (r.time == null || r.time === '' || B.validTime(r.time)) && (r.note == null || typeof r.note === 'string' && r.note.length <= 1000) &&
      (r.completedAt == null || typeof r.completedAt === 'string' && r.completedAt[10] === ' ' && B.validDate(r.completedAt.slice(0, 10)) && B.validTime(r.completedAt.slice(11)));
  }
  function appointment(vid, id) {
    requireVehicle(vid);
    const r = reminders(vid).find(r => r.id === id && B.isAppointment(r));
    if (!r) throw Error('이 차량에서 직접 만든 일정을 찾지 못했습니다.');
    return r;
  }
  async function saveAppointment(vid, input, id) {
    requireVehicle(vid);
    const prev = id ? appointment(vid, id) : null;
    if (prev?.completedAt) throw Error('완료한 일정은 되돌린 뒤 수정하세요.');
    const r = { ...prev, id: id || C.uid('cal'), kind: 'appointment', vehicleId: vid, title: String(input.title || '').trim(),
      due: input.due, time: input.time ?? '', note: String(input.note || '').trim() };
    if (!validAppointment(r)) throw Error('일정 이름(100자), 날짜, 시각과 메모(1,000자)를 확인하세요.');
    await storeChanges([state.reminders, prev, r]); return r;
  }
  async function removeAppointment(vid, id) {
    const prev = appointment(vid, id);
    const links = documents(vid).filter(d => d.reminderId === id).map(d => [state.documents, d, { ...d, reminderId: null }]);
    await storeChanges([state.reminders, prev, null], ...links);
  }
  async function saveDocument(vehicleId, input, id) {
    requireVehicle(vehicleId);
    const prev = id && state.documents.find(d => d.vehicleId === vehicleId && d.id === id);
    if (id && !prev) throw new Error('자료를 찾지 못했습니다.');
    const doc = { id: id || global.CORE.uid('doc'), vehicleId, title: input.title.trim(), text: input.text.trim(),
      file: input.file || null, reminderId: (prev && prev.reminderId) || null, updatedAt: global.CORE.nowStamp() };
    if (!validDocument(doc)) throw new Error('제목(100자 이내)과 AI가 참조할 본문(5만 자 이내)을 확인해 주세요.');
    await storeChanges([state.documents, prev, doc]);
    return doc;
  }
  async function removeDocument(vehicleId, id) {
    requireVehicle(vehicleId);
    const doc = state.documents.find(d => d.vehicleId === vehicleId && d.id === id);
    if (!doc) throw new Error('자료를 찾지 못했습니다.');
    const edits = [[state.documents, doc, null]];
    state.expenses.filter(e => evidenceOwner(e) === vehicleId && e.documentId === id).forEach(e => edits.push([state.expenses, e, { ...e, documentId: null }]));
    state.maintLogs.filter(m => m.vehicleId === vehicleId && m.statementId === id).forEach(m => edits.push([state.maintLogs, m, { ...m, statementId: null }]));
    await storeChanges(...edits);
  }
  // 고지서/메모를 기존 일정의 근거로 연결하거나, 확인한 기한으로 새 일정을 만든다.
  // 원본 삭제는 일정의 완료 이력을 지우지 않는다.
  async function linkDocument(vehicleId, docId, reminderId, draft) {
    requireVehicle(vehicleId);
    const doc = state.documents.find(d => d.vehicleId === vehicleId && d.id === docId);
    if (!doc) throw new Error('이 차량의 자료를 찾지 못했습니다.');
    const rows = reminders(vehicleId), edits = [];
    let reminder;
    if (reminderId) {
      reminder = linkableReminders(vehicleId).find(r => r.id === reminderId);
      if (reminder && reminder.virtual) {
        // 보험 정보에서 이미 보이던 만기. 자료를 연결할 때만 고유 일정으로 저장한다.
        reminder = B.policyDeadline(vehicle(vehicleId)); edits.push([state.reminders, null, reminder]);
      }
      if (!reminder) throw new Error('이 차량의 일정을 찾지 못했습니다.');
    }
    if (!reminderId || (draft && draft.updateExisting)) {
      const title = String(draft.title || '').trim(), due = draft.due, amount = draft.amount == null ? null : Number(draft.amount);
      if (!title || title.length > 100 || !B.validDate(due) || (amount != null && !B.validAmount(amount))) throw new Error('일정 이름·기한·금액을 확인해 주세요.');
      const fields = { title, due, amount, category: ['insurance', 'tax', 'other'].includes(draft.category) ? draft.category : (reminder && B.expenseCategory(reminder)) || (draft.kind === 'tax' ? 'tax' : 'other') };
      if (reminder) {
        if (reminder.completedAt || B.isFollowUp(reminder) || B.isAppointment(reminder) || reminder.source === 'policy') throw new Error('이 일정은 원래 화면에서 수정하고 여기서는 자료만 연결할 수 있습니다.');
        const next = { ...reminder, ...fields };
        edits.push([state.reminders, reminder, next]); reminder = next;
      } else {
        reminder = rows.find(r => !B.isAppointment(r) && r.title === title && r.due === due);
        if (!reminder) {
          reminder = { id: C.uid('r'), vehicleId, ...fields, kind: draft.kind === 'tax' ? 'tax' : 'task' };
          edits.push([state.reminders, null, reminder]);
        }
      }
    }
    edits.push([state.documents, doc, Object.assign({}, doc, { reminderId: reminder.id })]);
    await storeChanges(...edits);
    return reminder;
  }

  // 주유·정비는 원장 자체를 집계한다. 여기는 보험·세금·기타와 미배정 납부만 저장한다.
  const expenses = () => state.expenses.slice();
  const paymentFor = (vid, id) => state.expenses.find(e => e.sourceVehicleId === vid && e.reminderId === id);
  const evidenceOwner = e => e.sourceVehicleId || e.vehicleId;
  function validExpense(e, s) {
    const vehicleExists = id => s.vehicles.some(v => v.id === id);
    const source = e.reminderId && s.reminders.find(r => r.vehicleId === e.sourceVehicleId && r.id === e.reminderId && r.completedAt && B.payable(r));
    return typeof e.title === 'string' && e.title.trim() && e.title.length <= 100 && B.validDate(e.date) &&
      ['insurance', 'tax', 'other'].includes(e.category) && (!e.sourceVehicleId || source) && (!e.reminderId || source) &&
      (vehicleExists(e.vehicleId) || (source && e.vehicleId === null)) && (B.validAmount(e.amount) || (source && e.amount === null)) &&
      (!e.documentId || s.documents.some(d => d.vehicleId === evidenceOwner(e) && d.id === e.documentId));
  }
  async function setReminderDone(vehicleId, id, done, input = {}) {
    requireVehicle(vehicleId);
    const r = reminders(vehicleId).find(r => r.id === id);
    if (!r) throw new Error('이 차량의 일정을 찾지 못했습니다.');
    if (B.isFollowUp(r)) throw new Error('공식 조회와 수리 조치는 별개입니다. 후속 관리에서 상태를 선택해 주세요.');
    const prev = paymentFor(vehicleId, id);
    if (!!r.completedAt === done) return { reminder: r, changed: false, expense: prev };
    const next = { ...r, completedAt: done ? C.nowStamp() : null }, edits = [[state.reminders, r, next]];
    let expense;
    if (done && B.payable(r)) {
      const known = B.amountOf(r), date = input.date || C.todayISO();
      if (!B.validDate(date) || date > C.todayISO() || (input.amount != null && (!B.validAmount(input.amount) || (known && known !== input.amount)))) throw new Error('납부일과 금액을 확인해 주세요.');
      expense = { id: C.uid('e'), sourceVehicleId: vehicleId, reminderId: r.id, vehicleId: B.otherOwner(r) ? null : vehicleId,
        date, amount: known || input.amount || null, category: B.expenseCategory(r), title: r.title, documentId: null };
      edits.push([state.expenses, null, expense]);
    } else if (prev) edits.push([state.expenses, prev, null]);
    await storeChanges(...edits);
    return { reminder: next, changed: true, expense };
  }
  async function saveExpense(scope, input, id, receipt) {
    requireVehicle(scope); requireVehicle(input.vehicleId);
    const prev = id && state.expenses.find(e => e.id === id && evidenceOwner(e) === scope);
    if (id && !prev) throw new Error('이 차량의 지출 기록을 찾지 못했습니다.');
    const expense = { ...prev, id: id || C.uid('e'), vehicleId: input.vehicleId, title: String(input.title || '').trim(), category: input.category,
      amount: Number(input.amount), date: input.date, documentId: input.documentId || null };
    if (!B.validAmount(expense.amount) || expense.date > C.todayISO() || !validExpense(expense, state)) throw new Error('지출 차량·납부일·금액·증빙 자료를 확인해 주세요.');
    const edits = [];
    if (receipt) {
      const doc = { id: C.uid('doc'), vehicleId: evidenceOwner(expense), title: receipt.title, text: receipt.text,
        file: receipt.file || null, reminderId: expense.reminderId || null, updatedAt: C.nowStamp() };
      if (!validDocument(doc)) throw new Error('영수증 파일이나 본문을 확인해 주세요.');
      edits.push([state.documents, null, doc]); expense.documentId = doc.id;
    }
    edits.push([state.expenses, prev, expense]); await storeChanges(...edits); return expense;
  }
  async function assignPayment(scope, id, vehicleId) {
    requireVehicle(vehicleId);
    const e = state.expenses.find(e => e.sourceVehicleId === scope && e.id === id && e.reminderId);
    if (!e || e.vehicleId) throw new Error('이미 배정했거나 되돌린 납부입니다. 지출 내역을 확인해 주세요.');
    const next = { ...e, vehicleId }; await storeChanges([state.expenses, e, next]); return next;
  }
  async function removeExpense(scope, id) {
    const e = state.expenses.find(e => e.vehicleId === scope && e.id === id);
    if (!e || e.reminderId) throw new Error('납부 지출은 연결된 일정에서 되돌려 주세요.');
    await storeChanges([state.expenses, e, null]);
  }
  function validFollowUp(f) {
    return f && Object.hasOwn(B.stages, f.stage) && Object.hasOwn(B.types, f.type) && (!f.checkedOn || B.validDate(f.checkedOn)) &&
      (!f.bookedOn || B.validDate(f.bookedOn)) && typeof f.result === 'string' && f.result.length <= 1000 && (!f.result || !!f.checkedOn);
  }
  async function saveFollowUp(vehicleId, id, input) {
    requireVehicle(vehicleId);
    const prev = id && reminders(vehicleId).find(r => r.id === id && B.isFollowUp(r));
    if (id && !prev) throw new Error('이 차량의 후속 항목을 찾지 못했습니다.');
    const { type, stage, checkedOn, result, bookedOn } = input, followUp = { type, stage, checkedOn, result, bookedOn };
    const title = String(input.title || '').trim(), due = input.due || '';
    if (!title || title.length > 100 || !validFollowUp(followUp) || (due && !B.validDate(due)) || (checkedOn && checkedOn > C.todayISO())) throw new Error('항목 이름, 날짜와 조회 결과를 확인해 주세요.');
    const r = { ...prev, id: id || C.uid('r'), kind: type === 'unknown' ? 'followup' : type, vehicleId, title, due, followUp,
      completedAt: stage === 'done' ? (prev && prev.completedAt) || C.nowStamp() : null };
    await storeChanges([state.reminders, prev, r]); return r;
  }
  function settings() { return state.settings; }

  function setSetting(k, v) {
    state.settings[k] = v;
    // Gemini 키는 localStorage에도 보관(요청대로 '폰 로컬'), DB 초기화와 분리
    try {
      if (k === 'geminiKey') {
        if (v) global.localStorage.setItem('car-log-gemini-key', v);
        else global.localStorage.removeItem('car-log-gemini-key');
      }
      if (k === 'geminiModel' && v) global.localStorage.setItem('car-log-gemini-model', v);
    } catch (e) { /* 저장 불가 환경 무시 */ }
    persist();
  }

  // 헤더를 자동 갱신해도 마지막 독립 계기판 확인값은 잃지 않는다. 원본 수정·삭제 시 다시 계산한다.
  function syncMeter(v, s) {
    const base = D.directReading(v);
    const point = D.latestReading(v, s.fuelLogs, s.maintLogs, C.todayISO());
    if (!point && !/기록에서 갱신/.test(v.odometerSource || '')) return;
    const header = point || base;
    v.meterBase = point && /기록에서 갱신/.test(point.source) ? base : null;
    v.odometer = header?.odometer ?? null;
    v.odometerDate = header?.date || null;
    v.odometerSource = header?.source || '';
    v.odometerEstimated = !!header?.odometerEstimated;
    v.odometerStale = !!header?.stale;
  }
  const refreshMeter = id => syncMeter(vehicle(id), state);
  function addLog(collection, rec, prefix) {
    requireVehicle(rec.vehicleId);
    rec.id = rec.id || C.uid(prefix);
    state[collection].push(rec);
    refreshMeter(rec.vehicleId); persist(); return rec;
  }
  function updateLog(collection, id, patch) {
    const list = state[collection], i = list.findIndex(x => x.id === id);
    if (i < 0) return null;
    const old = list[i];
    if (patch.vehicleId && patch.vehicleId !== old.vehicleId) throw Error('다른 차량으로 기록을 옮길 수 없습니다.');
    list[i] = { ...old, ...patch, id, vehicleId: old.vehicleId };
    refreshMeter(old.vehicleId); persist(); return list[i];
  }
  function removeLog(collection, id) {
    const i = state[collection].findIndex(x => x.id === id); if (i < 0) return;
    const [old] = state[collection].splice(i, 1); refreshMeter(old.vehicleId); persist();
  }
  function addFuel(r) { r.fillType = B.fillType(r.fillType); return addLog('fuelLogs', r, 'f'); }
  function updateFuel(id, patch) { return updateLog('fuelLogs', id, patch.fillType === undefined ? patch : { ...patch, fillType: B.fillType(patch.fillType) }); }
  function removeFuel(id) { removeLog('fuelLogs', id); }
  function addMaint(r) { return addLog('maintLogs', r, 'm'); }
  function updateMaint(id, patch) { return updateLog('maintLogs', id, patch); }
  function removeMaint(id) { removeLog('maintLogs', id); }

  function validBase(k, b) {
    const [item, action] = k.split(':');
    return k === D.key(item, action) && Object.hasOwn(global.SEED.CONSUMABLES, item) && Object.hasOwn(D.actions, action) && b &&
      (!b.date || B.validDate(b.date)) && (b.km == null || D.kmValue(b.km) != null) && (b.date || b.km != null) && B.validDate(b.confirmedOn);
  }
  async function saveServiceBase(vid, id, input) {
    requireVehicle(vid);
    const v = vehicle(vid), bases = { ...v.serviceBases }, r = D.ruleList(v, schedules(vid)).find(r => r.id === id);
    if (!r) throw Error('이 차량의 정비 기준을 찾지 못했습니다.');
    const k = D.key(r.item, r.action);
    if (input) {
      const b = { date: input.date || null, km: input.km ?? null, first: !!input.first, confirmedOn: C.todayISO() };
      if (!validBase(k, b) || b.date > b.confirmedOn) throw Error('실제 확인한 과거 날짜 또는 0 이상의 계기판 km를 입력하세요.');
      bases[k] = b;
    } else delete bases[k];
    await storeChanges([state.vehicles, v, { ...v, serviceBases: bases }]);
  }
  function validSignal(s) { return B.validDate(s.date) && (!s.type || ['warning', 'reset'].includes(s.type)) && (s.km == null || D.kmValue(s.km) != null); }
  async function setOilWarning(vid, input) {
    requireVehicle(vid);
    const v = vehicle(vid), oil = D.rows(vid).find(r => r.monitor);
    if (!oil || input && (!validSignal(input) || input.date > C.todayISO() || input.date < (oil.lastDate || '') || input.type !== 'reset' && input.km != null && oil.lastKm != null && input.km < oil.lastKm)) throw Error('오일 교환 이후 직접 확인한 계기판 표시일과 km를 입력하세요.');
    const oilWarning = input ? { date: input.date, km: input.type === 'reset' ? null : input.km, type: input.type || 'warning', after: oil.baseId } : null;
    await storeChanges([state.vehicles, v, { ...v, oilWarning }]);
  }
  async function saveServiceRule(vid, input, id) {
    requireVehicle(vid);
    const list = schedules(vid).filter(s => s.kind === 'userManual'), old = id && list.find(s => s.id === id);
    if (id && !old) throw Error('이 차량의 사용자 주기를 찾지 못했습니다.');
    if (!input && !old) throw Error('삭제할 주기가 없습니다.');
    let next = null;
    if (input) {
      const { item, action, km, months, firstKm, firstMonths, source } = input;
      next = { id: id || C.uid('rule'), kind: 'userManual', vehicleId: vid, item, action, km, months, firstKm, firstMonths, source: String(source || '').trim() };
      if (!D.validRule(next) || list.some(s => s !== old && s.item === item && s.action === action)) throw Error('중복되지 않는 항목·작업, 양의 정수 주기와 설명서 출처를 입력하세요.');
    }
    await storeChanges([state.schedules, old, next]);
  }

  function addVehicle(v) {
    v.id = v.id || global.CORE.uid('v');
    state.vehicles.push(v);
    persist();
    return v;
  }
  function updateVehicle(id, patch) {
    const i = state.vehicles.findIndex(v => v.id === id);
    if (i < 0) return null;
    const old = state.vehicles[i];
    state.vehicles[i] = { ...old, ...patch, id };
    if (['odometer','odometerDate'].some(k => k in patch && patch[k] !== old[k]) || patch.odometerSource === '직접 입력') {
      Object.assign(state.vehicles[i], { meterBase: null, odometerStale: false, odometerEstimated: false, odometerSource: '직접 입력' });
      refreshMeter(id);
    }
    persist();
    return state.vehicles[i];
  }
  function removeVehicle(id) {
    // 일정 차량 삭제 시 타 차량에 이미 배정한 지출은 독립 기록으로 남긴다.
    state.expenses = state.expenses.flatMap(e => {
      if (e.sourceVehicleId === id) return B.completeExpense(e) && e.vehicleId !== id ? [{ ...e, sourceVehicleId: null, reminderId: null, documentId: null }] : [];
      if (e.vehicleId === id) return e.reminderId ? [{ ...e, vehicleId: null }] : [];
      return [e];
    });
    state.vehicles = state.vehicles.filter(v => v.id !== id);
    state.fuelLogs = state.fuelLogs.filter(f => f.vehicleId !== id);
    state.maintLogs = state.maintLogs.filter(m => m.vehicleId !== id);
    state.schedules = state.schedules.filter(s => s.vehicleId !== id);
    state.reminders = state.reminders.filter(r => r.vehicleId !== id);
    state.documents = state.documents.filter(d => d.vehicleId !== id);
    if (state.settings.activeVehicle === id && state.vehicles[0]) state.settings.activeVehicle = state.vehicles[0].id;
    persist();
  }

  function removeReminder(id) {
    state.expenses = state.expenses.filter(e => e.reminderId !== id || B.completeExpense(e)).map(e => e.reminderId === id ? { ...e, sourceVehicleId: null, reminderId: null, documentId: evidenceOwner(e) === e.vehicleId ? e.documentId : null } : e);
    state.documents.forEach(d => { if (d.reminderId === id) d.reminderId = null; });
    state.reminders = state.reminders.filter(r => r.id !== id);
    persist();
  }

  /* JSON 전체 내보내기 / 가져오기 */
  function exportJSON() {
    return {
      app: 'car-log-pwa',
      schema: SCHEMA,
      exportedAt: new Date().toISOString(),
      exportedBy: '내 차 AI 차계부',
      data: JSON.parse(JSON.stringify(state))
    };
  }

  async function importJSON(obj) {
    const d = obj && obj.data ? obj.data : obj;
    if (!d || !Array.isArray(d.vehicles) || !d.vehicles.length) throw new Error('차계부 백업 파일이 아닙니다');
    const previous = state;
    state = ensureShape(d);
    state.meta.seeded = true;
    state.meta.importedAt = global.CORE.nowStamp();
    try { await flush(); } catch (err) { state = previous; throw err; }
    return state;
  }

  async function reset() {
    state = ensureShape(global.SEED.build());
    state.meta = { seeded: true, schema: SCHEMA, seededAt: global.CORE.nowStamp(), resetAt: global.CORE.nowStamp() };
    await flush();
    return state;
  }

  async function storageEstimate() {
    if (global.navigator && navigator.storage && navigator.storage.estimate) {
      try {
        const e = await navigator.storage.estimate();
        return { usage: e.usage, quota: e.quota };
      } catch (err) { /* noop */ }
    }
    return null;
  }

  // 겹친 완료 보고·업로드에서 두 번째 호출이 첫 번째 저장의 성공을 앞질러 답하지 않도록 한다.
  let writes = Promise.resolve();
  const inOrder = fn => (...args) => {
    const result = writes.then(() => fn(...args));
    writes = result.catch(() => {});
    return result;
  };

  const DB = {
    init, flush, persist, getState, mode: () => mode,
    vehicles, vehicle, fuelLogs, maintLogs, schedules, reminders, linkableReminders, settings, setSetting,
    addFuel, updateFuel, removeFuel, addMaint, updateMaint, removeMaint,
    addVehicle, updateVehicle, removeVehicle, removeReminder, setReminderDone: inOrder(setReminderDone),
    saveAppointment: inOrder(saveAppointment), removeAppointment: inOrder(removeAppointment),
    saveServiceRule: inOrder(saveServiceRule), saveServiceBase: inOrder(saveServiceBase), setOilWarning: inOrder(setOilWarning),
    documents, saveDocument: inOrder(saveDocument), removeDocument: inOrder(removeDocument), linkDocument: inOrder(linkDocument),
    expenses, paymentFor, evidenceOwner, assignPayment: inOrder(assignPayment), saveExpense: inOrder(saveExpense), removeExpense: inOrder(removeExpense), saveFollowUp: inOrder(saveFollowUp),
    exportJSON, importJSON: inOrder(importJSON), reset: inOrder(reset), storageEstimate, SCHEMA
  };

  global.DB = DB;
})(typeof window !== 'undefined' ? window : globalThis);
