/* db.js — 폰 로컬 저장소 (IndexedDB → localStorage 폴백). 서버 없음 */
(function (global) {
  'use strict';

  const DB_NAME = 'car-log-pwa';
  const STORE = 'kv';
  const KEY = 'state';
  const LS_KEY = 'car-log-pwa-state';
  const SCHEMA = 4;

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
    await storeChanges([state.documents, doc, null]);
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
      reminder = rows.find(r => r.id === reminderId);
      if (!reminder) throw new Error('이 차량의 일정을 찾지 못했습니다.');
    } else {
      const title = draft.title.trim(), due = draft.due;
      if (!title || title.length > 100 || !/^\d{4}-\d{2}-\d{2}$/.test(due) || global.CORE.addDays(due, 0) !== due) throw new Error('일정 이름과 올바른 기한을 입력해 주세요.');
      reminder = rows.find(r => r.title === title && r.due === due);
      if (!reminder) {
        reminder = { id: global.CORE.uid('r'), vehicleId, title, due, kind: draft.kind === 'tax' ? 'tax' : 'task' };
        edits.push([state.reminders, null, reminder]);
      }
    }
    edits.push([state.documents, doc, Object.assign({}, doc, { reminderId: reminder.id })]);
    await storeChanges(...edits);
    return reminder;
  }
  async function setReminderDone(vehicleId, id, done) {
    requireVehicle(vehicleId);
    const r = state.reminders.find(r => r.vehicleId === vehicleId && r.id === id);
    if (!r) throw new Error('이 차량의 일정을 찾지 못했습니다.');
    if (!!r.completedAt === done) return { reminder: r, changed: false };
    const next = Object.assign({}, r, { completedAt: done ? global.CORE.nowStamp() : null });
    await storeChanges([state.reminders, r, next]);
    return { reminder: next, changed: true };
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
    state.fuelLogs.push(rec);
    // 차량 주행거리는 뒤로 가지 않게 갱신
    const v = vehicle(rec.vehicleId);
    if (v && rec.odometer && (!v.odometer || rec.odometer >= v.odometer)) {
      v.odometer = Number(rec.odometer);
      v.odometerDate = rec.date;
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
    vehicles, vehicle, fuelLogs, maintLogs, schedules, reminders, settings, setSetting,
    addFuel, updateFuel, removeFuel, addMaint, updateMaint, removeMaint,
    addVehicle, updateVehicle, removeVehicle, removeReminder, setReminderDone: inOrder(setReminderDone),
    documents, saveDocument: inOrder(saveDocument), removeDocument: inOrder(removeDocument), linkDocument: inOrder(linkDocument),
    exportJSON, importJSON: inOrder(importJSON), reset: inOrder(reset), storageEstimate, SCHEMA
  };

  global.DB = DB;
})(typeof window !== 'undefined' ? window : globalThis);
