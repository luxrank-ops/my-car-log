/* 국내 사양별 정비 기준. 숫자가 없는 조건부 작업에 임의 거리/기간을 부여하지 않는다.
   출처와 적용 범위: docs/maintenance.md. PDF 자체는 저장하거나 외부로 차량 정보를 보내지 않는다. */
(function (global) {
  'use strict';
  const gm = 'https://www.chevrolet.co.kr/content/dam/chevrolet/as/kr/ko/index/owner-manuals/02-pdfs/';
  const profiles = {
    ray: { label: '레이 2013형 · 1.0 MPI', source: '2013 레이 사용설명서 (공개 사본)', url: 'https://carmanualsclub.com/files/cbf4d09517e48eb2743fa3ad07059b13cba7965594ca268bb1c2e6dc452112a4.pdf' },
    colorado: { label: '리얼 뉴 콜로라도 2022형 · 3.6 4WD', source: '쉐보레 코리아 · 리얼 뉴 콜로라도 「서비스 및 정비」', url: gm + 'real-new-colorado/10-service-maintenance.pdf' },
    impala: { label: '국내 임팔라 · 2.5 6AT', source: '쉐보레 코리아 · 임팔라 「서비스 및 정비」', url: gm + 'impala/11-service-maintenance.pdf' }
  };
  const rule = (item, action, km, months, page, extra) => ({ item, action, km, months, page, ...extra });
  function rules(profile, severe) {
    if (profile === 'ray') return [
      rule('engine_oil', 'replace', severe ? 7500 : 15000, severe ? 6 : 12, severe ? '7-23' : '7-11', { note: '카파 1.0 MPI 기준. 터보(TCI) 주기와 다릅니다.' }),
      rule('daily_check', 'inspect', null, null, '2-2~3, 7-7~8', { when: '운행 전', note: '운행하는 날 출발 전 오일·브레이크액·냉각수량, 누유, 타이어 상태 등을 확인하세요.' }),
      rule('cabin_filter', 'replace', null, null, '7-34~35', { unverified: true, note: '공개 사본의 필터 절은 항목명과 적용 조건의 대조가 필요합니다. 보유 설명서에서 확인하기 전까지 고정 거리로 알리지 않습니다.' })
    ];
    if (profile !== 'colorado' && profile !== 'impala') return [];
    const col = profile === 'colorado', oil = col ? '375쪽' : '370쪽', check = col ? '376~377쪽' : '370~371쪽';
    const table = col ? (severe ? '380~382쪽' : '378~379쪽') : (severe ? '374~375쪽' : '372~373쪽');
    const uncertainKm = col && severe, dusty = !col && severe;
    const timeOnly = uncertainKm ? { kmUnverified: true, note: '이 가혹 조건 표의 거리 열은 보유 설명서로 확인하세요. 앱은 확인된 기간만 계산합니다.' } : {};
    const rows = [
      rule('daily_check', 'inspect', null, null, col ? '373~374쪽' : '368쪽', { when: '운행 전', note: '시야·등화장치, 누유·액량, 타이어 등을 운행 전에 확인하세요. 앱은 운행 여부를 알지 못합니다.' }),
      rule('oil_level', 'inspect', 12000, null, (col ? '375쪽' : '369쪽') + ', ' + check, { note: '매 주유 시에도 오일 레벨을 확인합니다. 고정 거리는 위치 교환 시 필수 점검 기준이며 오일 교체 주기가 아닙니다.' }),
      rule('engine_oil', 'replace', null, 12, oil, { monitor: true, note: '계기판에 오일 교환 메시지가 뜨면 1,000km 이내, 표시가 없어도 연 1회 이상 교환. 앱은 계기판에 연결되지 않습니다.' }),
      rule('owner_check', 'inspect', 12000, 1, (col ? '375쪽' : '369쪽') + ', ' + check, { note: '매월, 그리고 12,000km 필수 점검 때 타이어 공기압·마모와 워셔액 수위를 확인하세요.' }),
      rule('tire', 'rotate', 12000, null, check, { note: '타이어를 새것으로 교체하는 주기가 아닙니다. 위치 교환 때 냉각수·누유·브레이크·조향 및 하체·연료 및 배기 계통 등도 점검합니다. 이 행을 기록해도 다른 점검을 완료 처리하지 않습니다.' }),
      rule('brake_pad', 'inspect', 12000, null, check, { label: '브레이크 시스템', note: '마모·이상 여부를 점검합니다. 거리만으로 패드 교체를 판정하지 않습니다.' }),
      rule('wiper', 'inspect', 5000, 6, (col ? '375쪽' : '369쪽') + ', ' + table, { inspectAfterReplace: true, note: '매 오일 교환 시에도 블레이드를 살펴보고, 필요한 경우에만 교체합니다.' }),
      rule('brake_fluid', 'replace', col ? null : 72000, col ? (severe ? 24 : 60) : 36, table),
      rule('cabin_filter', col ? 'inspect' : 'replace', col ? 12000 : 10000, col ? 12 : 6, col ? '376쪽, ' + table : table, { inspectAfterReplace: col, note: col ? '본문은 점검 후 필요시 교환, 정비표는 같은 주기에 교체 표기. 상태와 보유 설명서를 확인하세요.' : '공기질·먼지·악취에 따라 앞당길 수 있습니다.' }),
      rule('air_filter', 'inspect', 12000, dusty ? null : 12, check + ', ' + table, { inspectAfterReplace: true, note: '위치 교환 시 12,000km 점검.' + (dusty ? ' 먼지·비포장 조건은 오일 교환 시마다 필터 교환을 확인하세요.' : ' 별도 각주는 19,000km 또는 1년 점검으로, 빠른 거리와 연 1회를 적용합니다.' + (col ? ' 먼지가 많은 환경에서는 매 오일 교환 시에도 점검하세요.' : '')) }),
      rule('air_filter', 'replace', dusty ? null : 72000, dusty ? null : 48, table, { note: dusty ? '먼지·비포장도로에서 자주 운행하면 엔진오일 교환 시마다 또는 필요시 더 자주 교환합니다.' : '먼지가 많으면 상태를 더 자주 확인합니다.' }),
      rule('trans_fluid', 'replace', !col && severe ? 72000 : null, null, table, { unverified: uncertainKm, note: col ? '고정 거리 미반영. 가혹 조건에서 변속기 오일·필터 교환 거리는 보유 설명서로 확인하세요.' : severe ? '가혹 조건 교환 주기입니다.' : '통상 조건은 정기 교환 대상이 아닙니다. 누유·변속 이상 시 점검하세요.' })
    ];
    // 콜로라도 가혹 조건 표에서 거리 열이 불명확한 항목은 통상 수치를 복사하지 않는다.
    rows.push(rule('coolant', 'replace', uncertainKm ? null : 240000, 60, table, timeOnly), rule('drive_belt', 'inspect', uncertainKm ? null : 240000, 120, table, timeOnly));
    const confirm = uncertainKm ? { unverified: true, note: '가혹 조건 표의 거리 열을 보유 설명서에서 확인한 뒤 내 설명서 주기에 입력하세요.' } : {};
    rows.push(rule('spark_plug', 'replace', uncertainKm ? null : 156000, null, table, confirm), rule('evap', 'inspect', uncertainKm ? null : 72000, null, table, confirm));
    rows.push(rule('chassis', 'inspect', 12000, col ? 12 : null, check), rule('shift_lock', 'inspect', 12000, col ? null : 12, col ? check : '369~370쪽'));
    if (!col) rows.push(rule('hood_strut', 'inspect', 120000, null, table, { note: '표의 120,000km 체크 지시. 상태와 교체 필요 여부를 확인합니다.' }));
    if (col) {
      rows.push(rule('hood_strut', 'replace', uncertainKm ? null : 120000, 120, table, timeOnly), rule('ac_dryer', 'replace', null, 84, '376쪽'));
      rows.push(rule('transfer_case', 'replace', uncertainKm ? null : 156000, null, table, { ...confirm, note: '4WD 트랜스퍼 케이스. 디퍼렌셜 오일과 다른 항목입니다.' + (confirm.note || '') }));
    }
    return rows;
  }
  global.SERVICE_RULES = { profiles, rules };
})(typeof window !== 'undefined' ? window : globalThis);
