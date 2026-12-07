/* sync.js — Cloudflare Worker 동기화(선택). Worker URL·동기화 키는 이 폰 localStorage에만 저장한다.
 * 업로드 스냅샷에는 번호판·차대번호·증권번호·금액·첨부를 넣지 않는다(차 이름·만기일·일정 제목/날짜만). */
(function (global) {
  'use strict';
  const LS_URL = 'car-log-sync-url', LS_KEY = 'car-log-sync-key', LS_LAST = 'car-log-sync-last';
  const ls = global.localStorage;
  const get = k => { try { return ls.getItem(k) || ''; } catch (e) { return ''; } };
  const set = (k, v) => { try { v ? ls.setItem(k, v) : ls.removeItem(k); } catch (e) { /* noop */ } };

  const normUrl = u => String(u || '').trim().replace(/\/+$/, '');
  function config() { return { url: normUrl(get(LS_URL)), key: get(LS_KEY) }; }
  function setConfig(url, key) {
    url = normUrl(url);
    if (url && !/^https:\/\/[^\s/]+/.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(url)) throw new Error('Worker URL은 https:// 로 시작해야 합니다.');
    if (key && String(key).length < 16) throw new Error('동기화 키는 16자 이상으로 정해 주세요.');
    set(LS_URL, url); set(LS_KEY, key ? String(key) : '');
  }
  const enabled = () => { const c = config(); return !!(c.url && c.key); };
  const lastSync = () => get(LS_LAST);

  /** 앱 상태 → 업로드 스냅샷(v1). 계산은 앱의 기존 원장 함수를 그대로 쓴다. */
  function snapshot(today) {
    const C = global.CORE, B = global.BOOK, D = global.SERVICE, db = global.DB;
    today = today || C.todayISO();
    const vehicles = [], items = [], kmDue = [];
    for (const v of db.vehicles()) {
      vehicles.push({ id: v.id, name: v.name || '차량', inspectionEnd: v.inspectionEnd || null, inspectionWindow: v.inspectionWindow || '',
        insuranceEnd: (v.insurance && v.insurance.end) || null, insuranceCompany: (v.insurance && v.insurance.company) || '', taxMode: v.taxMode || 'split' });
      for (const d of B.deadlines(v.id, today)) {
        // 검사·보험 만기는 Worker가 차량 정보로 만든다(매년 갱신 포함). 완료한 일정은 보내지 않는다.
        if (d.origin === 'inspection' || d.virtual || d.policyMatch || d.completedAt) continue;
        items.push({ id: String(d.id || d.origin + '-' + d.date), vehicleId: v.id, kind: d.origin === 'warranty' ? 'warranty' : (d.kind === 'tax' || B.payable(d)) ? 'tax' : 'reminder',
          title: String(d.title || '일정').slice(0, 120), date: d.date, note: '' });
      }
      for (const r of D.rows(v.id, today)) {
        const title = (r.label.endsWith(r.actionLabel) ? r.label : r.label + ' ' + r.actionLabel).slice(0, 120);
        if (!r.daily && !r.monthOnly && r.nextDate) items.push({ id: 'svc-' + r.id, vehicleId: v.id, kind: 'service', title, date: r.nextDate, note: '정비 기준일' });
        if ((r.status === 'due' || r.status === 'overdue') && !r.nextDate)
          kmDue.push({ vehicleId: v.id, title, status: r.status, remainKm: r.remainKm, cycle: r.cycle });
      }
    }
    return { v: 1, app: 'my-car-log', builtAt: new Date().toISOString(), today, vehicles, items, kmDue };
  }

  async function call(path, body) {
    const c = config();
    if (!c.url || !c.key) throw new Error('설정에서 Worker URL과 동기화 키를 먼저 저장해 주세요.');
    const r = await fetch(c.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sync-Key': c.key }, body: body ? JSON.stringify(body) : '{}' });
    let data = {}; try { data = await r.json(); } catch (e) { /* noop */ }
    if (!r.ok) throw new Error(data.error || ('Worker 응답 ' + r.status));
    return data;
  }
  async function push() {
    const res = await call('/sync', snapshot());
    set(LS_LAST, new Date().toISOString());
    return res;
  }
  const testNotify = () => call('/notify-test');

  /** 쓰기 키 대신 HMAC 파생 읽기 전용 키를 넣은 구독 URL */
  async function icsUrl() {
    const c = config();
    if (!c.url || !c.key) throw new Error('설정에서 Worker URL과 동기화 키를 먼저 저장해 주세요.');
    const enc = new TextEncoder();
    const k = await crypto.subtle.importKey('raw', enc.encode(c.key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode('ics')));
    const hex = Array.from(sig, b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
    return c.url + '/calendar.ics?key=' + hex;
  }

  // 데이터 저장/앱 열기 후 자동 동기화(디바운스). 실패해도 앱 동작은 그대로.
  let timer = null;
  function schedule(delay = 3000) {
    if (!enabled() || (global.navigator && global.navigator.onLine === false)) return;
    clearTimeout(timer);
    timer = setTimeout(() => { push().catch(() => {}); }, delay);
  }
  if (typeof global.addEventListener === 'function') {
    global.addEventListener('car-log-saved', () => schedule());
    global.addEventListener('online', () => schedule(1000));
  }

  global.SYNC = { config, setConfig, enabled, lastSync, snapshot, push, testNotify, icsUrl, schedule };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.SYNC;
})(typeof window !== 'undefined' ? window : globalThis);
