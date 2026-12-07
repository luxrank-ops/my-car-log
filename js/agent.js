/* agent.js — 앱 컨트롤 AI 에이전트
   사용자의 말을 받아 앱 안의 일(기록 등록·화면 이동·내보내기 등)을 처리한다.
   Gemini 키가 있으면 Gemini가 판단하고, 없거나 실패하면 내장 오프라인 엔진이 처리한다. */
(function (global) {
  'use strict';

  const TABS = { home: '홈', fuel: '주유', maint: '정비', calendar: '캘린더', manual: 'AI·설명서', settings: '설정' };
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
      case 'open_library':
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
        if ((a.vehicle || a.vehicleId) && !v) return null;
        out.vehicleId = v ? v.id : ctx.vehicleId;
        out.date = normDate(a.date);
        out.fillType = global.BOOK.fillType(a.fillType); out.odometerEstimated = !!a.odometerEstimated;
        out.station = String(a.station || '').trim();
        out.amount = num(a.amount);
        out.unitPrice = num(a.unitPrice);
        out.liters = num(a.liters);
        out.odometer = global.SERVICE.kmValue(typeof a.odometer === 'string' && /^\d[\d,]*$/.test(a.odometer) ? Number(a.odometer.replace(/,/g, '')) : a.odometer);
        out.note = String(a.note || '').trim();
        if (!out.amount && out.unitPrice && out.liters) out.amount = Math.round(out.unitPrice * out.liters);
        return out.amount ? out : null;
      }
      case 'add_maint': {
        const v = findVehicle(ctx, a.vehicle || a.vehicleId) || null;
        if ((a.vehicle || a.vehicleId) && !v) return null;
        out.vehicleId = v ? v.id : ctx.vehicleId;
        out.date = normDate(a.date);
        out.item = String(a.item || '').trim();
        out.itemKey = a.itemKey || null;
        out.serviceAction = global.SERVICE.actionOf(a); out.odometerEstimated = !!a.odometerEstimated;
        out.shop = String(a.shop || '').trim();
        out.total = num(a.total);
        out.parts = num(a.parts);
        out.labor = num(a.labor);
        out.odometer = global.SERVICE.kmValue(typeof a.odometer === 'string' && /^\d[\d,]*$/.test(a.odometer) ? Number(a.odometer.replace(/,/g, '')) : a.odometer);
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

  /* ---------- 패턴 학습 ----------
     Gemini가 처리한 명령 표현을 폰에 저장해 두고, 같은 말이 오면
     다음부터는 로컬 엔진이 즉시 처리한다 (점점 Gemini를 덜 부르게 됨). */
  const PAT_KEY = 'agentPatterns';
  const PAT_MAX = 100;

  function normKey(t) {
    return String(t || '').toLowerCase().replace(/[\s.,!?~ㅋㅎ]+/g, '');
  }
  function getPatterns() {
    try {
      const db = global.DB;
      const arr = db && db.settings ? db.settings()[PAT_KEY] : null;
      return Array.isArray(arr) ? arr.slice() : [];
    } catch (e) { return []; }
  }
  function savePatterns(arr) {
    try { if (global.DB && global.DB.setSetting) global.DB.setSetting(PAT_KEY, arr.slice(-PAT_MAX)); } catch (e) { /* 저장 불가 무시 */ }
  }
  function clearPatterns() { savePatterns([]); }
  function patternCount() { return getPatterns().length; }

  function learnedLookup(text) {
    const key = normKey(text);
    if (!key) return null;
    const pats = getPatterns();
    const hit = pats.find(p => p.key === key);
    if (hit) { hit.hits = (hit.hits || 0) + 1; hit.lastAt = today(); savePatterns(pats); }
    return hit || null;
  }

  function learnPattern(text, result) {
    if (!result || !result.actions || result.actions.length !== 1) return; // 단일 액션만 학습
    const a = result.actions[0];
    if (['navigate', 'export_xlsx', 'export_json', 'open_quick', 'search_manual', 'select_vehicle', 'add_fuel', 'add_maint'].indexOf(a.do) < 0) return;
    const key = normKey(text);
    if (!key || key.length < 3) return;
    const pats = getPatterns();
    const entry = { key, do: a.do, tab: a.tab || null, query: a.query || null, vehicleId: a.vehicleId || null, hits: 0, createdAt: today() };
    const exist = pats.find(p => p.key === key);
    if (exist) Object.assign(exist, entry); else pats.push(entry);
    savePatterns(pats);
  }

  // 에이전트가 기록 카드를 제안해도 되는 최소 조건 (파서는 폼 채우기용으로 항상 ok를 줄 수 있음)
  function recordReady(p) {
    return !!(p && p.ok && (p.type === 'fuel' ? p.amount != null : (p.total != null || p.parts != null || p.labor != null)));
  }

  function proposeRecord(p) {
    if (p.type === 'fuel') {
      return {
        say: '주유 기록으로 이해했습니다. 아래 내용이 맞으면 등록합니다.',
        actions: [{ do: 'add_fuel', vehicleId: p.vehicleId, date: p.date, station: p.station, fillType: p.fillType, odometerEstimated: p.odometerGuess, amount: p.amount, unitPrice: p.unitPrice, liters: p.liters, odometer: p.odometer }],
        source: 'local', confident: true
      };
    }
    return {
      say: '정비 기록으로 이해했습니다. 아래 내용이 맞으면 등록합니다.',
      actions: [{ do: 'add_maint', vehicleId: p.vehicleId, date: p.date, item: p.itemText || p.item, itemKey: p.itemKey, serviceAction: p.serviceAction, odometerEstimated: p.odometerGuess, shop: p.shop, total: p.total, parts: p.parts, labor: p.labor, odometer: p.odometer }],
      source: 'local', confident: true
    };
  }

  function fromAnswer(a) {
    return { say: a.text, refs: a.refs, docRefs: a.docRefs, focus: a.focus, vehicleId: a.vehicleId, bookLink: a.bookLink,
      actions: [], source: 'local', confident: !!a.intent };
  }

  // 두 채팅창의 완료 처리는 같은 경로를 사용한다. 모델 출력이나 업로드한 본문은 이 함수에 넣지 않는다.
  async function manageReminder(text, ctx) {
    const f = ctx.focus, C = global.CORE;
    if (f && f.paymentId && f.chatVehicle === ctx.vehicleId) {
      const v = C.vehicleScope(text, ctx.vehicles, null);
      if (v && /^(?:(?:차량)?(?:에|으로|로)?(?:넣어줘|넣어주세요|배정해줘|기록해줘|해줘|요)?)$/.test(C.withoutVehicle(text, v).replace(/\s/g, ''))) {
        const e = await global.DB.assignPayment(f.vehicleId, f.paymentId, v.id);
        return { say: v.name + (e.amount ? ' 지출에 ' + C.won(e.amount) + '을 한 번 반영했습니다.' : '에 배정했습니다. 금액을 입력하면 정산합니다.'), changed: true,
          vehicleId: f.vehicleId, actions: [], source: 'local', bookLink: { type: 'expense', vid: f.vehicleId, id: e.id } };
      }
    }
    const book = global.BOOK.answer(text, ctx.vehicleId);
    if (book) return fromAnswer(book);
    const p = global.TASKS.plan(text, ctx.vehicleId, ctx.focus);
    if (!p && global.BOOK.nonFuel(text) && !questionWords.test(text) && /[\d,]+(?:만|천)?원|기록|등록/.test(text)) {
      const v = C.vehicleScope(text, ctx.vehicles, ctx.vehicleId);
      return { say: v ? '주유가 아닌 납부·기타 비용으로 보입니다. 기존 납부 일정이 있으면 홈에서 완료하고, 별도 지출만 월 정산에서 추가하세요. 아직 기록하지 않았습니다.' : '비용 차량을 하나 지정해 주세요.',
        actions: [], source: 'local', confident: true, bookLink: v ? { type: 'month', vid: v.id } : null };
    }
    if (!p) return null;
    if (!p.completeId) return fromAnswer(global.AI.answer(text, ctx.vehicleId, ctx.focus));
    const r = await global.TASKS.apply(p);
    return { say: r.text, focus: { ...r.focus, chatVehicle: ctx.vehicleId }, bookLink: r.bookLink, vehicleId: r.vehicleId, changed: r.changed, actions: [], source: 'local', confident: true };
  }

  const questionWords = /[?？]|어때|알려|얼마|뭐야|언제|몇|보여|열어|남았|있어|있나|인가|나는데|어쩌지|어떻게|궁금|왜|뭔가|뭐가|뭘|어떤|차이|인지|일까|까요|나요|갈까|할까|때문|어디|찾아|검색/;

  /* ---------- 로컬 엔진 (오프라인) ---------- */
  function localHandle(text, ctx) {
    const t = String(text || '').trim();
    if (!t) return { say: '무엇을 도와드릴까요?', actions: [], source: 'local', confident: true };

    const v = global.CORE.vehicleScope(t, ctx.vehicles, ctx.vehicleId);
    if (!v) return { say: '등록된 차량 번호판 하나를 지정해 주세요.', actions: [], source: 'local', confident: true };
    if (/(?:자료실|정보\s*저장소)\s*(?:를|좀)?\s*(?:열어|열기|로 이동)/.test(t)) {
      return { say: v.name + ' 정보 저장소를 엽니다.', actions: [{ do: 'open_library', vehicleId: v.id }], source: 'local', confident: true };
    }
    // 자료 조회는 명령 학습/금액 파서보다 먼저, 출처를 포함해 읽기 전용으로 답한다.
    if ((!/백업|엑셀/.test(t) && global.LIBRARY.isLibraryQuery(t)) || (questionWords.test(t) && !/탭|화면|설명서에서|매뉴얼에서/.test(t) && global.LIBRARY.search(t, v).length)) {
      return fromAnswer(global.AI.answer(t, v.id));
    }

    // 0) 학습된 패턴 — Gemini가 이전에 처리한 표현을 로컬이 바로 처리
    const learned = learnedLookup(t);
    if (learned) {
      if (learned.do === 'navigate' && TABS[learned.tab]) return { say: TABS[learned.tab] + ' 화면을 엽니다. (학습한 패턴)', actions: [{ do: 'navigate', tab: learned.tab }], source: 'local', learned: true, confident: true };
      if (['export_xlsx', 'export_json', 'open_quick'].indexOf(learned.do) >= 0) return { say: '학습한 패턴으로 바로 처리합니다.', actions: [{ do: learned.do }], source: 'local', learned: true, confident: true };
      if (learned.do === 'search_manual' && learned.query) return { say: '설명서에서 "' + learned.query + '"을 검색합니다. (학습한 패턴)', actions: [{ do: 'search_manual', query: learned.query }], source: 'local', learned: true, confident: true };
      if (learned.do === 'select_vehicle' && learned.vehicleId) {
        const lv = findVehicle(ctx, learned.vehicleId);
        if (lv) return { say: lv.name + '로 전환합니다. (학습한 패턴)', actions: [{ do: 'select_vehicle', vehicle: lv.id }], source: 'local', learned: true, confident: true };
      }
      if ((learned.do === 'add_fuel' || learned.do === 'add_maint') && global.PARSER) {
        const lp = global.PARSER.parse(t, { vehicles: ctx.vehicles, today: today() });
        if (recordReady(lp)) {
          const r = proposeRecord(lp);
          r.learned = true;
          r.say += ' (학습한 패턴)';
          return r;
        }
      }
      // 학습 패턴 적용 불가 → 일반 흐름으로
    }

    // 1) 화면 이동
    if (/(열어|보여|보여줘|이동|가자|가줘|켜줘|띄워)/.test(t)) {
      const tab = /캘린더|달력/.test(t) ? 'calendar' : /설정/.test(t) ? 'settings'
        : /설명서|매뉴얼|취급/.test(t) ? 'manual'
          : /정비|소모품/.test(t) ? 'maint'
            : /주유|연비|기름|유류비/.test(t) ? 'fuel'
              : /홈|처음|메인/.test(t) ? 'home' : null;
      if (tab) return { say: TABS[tab] + ' 화면을 엽니다.', actions: [{ do: 'navigate', tab }], source: 'local', confident: true };
    }

    // 2) 내보내기
    if (/엑셀|엑셀파일/.test(t) && /(내보내|만들어|다운|저장|뽑아)/.test(t)) {
      return { say: '엑셀 파일을 만듭니다. (전체요약·주유기록·정비기록·차량정보·납부/기타지출 5개 시트)', actions: [{ do: 'export_xlsx' }], source: 'local', confident: true };
    }
    if (/백업/.test(t) && /(내보내|저장|만들어|다운)/.test(t)) {
      return { say: 'JSON 백업 파일을 만듭니다.', actions: [{ do: 'export_json' }], source: 'local', confident: true };
    }

    // 3) AI 빠른 입력 열기
    if (/빠른\s*입력|빨리\s*입력/.test(t)) {
      return { say: 'AI 빠른 입력을 엽니다.', actions: [{ do: 'open_quick' }], source: 'local', confident: true };
    }

    // 4) 차량 전환
    const vehHit = global.CORE.vehicleScope(t, ctx.vehicles, null);
    if (vehHit && /(바꿔|바꾸|변경|전환|선택|으로)/.test(t) && !/\d/.test(global.CORE.withoutVehicle(t, vehHit))) {
      return { say: vehHit.name + '(' + vehHit.plate + ')로 전환합니다.', actions: [{ do: 'select_vehicle', vehicle: vehHit.id }], source: 'local', confident: true };
    }

    // 5) 설명서 검색
    const searchM = t.match(/(?:설명서|매뉴얼)에서\s*(.+?)(?:을|를|좀)?\s*(?:찾아|검색)/) || t.match(/(.+?)\s*(?:찾아줘|검색해줘)$/);
    if (searchM) {
      const q = searchM[1].trim();
      if (q) return { say: '설명서에서 "' + q + '"을 검색합니다.', actions: [{ do: 'search_manual', query: q }], source: 'local', confident: true };
    }

    // 6) 기록 등록 — 파서가 읽고, 금액 등 핵심 값이 실제로 있을 때만 제안 (질문 오작동 방지)
    const looksQuestion = questionWords.test(t);
    if (!looksQuestion && global.PARSER) {
      const p = global.PARSER.parse(t, { vehicles: ctx.vehicles, today: today() });
      if (recordReady(p)) return proposeRecord(p);
    }

    // 6-2) 등록·기록 동사가 있는데 파서가 못 읽음 → 불확실 (Gemini 승격 대상)
    if (!looksQuestion && /(넣어|넣음|기록|등록|저장|추가|남겨|써줘|갈았|갈았어|교체했|교환했)/.test(t)) {
      return { say: null, actions: [], source: 'local', confident: false };
    }

    // 7) 일반 질문 → 내장 Q&A (의도가 잡히면 로컬로 확정, 아니면 불확실)
    if (global.AI) {
      const a = global.AI.answer(t, ctx.vehicleId);
      return fromAnswer(a);
    }
    return { say: null, actions: [], source: 'local', confident: false };
  }

  /* ---------- Gemini 엔진 (선택) ---------- */
  const GEMINI_SYS = [
    '너는 차계부 앱 안에서 앱을 조작하는 AI 비서다. 사용자의 한국어 요청을 분석해 반드시 아래 JSON만 출력한다.',
    '{"say":"사용자에게 보여줄 짧은 한국어 답변","actions":[액션들]}',
    '가능한 actions:',
    '- {"do":"add_fuel","date":"YYYY-MM-DD","station":"주유소","amount":원,"unitPrice":원,"liters":L,"odometer":km,"vehicle":"차량명 또는 번호판"} — 주유 기록 등록(사용자 확인 후 저장)',
    '- {"do":"add_maint","date":"YYYY-MM-DD","item":"정비항목","shop":"정비소","total":원,"odometer":km,"vehicle":"차량명"} — 정비 기록 등록(사용자 확인 후 저장)',
    '- {"do":"navigate","tab":"home|fuel|maint|calendar|manual|settings"} — 화면 이동',
    '- {"do":"select_vehicle","vehicle":"차량명 또는 번호판"} — 차량 전환',
    '- {"do":"export_xlsx"} — 엑셀 내보내기 / {"do":"export_json"} — JSON 백업',
    '- {"do":"open_quick"} — AI 빠른 입력 열기',
    '- {"do":"search_manual","query":"검색어"} — 설명서 검색',
    '규칙:',
    '1. 기록 등록(add_fuel/add_maint)은 사용자가 날짜·금액 등 구체 값을 말했을 때만. 없는 값은 넣지 마라.',
    '2. 날짜가 "오늘/어제" 등이면 기준일로 환산해라.',
    '3. 질문·상담이면 actions는 []로 두고 say에만 300자 이내로 답해라. 내 차 데이터가 있으면 근거로 써라.',
    '4. 여러 일을 한꺼번에 시키면 actions에 순서대로 담아라.',
    '5. 일정 완료는 로컬 전용이다. 완료했다고 말하거나 납부를 대행하지 마라. say는 해요체, 2문장 이내.'
  ].join('\n');

  async function geminiHandle(text, ctx) {
    const AI = global.AI;
    const key = AI.geminiKey();
    if (!key) return null;
    const v = global.CORE.vehicleScope(text, ctx.vehicles, ctx.vehicleId);
    if (!v) return null;
    if (questionWords.test(text) || global.LIBRARY.isLibraryQuery(text)) {
      const r = await AI.geminiChat(text, v.id);
      return { say: r.text, refs: r.refs, docRefs: r.docRefs, vehicleId: v.id, source: 'gemini', actions: [] };
    }
    const prompt = GEMINI_SYS
      + '\n\n[기준일] ' + ctx.today
      + '\n[차량 목록] ' + ctx.vehicles.map(v => v.name + '(' + v.plate + ', id=' + v.id + ')').join(', ')
      + '\n[현재 선택 차량 id] ' + ctx.vehicleId
      + '\n[내 차 데이터]\n' + AI.vehContext(v.id)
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
    const input = global.PARSER.parse(text, ctx);
    return {
      say: String(parsed.say || '').trim(),
      actions: normActions(parsed.actions, { ...ctx, vehicleId: v.id }).filter(a => !isWrite(a) || a.vehicleId === v.id).map(a => {
        if (!isWrite(a)) return a;
        // 모델이 현재 차량 헤더나 예상 km를 새 계기판 측정으로 복사하지 못하게 한다.
        const meter = { odometer: input.odometer ?? null, odometerEstimated: !!input.odometerGuess };
        return a.do === 'add_fuel' ? { ...a, ...meter, fillType: global.BOOK.parseFill(text) } :
          { ...a, ...meter, item: input.itemText || input.item || a.item, itemKey: input.itemKey || null, serviceAction: input.serviceAction || '' };
      }),
      source: 'gemini'
    };
  }

  /* ---------- 진입점: 로컬 우선 캐스케이드 ----------
     1. 로컬 엔진이 먼저 판단 → 확실하면(confident) 그대로 실행 (무료·즉시·오프라인)
     2. 애매할 때만 Gemini로 승격 → 성공하면 표현을 학습해 다음엔 로컬이 처리 */
  async function handle(text, ctx) {
    const managed = await manageReminder(text, ctx);
    if (managed) return managed;
    const local = localHandle(text, ctx);
    local.actions = normActions(local.actions, ctx);
    const hasKey = !!(global.AI && global.AI.geminiKey());
    if (local.confident || !hasKey) {
      if (!local.say && !local.actions.length) {
        local.say = '이해하지 못했습니다. 이렇게 말해 보세요.\n· "주유 탭 열어줘"\n· "11/28 5만원 예시주유소 주유 넣어줘"\n· "엑셀 내보내줘"';
      }
      return local;
    }
    try {
      const r = await geminiHandle(text, ctx);
      if (r && (r.say || r.actions.length)) {
        if (r.actions.length) learnPattern(text, r);
        return r;
      }
    } catch (e) {
      local.say = (local.say ? local.say + '\n\n' : '') + '⚠️ Gemini 연결 실패(' + e.message + ') — 오프라인 엔진으로 처리했습니다.';
      local.geminiError = e.message;
      if (!local.say.trim()) local.say = '이해하지 못했습니다. 조금 다르게 말해 주세요.';
      return local;
    }
    if (!local.say && !local.actions.length) local.say = '이해하지 못했습니다. 조금 다르게 말해 주세요.';
    return local;
  }

  const AGENT = { handle, manageReminder, localHandle, geminiHandle, normAction, normActions, isWrite, TABS, learnPattern, clearPatterns, patternCount, normKey };
  global.AGENT = AGENT;
  if (typeof module !== 'undefined' && module.exports) module.exports = AGENT;
})(typeof window !== 'undefined' ? window : globalThis);
