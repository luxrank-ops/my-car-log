/* 등록 일정의 상태 조회·완료 의도. 날짜/차량/대상 확인은 로컬에서만 한다.
   plan은 읽기 전용이며, 사용자 발화로 만든 단일 대상 계획만 apply로 반영한다. */
(function (global) {
  'use strict';
  const C = global.CORE;
  const compact = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s,.!?~]+/g, '');
  const payable = global.BOOK.payable;
  const status = r => global.BOOK.isFollowUp(r) ? global.BOOK.stages[r.followUp.stage] + ' · 공식 조회 ' + (r.followUp.checkedOn || '미확인') : r.completedAt ? (payable(r) ? '납부 완료' : '완료') + ' · 기록 ' + r.completedAt : '미완료 · 기한 ' + r.due + ' (' + C.ddayLabel(r.due) + ')';

  // 동작의 종결부만 본다. 고지서를 '확인했어'와 돈을 '납부했어'는 다른 보고다.
  const past = '(?:했(?:어(?:요)?|습니다|다|음)?|함|하였습니다|됐(?:어(?:요)?|습니다|다))';
  const done = '완료(?:' + past + '|(?:로)?(?:처리|표시|기록|변경)?해(?:줘|주세요))?';
  const paidReport = new RegExp('(?:납부|납입|지불|완납)(?:를|을)?(?:' + past + '|' + done + ')$|완납$|냈(?:어(?:요)?|습니다|다|음)$');
  const doneReport = new RegExp(done + '$');
  const taskReport = new RegExp('(확인|등록|해제|수리|처리)' + past + '$');
  const readOnlyWords = /[?？“”"‘’「」]|아직|미납|예정|않|아니|말아|말고|말라|취소|되돌|만약|예시|예를|하면|라면|거짓|는지|했나|했니|할까|어떻|언제|할게|해야|낼게|하려|했[다냐]고|라고|미완료|가정|묻|질문|아닌|고지서에|영수증에|(?:안|못)(?:냈|내|낸|했|하|한|납|완료|된|됐)/;
  const stripRequest = q => q.replace(/(?:(?:앱|일정|차계부|내역)(?:에도|에|을|를)?)?(?:반영|적용)해(?:줘|주세요)$/, '').replace(/했으니(?:까)?$|했는데$/, '했어');
  const stripIdentifiers = q => q.replace(/\d{4}-\d{2}-\d{2}|d-\d+일?|\d+원|[()[\]·:]/g, '');
  function completion(q) {
    if (paidReport.test(q)) return 'paid';
    if (doneReport.test(q)) return 'done';
    const m = q.match(taskReport);
    return m && m[1];
  }
  // 제목에서 구별되는 단어만 뽑는다. 통화·기한은 별도로 검증한다.
  function titleKeys(r) {
    const words = String(r.title).toLowerCase().replace(/[\d,]+\s*원/g, '').match(/[가-힣a-z0-9]+/g) || [];
    return words.filter(w => w.length >= 2 && !/^(납부|확인|등록|완료|처리|신청|수리|결제)$/.test(w))
      .flatMap(w => w.length >= 4 ? [w, w.slice(-3)] : [w]).sort((a, b) => b.length - a.length);
  }
  // 목적어 없는 보고인지 검사. 알 수 없는 항목명이 남으면 기한/금액이 맞아도 자동 처리하지 않는다.
  function isBare(s) {
    return !s.replace(/납부|완납|납입|지불|완료|하였습니다|했어요|했어|했습니다|했다|했음|했|냈어요|냈어|냈습니다|냈다|됐어|함|처리|표시|기록|변경|해줘|해주세요|확인|등록|해제|수리|일정|이거|그거|그건|그일|이일|돈|오늘|어제|방금|이미|제가|내가|인데|이제|그|이|다|로|를|을|는|은|의|에/g, '');
  }

  function plan(text, activeId, focus) {
    text = String(text || '').trim();
    if (!text) return null;
    const q = compact(text);
    const payment = /납부|완납|납입|냈[어습다음]|부담금/.test(q);
    const completedList = /완료(?:한|된)일정|완료내역|처리내역/.test(q);
    const schedule = /일정|할일|마감|알림/.test(q);
    const report = completion(stripRequest(stripIdentifiers(q)));
    const readOnly = !report || readOnlyWords.test(text.replace(/\s/g, ''));
    const v = C.vehicleScope(text, global.DB.vehicles(), activeId);
    if (!v) return (payment || schedule || report) ? { text: '대상 차량을 특정하지 못했습니다. 등록된 번호판 하나를 지정해 주세요. 변경한 일정은 없습니다.' } : null;
    const all = global.DB.reminders(v.id);
    const which = v.name + '(' + v.plate + ')';
    const dated = text.match(/\d{4}-\d{2}-\d{2}/);
    const dday = text.match(/d\s*-\s*(\d+)\s*일?/i);
    const amounts = text.match(/[\d,]+\s*원/g) || [];
    const money = amounts.map(compact);
    const subject = stripRequest(stripIdentifiers(compact(C.withoutVehicle(text, v))));
    // '자동차세 납부했어'를 유일한 다른 세금 일정으로 오인하지 않는다.
    const bare = isBare(readOnly ? subject.replace(/상태|기한|알려줘|여부|아직|언제|안|못/g, '') : subject);
    const named = all.filter(r => titleKeys(r).some(w => subject.includes(w)));
    const dueQuestion = /언제|기한|마감|완료|했|여부|상태|남았|냈|확인했/.test(q);
    // '보험 만기 언제야?'는 보험 중복 확인 일정이 아니라 실제 보험 기록에 대한 질문이다.
    const specific = named.some(r => titleKeys(r).some(w => subject.includes(w) && !/^(보험|정비|검사|주행거리|사진|차량)$/.test(w)));
    if (!payment && !schedule && !completedList && !(named.length && report) && !(specific && dueQuestion) && !(bare && report)) return null;
    if (global.LIBRARY.isLibraryQuery(text)) return null;

    // 일반 일정 조회와 특정 항목의 상태 조회를 구분한다.
    if ((schedule || completedList) && !report && !named.length && !payment && !dated && !dday) {
      const rows = all.filter(r => completedList ? r.completedAt : !r.completedAt).sort((a, b) => String(a.due).localeCompare(String(b.due)));
      return { vehicleId: v.id, text: which + (completedList ? ' 완료한 일정' : ' 미완료 등록 일정') + '\n' +
        (rows.length ? rows.map(r => '· ' + r.title + ' — ' + status(r)).join('\n') : '해당 일정이 없습니다.'),
        focus: rows.length === 1 ? { vehicleId: v.id, id: rows[0].id } : null };
    }

    let hits = named;
    if (!hits.length && bare) {
      const last = focus && focus.vehicleId === v.id && all.find(r => r.id === focus.id);
      hits = last ? [last] : (payment || dated || dday || money.length ? all : []);
    }
    if (payment && named.length < 2) hits = hits.filter(payable);
    if (dated) hits = hits.filter(r => r.due === dated[0]);
    if (dday) hits = hits.filter(r => C.dday(r.due) === Number(dday[1]));
    if (money.length) hits = hits.filter(r => {
      const amount = global.BOOK.amountOf(r);
      return money.length === 1 && (amount ? C.parseNum(money[0]) === amount : named.includes(r) && payable(r));
    });
    if (hits.length !== 1) {
      const detail = hits.length ? '후보가 여러 건입니다. 일정 이름과 기한(YYYY-MM-DD)을 함께 말해 주세요.\n' + hits.map(r => '· ' + r.title + ' (' + r.due + ')').join('\n')
        : '어떤 일정인지 확인할 수 없습니다. 차량명과 홈에 표시된 일정 이름을 함께 말해 주세요.';
      return { vehicleId: v.id, text: which + ' · ' + detail + '\n변경한 일정은 없습니다.' };
    }
    const r = hits[0];
    const rest = titleKeys(r).reduce((s, key) => s.replaceAll(key, ''), subject);
    const sameAction = report === 'done' || (payable(r) ? report === 'paid' : report === '처리' || (report && r.title.includes(report)));
    const canComplete = !global.BOOK.isFollowUp(r) && !readOnly && isBare(rest) && sameAction && !(payable(r) && report === 'done' && /확인|등록|수리/.test(rest));
    const expense = global.DB.paymentFor(v.id, r.id);
    const costNote = !expense ? '' : '\n지출: ' + (expense.vehicleId ? global.DB.vehicle(expense.vehicleId).name : '차량 배정 대기') + ' · ' + (expense.amount ? C.won(expense.amount) : '금액 미확인');
    return { vehicleId: v.id, focus: { vehicleId: v.id, id: r.id }, bookLink: expense ? { type: 'expense', vid: v.id, id: expense.id } : null, completeId: canComplete ? r.id : null,
      amount: money.length === 1 ? C.parseNum(money[0]) : null, date: /어제/.test(subject) ? C.addDays(C.todayISO(), -1) : C.todayISO(),
      text: which + ' · ' + r.title + '\n앱 기록: ' + status(r) + (r.completedAt ? ' (원래 기한 ' + r.due + ')' : '') + costNote +
        (!readOnly && !canComplete ? '\n완료한 작업을 특정하지 못해 변경하지 않았습니다.' : '') };
  }

  async function apply(p) {
    const { reminder: r, changed, expense } = await global.DB.setReminderDone(p.vehicleId, p.completeId, true, p);
    const v = global.DB.vehicles().find(v => v.id === r.vehicleId);
    const label = payable(r) ? '납부 완료' : '완료';
    let text = v.name + '(' + v.plate + ') · ' + r.title + '\n' + (changed
      ? label + '로 기록했습니다. 브리핑과 챙길 일정에서 제외했습니다.'
      : '이미 ' + label + '로 기록된 일정입니다. 중복 반영하지 않았습니다.');
    const next = global.DB.reminders(v.id).filter(it => !it.completedAt).sort((a, b) => String(a.due).localeCompare(String(b.due)))[0];
    if (next) text += '\n남은 일정: ' + next.title + ' (' + next.due + ')';
    const focus = { ...p.focus };
    let bookLink;
    if (expense) {
      bookLink = { type: 'expense', vid: v.id, id: expense.id };
      if (!expense.vehicleId) { text += '\n비용은 어느 차에 넣을까요? 차 이름으로 답하거나 지출·영수증을 열어 주세요. 배정 전에는 정산하지 않습니다.'; focus.paymentId = expense.id; }
      else text += global.BOOK.completeExpense(expense) ? '\n' + global.DB.vehicle(expense.vehicleId).name + ' 지출 ' + C.won(expense.amount) + ' · ' + expense.date : '\n납부 금액 확인 대기 · 정산에서 제외했습니다.';
      text += '\n앱에 남긴 기록이며 실제 결제를 실행하지 않습니다.';
    }
    return { text, vehicleId: v.id, focus, changed, bookLink };
  }
  global.TASKS = { plan, apply, status };
})(typeof window !== 'undefined' ? window : globalThis);
