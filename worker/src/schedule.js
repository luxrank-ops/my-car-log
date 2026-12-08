/* schedule.js — 스냅샷 → 일정 목록·D-day 알림·ICS. 순수 함수(Worker·node 테스트 공용). */

export const STAGES = ['d30', 'd7', 'd1', 'd0', 'over'];
const DAY = 86400000;

export const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) &&
  new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
export const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
export const diffDays = (a, b) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / DAY); // a - b
/** KST(UTC+9) 기준 오늘 날짜 */
export const todayKST = (now = Date.now()) => new Date(now + 9 * 3600000).toISOString().slice(0, 10);

const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m: 1~12
const ymd = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(Math.min(d, lastDay(y, m))).padStart(2, '0')}`;

const KIND_LABEL = { inspection: '검사', insurance: '보험', tax: '자동차세', service: '정비', reminder: '일정', warranty: '보증' };

/**
 * 스냅샷 + 반복 규칙 → 날짜가 있는 일정 [{uid, vehicleId, vehicleName, kind, title, date, note}]
 * 반복 규칙: 자동차세 6월(6/30)·12월(12/31) 정기분, 1월 연납 신청(1/31), 보험 갱신 매년.
 * vehicle.taxMode === 'annual'이면 6·12월 대신 1월 연납만, 'none'이면 세금 일정 없음.
 */
export function buildEvents(snapshot, today, horizonDays = 400, backDays = 60) {
  const out = [];
  const from = addDays(today, -backDays), to = addDays(today, horizonDays);
  const vehicles = Array.isArray(snapshot?.vehicles) ? snapshot.vehicles : [];
  const names = new Map(vehicles.map(v => [v.id, v.name || '차량']));
  const push = (e) => { if (isDate(e.date) && e.date >= from && e.date <= to) out.push(e); };
  for (const v of vehicles) {
    const vn = names.get(v.id);
    if (isDate(v.inspectionEnd)) push({ uid: `insp-${v.id}-${v.inspectionEnd}`, vehicleId: v.id, vehicleName: vn, kind: 'inspection', title: `${vn} 정기검사 만료`, date: v.inspectionEnd, note: v.inspectionWindow ? '검사기간 ' + v.inspectionWindow : '' });
    if (isDate(v.insuranceEnd)) {
      // 만기가 지났으면 같은 날짜로 매년 갱신된다고 보고 다음 갱신일까지 만든다.
      const [ey, em, ed] = v.insuranceEnd.split('-').map(Number);
      for (let y = ey; y <= Number(to.slice(0, 4)); y++)
        push({ uid: `ins-${v.id}-${y}`, vehicleId: v.id, vehicleName: vn, kind: 'insurance', title: `${vn} 보험 ${y === ey ? '만기' : '갱신'}`, date: ymd(y, em, ed), note: [v.insuranceCompany, y === ey ? '' : '매년 같은 날 갱신 가정'].filter(Boolean).join(' · ') });
    }
    const mode = v.taxMode || 'split';
    if (mode !== 'none') {
      for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
        push({ uid: `tax-annual-${v.id}-${y}`, vehicleId: v.id, vehicleName: vn, kind: 'tax', title: `${vn} 자동차세 연납${mode === 'annual' ? '' : ' 신청(선택·할인)'}`, date: ymd(y, 1, 31), note: '1월 연납 시 할인. 3·6·9월에도 신청 가능' });
        if (mode === 'split') {
          push({ uid: `tax-1h-${v.id}-${y}`, vehicleId: v.id, vehicleName: vn, kind: 'tax', title: `${vn} 자동차세 1기분 납부`, date: ymd(y, 6, 30), note: '6월 정기분(납기 6/16~6/30)' });
          push({ uid: `tax-2h-${v.id}-${y}`, vehicleId: v.id, vehicleName: vn, kind: 'tax', title: `${vn} 자동차세 2기분 납부`, date: ymd(y, 12, 31), note: '12월 정기분(납기 12/16~12/31)' });
        }
      }
    }
  }
  for (const it of Array.isArray(snapshot?.items) ? snapshot.items : []) {
    if (!it || it.done || !isDate(it.date) || typeof it.id !== 'string') continue;
    const vn = names.get(it.vehicleId) || '';
    push({ uid: `item-${it.vehicleId}-${it.id}`.replace(/[^\w.:-]/g, '_'), vehicleId: it.vehicleId, vehicleName: vn,
      kind: KIND_LABEL[it.kind] ? it.kind : 'reminder', title: vn && !String(it.title).startsWith(vn) ? `${vn} ${it.title}` : String(it.title || '일정'), date: it.date, note: it.note || '' });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
}

/** D-30·D-7·D-1·당일·연체(D+1, 이후 7일마다 최대 8주) 단계. 해당 없으면 null */
export function stageFor(date, today) {
  const d = diffDays(date, today);
  if (d === 30) return 'd30';
  if (d === 7) return 'd7';
  if (d === 1) return 'd1';
  if (d === 0) return 'd0';
  if (d < 0 && -d <= 57 && (-d - 1) % 7 === 0) return 'over' + Math.floor((-d - 1) / 7);
  return null;
}
export const sentKey = (e, stage) => `sent:${e.uid}:${e.date}:${stage}`;

export function dueAlerts(events, today) {
  const out = [];
  for (const e of events) { const stage = stageFor(e.date, today); if (stage) out.push({ ...e, stage, days: diffDays(e.date, today), key: sentKey(e, stage) }); }
  return out;
}
/** 거리 기준(날짜 없음) 정비 도래 — 사이클·상태별 1회 */
export function kmAlerts(snapshot) {
  const names = new Map((snapshot?.vehicles || []).map(v => [v.id, v.name || '차량']));
  return (Array.isArray(snapshot?.kmDue) ? snapshot.kmDue : []).filter(k => k && ['due', 'overdue'].includes(k.status) && typeof k.cycle === 'string')
    .map(k => ({ ...k, vehicleName: names.get(k.vehicleId) || '', key: `sentkm:${k.cycle.slice(0, 300)}:${k.status}` }));
}

const ddayText = d => d === 0 ? '오늘' : d > 0 ? `D-${d}` : `${-d}일 지남`;
export function formatMessage(alerts, kms, today) {
  const lines = [`🚗 카로그 알림 (${today})`];
  for (const a of alerts) lines.push(`${a.days < 0 ? '⚠️' : a.days === 0 ? '📌' : '🔔'} [${ddayText(a.days)}] ${a.title} — ${a.date}`);
  for (const k of kms) lines.push(`🔧 [${k.status === 'overdue' ? '거리 초과' : '거리 도래'}] ${k.vehicleName} ${k.title}${k.remainKm != null ? ` (남은 ${k.remainKm}km)` : ''}`);
  return lines.join('\n');
}

/**
 * 하루 점검: 아직 보내지 않은 알림만 모아 한 번 발송하고, 성공한 뒤에만 기록한다.
 * kv: {get(key), put(key, value, opts)}, send: async text => void
 */
export async function runDaily({ snapshot, today, kv, send }) {
  if (!snapshot) return { sent: 0, reason: 'no-snapshot' };
  const fresh = [], freshKm = [];
  for (const a of dueAlerts(buildEvents(snapshot, today), today)) if (!(await kv.get(a.key))) fresh.push(a);
  for (const k of kmAlerts(snapshot)) if (!(await kv.get(k.key))) freshKm.push(k);
  if (!fresh.length && !freshKm.length) return { sent: 0 };
  await send(formatMessage(fresh, freshKm, today));
  for (const a of [...fresh, ...freshKm]) await kv.put(a.key, today, { expirationTtl: 400 * 86400 });
  return { sent: fresh.length + freshKm.length };
}

/* ---------- ICS ---------- */
const esc = s => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function fold(line) {
  const enc = new TextEncoder(); const parts = []; let cur = '', n = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (n + b > (parts.length ? 74 : 75)) { parts.push(cur); cur = ''; n = 0; }
    cur += ch; n += b;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}
const compact = iso => iso.replace(/-/g, '');
export function buildICS(events, nowStamp = new Date().toISOString()) {
  const stamp = nowStamp.replace(/[-:]/g, '').replace(/\.\d+/, '').slice(0, 15) + 'Z';
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//my-car-log//KO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:카로그 차량 일정', 'X-WR-TIMEZONE:Asia/Seoul', 'REFRESH-INTERVAL;VALUE=DURATION:PT12H', 'X-PUBLISHED-TTL:PT12H'];
  for (const e of events) {
    L.push('BEGIN:VEVENT', `UID:${e.uid}@my-car-log`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${compact(e.date)}`, `DTEND;VALUE=DATE:${compact(addDays(e.date, 1))}`,
      `SUMMARY:${esc(e.title)}`, `CATEGORIES:${esc(KIND_LABEL[e.kind] || '일정')}`, 'TRANSP:TRANSPARENT');
    if (e.note) L.push(`DESCRIPTION:${esc(e.note)}`);
    L.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(e.title)}`, 'TRIGGER:-P7D', 'END:VALARM', 'END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n') + '\r\n';
}

/* ---------- 키 ---------- */
/** 캘린더 구독용 읽기 전용 키 = HMAC-SHA256(SYNC_KEY, "ics") 앞 32자. 쓰기 키가 캘린더 URL에 노출되지 않는다. */
export async function icsKey(syncKey) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(syncKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode('ics')));
  return [...sig].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/** 업로드 스냅샷 검증(형식·크기) */
export function validateSnapshot(s) {
  if (!s || typeof s !== 'object' || s.v !== 1) return 'v=1 스냅샷이 필요합니다';
  if (!Array.isArray(s.vehicles) || s.vehicles.length > 50) return 'vehicles 형식 오류';
  if (s.items != null && (!Array.isArray(s.items) || s.items.length > 2000)) return 'items 형식 오류';
  if (s.kmDue != null && (!Array.isArray(s.kmDue) || s.kmDue.length > 500)) return 'kmDue 형식 오류';
  if (s.vehicles.some(v => !v || typeof v.id !== 'string')) return 'vehicle.id 필요';
  return null;
}
