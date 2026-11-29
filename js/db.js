/* db.js — 폰 로컬 저장소 (IndexedDB → localStorage 폴백). 서버 없음 */
(function (global) {
  'use strict';

  const DB_NAME = 'car-log-pwa';
  const STORE = 'kv';
  const KEY = 'state';
  const LS_KEY = 'car-log-pwa-state';
  const SCHEMA = 5;
  const B = global.BOOK, C = global.CORE;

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
    s.fuelLogs.forEach(f => { f.fillType = B.fillType(f.fillType); });
    s.maintLogs.forEach(m => {
      if (m.id === 'm_col_2511' && m.outOfPocket === undefined && /자기부담 50만원/.test(m.note)) m.outOfPocket = 500000;
    });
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
      persistNow().catch(() => global.dispatchEvent(new Event('car-log-storage-error')));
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
    return policy && !rows.some(r => r.id === policy.id || (r.title === policy.title && r.due === policy.due)) ? [...rows, { ...policy, virtual: true }] : rows;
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
        if (reminder.completedAt || B.isFollowUp(reminder) || reminder.source === 'policy') throw new Error('완료 기록이나 수리 후속 항목에는 자료만 연결할 수 있습니다.');
        const next = { ...reminder, ...fields };
        edits.push([state.reminders, reminder, next]); reminder = next;
      } else {
        reminder = rows.find(r => r.title === title && r.due === due);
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

  function addFuel(rec) {
    rec.id = rec.id || global.CORE.uid('f');
    rec.fillType = B.fillType(rec.fillType);
    state.fuelLogs.push(rec);
    // 차량 주행거리는 뒤로 가지 않게 갱신
    const v = vehicle(rec.vehicleId);
    if (v && rec.odometer && (!v.odometer || rec.odometer >= v.odometer)) {
      v.odometer = Number(rec.odometer);
      v.odometerDate = rec.date;
      v.odometerEstimated = !!rec.odometerEstimated;
      v.odometerSource = '주유 기록에서 갱신';
      v.odometerStale = false;
    }
    persist();
    return rec;
  }
  function updateFuel(id, patch) {
    const i = state.fuelLogs.findIndex(f => f.id === id);
    if (i < 0) return null;
    state.fuelLogs[i] = Object.assign({}, state.fuelLogs[i], patch);
    state.fuelLogs[i].fillType = B.fillType(state.fuelLogs[i].fillType);
    persist();
    return state.fuelLogs[i];
  }
  function removeFuel(id) {
    state.fuelLogs = state.fuelLogs.filter(f => f.id !== id);
    persist();
  }

  function addMaint(rec) {
    rec.id = rec.id || global.CORE.uid('m');
    state.maintLogs.push(rec);
    // 소모품 주기 자동 갱신
    if (rec.itemKey && rec.date) {
      state.schedules.forEach(s => {
        if (s.vehicleId === rec.vehicleId && s.item === rec.itemKey) {
          if (rec.odometer) s.lastKm = Number(rec.odometer);
          s.lastDate = rec.date;
          s.lastShop = rec.shop || '';
        }
      });
    }
    const v = vehicle(rec.vehicleId);
    if (v && rec.odometer && (!v.odometer || rec.odometer >= v.odometer)) {
      v.odometer = Number(rec.odometer);
      v.odometerDate = rec.date;
      v.odometerEstimated = false;
      v.odometerSource = '정비 기록에서 갱신';
      v.odometerStale = false;
    }
    persist();
    return rec;
  }
  function updateMaint(id, patch) {
    const i = state.maintLogs.findIndex(m => m.id === id);
    if (i < 0) return null;
    state.maintLogs[i] = Object.assign({}, state.maintLogs[i], patch);
    persist();
    return state.maintLogs[i];
  }
  function removeMaint(id) {
    state.maintLogs = state.maintLogs.filter(m => m.id !== id);
    persist();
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
    state.vehicles[i] = Object.assign({}, state.vehicles[i], patch);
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
    documents, saveDocument: inOrder(saveDocument), removeDocument: inOrder(removeDocument), linkDocument: inOrder(linkDocument),
    expenses, paymentFor, evidenceOwner, assignPayment: inOrder(assignPayment), saveExpense: inOrder(saveExpense), removeExpense: inOrder(removeExpense), saveFollowUp: inOrder(saveFollowUp),
    exportJSON, importJSON: inOrder(importJSON), reset: inOrder(reset), storageEstimate, SCHEMA
  };

  global.DB = DB;
})(typeof window !== 'undefined' ? window : globalThis);
