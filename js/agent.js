/* agent.js — 앱 컨트롤 AI 에이전트
   사용자의 말을 받아 앱 안의 일(기록 등록·화면 이동·내보내기 등)을 처리한다.
   Gemini 키가 있으면 Gemini가 판단하고, 없거나 실패하면 내장 오프라인 엔진이 처리한다. */
(function (global) {
  'use strict';

  const TABS = { home: '홈', fuel: '주유', maint: '정비', manual: 'AI·설명서', settings: '설정' };
  const WRITE_ACTIONS = ['add_fuel', 'add_maint'];

  /* ---------- 액션 정규화 ---------- */
  function findVehicle(ctx, key) {
    if (key == null) return null;
    const k = String(key).replace(/[\s/]/g, '');
    return ctx.vehicles.find(v => v.id === key
      || String(v.name).replace(/\s/g, '') === k
      || String(v.plate).replace(/[\s/]/g, '') === k) || null;
  }

  function num(v) {
    if (v == null || v === '') return null;
    const n = Number(String(v).replace(/[^\d.]/g, ''));
    return isFinite(n) && n > 0 ? n : null;
  }

  function normDate(v) {
    const s = String(v || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const m = s.match(/(\d{1,2})\s*[/.-]\s*(\d{1,2})/);
    if (m) {
      const y = today().slice(0, 4);
      return y + '-' + String(m[1]).padStart(2, '0') + '-' + String(m[2]).padStart(2, '0');
    }
    return today();
  }
  function today() { return global.CORE ? global.CORE.todayISO() : new Date().toISOString().slice(0, 10); }

  function normAction(a, ctx) {
    if (!a || typeof a !== 'object') return null;
    const out = { do: a.do };
    switch (a.do) {
      case 'navigate': {
        out.tab = TABS[a.tab] ? a.tab : null;
        return out.tab ? out : null;
      }
      case 'select_vehicle': {
        const v = findVehicle(ctx, a.vehicle || a.vehicleId || a.id);
        if (!v) return null;
        out.vehicleId = v.id;
        return out;
      }
      case 'export_xlsx':
      case 'export_json':
      case 'open_quick':
        return out;
      case 'search_manual': {
        out.query = String(a.query || '').trim();
        return out.query ? out : null;
      }
      case 'add_fuel': {
        const v = findVehicle(ctx, a.vehicle || a.vehicleId) || null;
        out.vehicleId = v ? v.id : ctx.vehicleId;
        out.date = normDate(a.date);
        out.station = String(a.station || '').trim();
        out.amount = num(a.amount);
        out.unitPrice = num(a.unitPrice);
        out.liters = num(a.liters);
        out.odometer = num(a.odometer);
        out.note = String(a.note || '').trim();
        if (!out.amount && out.unitPrice && out.liters) out.amount = Math.round(out.unitPrice * out.liters);
        return out.amount ? out : null;
      }
      case 'add_maint': {
        const v = findVehicle(ctx, a.vehicle || a.vehicleId) || null;
        out.vehicleId = v ? v.id : ctx.vehicleId;
        out.date = normDate(a.date);
        out.item = String(a.item || '').trim();
        out.itemKey = a.itemKey || null;
        out.shop = String(a.shop || '').trim();
        out.total = num(a.total);
        out.parts = num(a.parts);
        out.labor = num(a.labor);
        out.odometer = num(a.odometer);
        out.note = String(a.note || '').trim();
        return (out.item || out.total) ? out : null;
      }
      default:
        return null;
    }
  }

  function normActions(list, ctx) {
    const out = [];
    (Array.isArray(list) ? list : []).forEach(a => {
      const n = normAction(a, ctx);
      if (n) out.push(n);
    });
    return out.slice(0, 4);
  }

  function isWrite(a) { return WRITE_ACTIONS.indexOf(a.do) >= 0; }

  /* ---------- 로컬 엔진 (오프라인) ---------- */
  function localHandle(text, ctx) {
    const t = String(text || '').trim();
    if (!t) return { say: '무엇을 도와드릴까요?', actions: [], source: 'local' };

    // 1) 화면 이동
    if (/(열어|보여|보여줘|이동|가자|가줘|켜줘|띄워)/.test(t)) {
      const tab = /설정/.test(t) ? 'settings'
        : /설명서|매뉴얼|취급/.test(t) ? 'manual'
          : /정비|소모품/.test(t) ? 'maint'
            : /주유|연비|기름|유류비/.test(t) ? 'fuel'
              : /홈|처음|메인/.test(t) ? 'home' : null;
      if (tab) return { say: TABS[tab] + ' 화면을 엽니다.', actions: [{ do: 'navigate', tab }], source: 'local' };
    }

    // 2) 내보내기
    if (/엑셀|엑셀파일/.test(t) && /(내보내|만들어|다운|저장|뽑아)/.test(t)) {
      return { say: '엑셀 파일을 만듭니다. (전체요약·주유기록·정비기록·차량정보 4개 시트)', actions: [{ do: 'export_xlsx' }], source: 'local' };
    }
    if (/백업/.test(t) && /(내보내|저장|만들어|다운)/.test(t)) {
      return { say: 'JSON 백업 파일을 만듭니다.', actions: [{ do: 'export_json' }], source: 'local' };
    }

    // 3) AI 빠른 입력 열기
    if (/빠른\s*입력|빨리\s*입력/.test(t)) {
      return { say: 'AI 빠른 입력을 엽니다.', actions: [{ do: 'open_quick' }], source: 'local' };
    }

    // 4) 차량 전환
    const vehHit = ctx.vehicles.find(v => t.indexOf(v.name) >= 0 || t.indexOf(String(v.plate)) >= 0);
    if (vehHit && /(바꿔|바꾸|변경|전환|선택|으로)/.test(t) && !/\d/.test(t.replace(/번|대|km|키로/g, ''))) {
      return { say: vehHit.name + '(' + vehHit.plate + ')로 전환합니다.', actions: [{ do: 'select_vehicle', vehicle: vehHit.id }], source: 'local' };
    }

    // 5) 설명서 검색
    const searchM = t.match(/(?:설명서|매뉴얼)에서\s*(.+?)(?:을|를|좀)?\s*(?:찾아|검색)/) || t.match(/(.+?)\s*(?:찾아줘|검색해줘)$/);
    if (searchM) {
      const q = searchM[1].trim();
      if (q) return { say: '설명서에서 "' + q + '"을 검색합니다.', actions: [{ do: 'search_manual', query: q }], source: 'local' };
    }

    // 6) 기록 등록 — 문자·메모 파서가 읽을 수 있으면 확인 후 등록
    const looksQuestion = /(\?|어때|알려|얼마|뭐야|뭐야\?|언제|몇\s|보여|열어|남았|있어|있나|인가|나는데|어쩌지|어떻게)/.test(t);
    if (!looksQuestion && global.PARSER) {
      const p = global.PARSER.parse(t, { vehicles: ctx.vehicles, today: today() });
      if (p.ok) {
        if (p.type === 'fuel') {
          return {
            say: '주유 기록으로 이해했습니다. 아래 내용이 맞으면 등록합니다.',
            actions: [{ do: 'add_fuel', vehicleId: p.vehicleId, date: p.date, station: p.station, amount: p.amount, unitPrice: p.unitPrice, liters: p.liters, odometer: p.odometer }],
            source: 'local'
          };
        }
        return {
          say: '정비 기록으로 이해했습니다. 아래 내용이 맞으면 등록합니다.',
          actions: [{ do: 'add_maint', vehicleId: p.vehicleId, date: p.date, item: p.itemText || p.item, itemKey: p.itemKey, shop: p.shop, total: p.total, parts: p.parts, labor: p.labor, odometer: p.odometer }],
          source: 'local'
        };
      }
    }

    // 7) 일반 질문 → 내장 Q&A
    if (global.AI) {
      const a = global.AI.answer(t, ctx.vehicleId);
      return { say: a.text, refs: a.refs, actions: [], source: 'local' };
    }
    return { say: '이해하지 못했습니다. 예) "주유 탭 열어줘", "11/28 5만원 송산주유소 주유 넣어줘", "엑셀 내보내줘"', actions: [], source: 'local' };
  }

  /* ---------- Gemini 엔진 (선택) ---------- */
  const GEMINI_SYS = [
    '너는 차계부 앱 안에서 앱을 조작하는 AI 비서다. 사용자의 한국어 요청을 분석해 반드시 아래 JSON만 출력한다.',
    '{"say":"사용자에게 보여줄 짧은 한국어 답변","actions":[액션들]}',
    '가능한 actions:',
    '- {"do":"add_fuel","date":"YYYY-MM-DD","station":"주유소","amount":원,"unitPrice":원,"liters":L,"odometer":km,"vehicle":"차량명 또는 번호판"} — 주유 기록 등록(사용자 확인 후 저장)',
    '- {"do":"add_maint","date":"YYYY-MM-DD","item":"정비항목","shop":"정비소","total":원,"odometer":km,"vehicle":"차량명"} — 정비 기록 등록(사용자 확인 후 저장)',
    '- {"do":"navigate","tab":"home|fuel|maint|manual|settings"} — 화면 이동',
    '- {"do":"select_vehicle","vehicle":"차량명 또는 번호판"} — 차량 전환',
    '- {"do":"export_xlsx"} — 엑셀 내보내기 / {"do":"export_json"} — JSON 백업',
    '- {"do":"open_quick"} — AI 빠른 입력 열기',
    '- {"do":"search_manual","query":"검색어"} — 설명서 검색',
    '규칙:',
    '1. 기록 등록(add_fuel/add_maint)은 사용자가 날짜·금액 등 구체 값을 말했을 때만. 없는 값은 넣지 마라.',
    '2. 날짜가 "오늘/어제" 등이면 기준일로 환산해라.',
    '3. 질문·상담이면 actions는 []로 두고 say에만 300자 이내로 답해라. 내 차 데이터가 있으면 근거로 써라.',
    '4. 여러 일을 한꺼번에 시키면 actions에 순서대로 담아라.',
    '5. say는 친근한 해요체, 2문장 이내.'
  ].join('\n');

  async function geminiHandle(text, ctx) {
    const AI = global.AI;
    const key = AI.geminiKey();
    if (!key) return null;
    const prompt = GEMINI_SYS
      + '\n\n[기준일] ' + ctx.today
      + '\n[차량 목록] ' + ctx.vehicles.map(v => v.name + '(' + v.plate + ', id=' + v.id + ')').join(', ')
      + '\n[현재 선택 차량 id] ' + ctx.vehicleId
      + '\n[내 차 데이터]\n' + AI.vehContext(ctx.vehicleId)
      + '\n\n[사용자 요청] ' + text;
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(AI.geminiModel()) + ':generateContent?key=' + encodeURIComponent(key), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 1024, responseMimeType: 'application/json' }
      })
    });
    if (!res.ok) {
      const t = await res.text();
      throw new Error('Gemini 오류 ' + res.status + ' ' + t.slice(0, 120));
    }
    const j = await res.json();
    const txt = (j.candidates && j.candidates[0] && j.candidates[0].content.parts.map(p => p.text || '').join('')) || '';
    const parsed = AI.extractJson(txt);
    return {
      say: String(parsed.say || '').trim(),
      actions: normActions(parsed.actions, ctx),
      source: 'gemini'
    };
  }

  /* ---------- 진입점 ---------- */
  async function handle(text, ctx) {
    if (global.AI && global.AI.geminiKey()) {
      try {
        const r = await geminiHandle(text, ctx);
        if (r && (r.say || r.actions.length)) return r;
      } catch (e) {
        const local = localHandle(text, ctx);
        local.actions = normActions(local.actions, ctx);
        local.say = '⚠️ Gemini 연결 실패(' + e.message + ') — 내장 엔진으로 처리했습니다.\n\n' + (local.say || '');
        local.geminiError = e.message;
        return local;
      }
    }
    const r = localHandle(text, ctx);
    r.actions = normActions(r.actions, ctx);
    return r;
  }

  const AGENT = { handle, localHandle, geminiHandle, normAction, normActions, isWrite, TABS };
  global.AGENT = AGENT;
  if (typeof module !== 'undefined' && module.exports) module.exports = AGENT;
})(typeof window !== 'undefined' ? window : globalThis);
