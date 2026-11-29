#!/usr/bin/env python3
"""모바일 달력: 실제 클릭/저장/다운로드, SW 오프라인 재실행. 외부 캘린더 계정이나 API 불필요."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from e2e import start_server


def run(browser, url):
    ctx = browser.new_context(viewport={'width': 375, 'height': 812}, timezone_id='Asia/Seoul', locale='ko-KR', is_mobile=True, has_touch=True)
    p = ctx.new_page()
    errors = []
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.clock.set_fixed_time('2026-11-29T00:15:00+09:00')  # UTC는 아직 28일
    p.goto(url + 'index.html#calendar')
    view, details, sheet = p.locator('#view-calendar'), p.locator('#calDay'), p.locator('#sheet')
    expect(view).to_be_visible(); p.wait_for_function('!!navigator.serviceWorker.controller'); ctx.set_offline(True)
    tab = lambda name: p.click(f'#tabbar [data-tab="{name}"]')
    car = lambda vid: p.click(f'#vehTabs [data-act="vehicle"][data-id="{vid}"]')
    fleet = lambda: p.click('#vehTabs [data-act="cal-fleet"]')
    date = lambda d: view.locator(f'#calGrid [data-date="{d}"]')
    kind = lambda k: view.locator(f'[data-act="cal-filter"][data-kind="{k}"]').click()
    close = lambda: sheet.locator('.sheet-head [data-close]').click()
    selected = lambda: view.locator('#calGrid [aria-pressed="true"]').get_attribute('data-date')
    def jump(m):
        view.locator('[data-act="cal-jump"]').click(); p.fill('#calMonth', m); p.click('[form="calJumpForm"]'); expect(sheet).to_be_hidden()
    def entry(id):
        return details.locator('article').filter(has=p.locator(f'[data-id="{id}"]'))

    assert selected() == '2026-11-29'; expect(date('2026-11-29')).to_have_attribute('aria-current','date')
    expect(view.locator('.cal-tally')).to_have_text('일정 1건 · 기록 2건'); assert p.evaluate('DB.expenses().length') == 0
    view.locator('.cal-near').click(); expect(details).to_contain_text('정비 무상보증 만료 (4건)')
    car('colorado'); fleet(); jump('2026-10'); date('2026-10-26').click(); kind('maint')
    expect(details.locator('article')).to_have_count(4); entry('m_ray_2610_3').locator('[data-act="cal-record"]').click()
    expect(p.locator('#sheetTitle')).to_have_text('정비 기록 수정'); expect(p.locator('#sheetBody')).to_contain_text('레이'); assert p.evaluate('APP.S.vid') == 'ray'
    close(); tab('calendar'); kind('fuel'); date('2026-10-11').click(); entry('f_ray_05').locator('button').click()
    expect(p.locator('#sheetTitle')).to_have_text('주유 기록 수정'); close(); tab('calendar'); car('colorado'); expect(details.locator('article')).to_have_count(0)
    print('PASS 현지 오늘 · 월별 점/필터 · 전체 차량 기록에서 정확한 원본 열기 (조회만으로 변경 없음)', flush=True)

    fleet(); view.locator('[data-act="cal-add"]').click(); expect(p.locator('#calVehicle')).to_have_value(''); expect(p.locator('#calDate')).to_have_value('2026-10-11')
    title = '주차요금 납부 확인 <b>예약</b>'
    p.fill('#calTitle', title); p.fill('#calDate','2026-11-30'); p.fill('#calTime','14:30'); p.fill('#calNote','부산에서 만나기')
    p.click('#calSave'); assert p.locator('#calVehicle').evaluate('e=>!e.validity.valid'); assert not p.evaluate('DB.reminders().some(BOOK.isAppointment)')
    p.select_option('#calVehicle','colorado'); p.click('#calSave'); expect(sheet).to_be_hidden()
    assert selected() == '2026-11-30'; expect(view.locator('[data-act="cal-filter"][aria-pressed="true"]')).to_have_attribute('data-kind','plan')
    id = details.locator('[data-act="cal-edit"]').get_attribute('data-id'); own = entry(id)
    expect(own).to_contain_text(title); expect(own).to_contain_text('14:30'); expect(own).to_contain_text('콜로라도'); expect(own.locator('h3 b')).to_have_count(0)
    own.locator('[data-act="task-toggle"]').click(); expect(own.locator('.cal-done')).to_be_visible(); assert p.evaluate('DB.expenses().length') == 0
    own.locator('[data-act="task-toggle"]').click(); own.locator('[data-act="cal-edit"]').click()
    expect(p.locator('#calVehicle')).to_be_disabled(); p.fill('#calDate','2027-01-07'); p.fill('#calTime','09:10'); p.click('#calSave'); expect(sheet).to_be_hidden()
    assert selected() == '2027-01-07'; expect(own).to_contain_text('09:10'); expect(own).to_contain_text('부산에서 만나기')
    with p.expect_download() as download: own.locator('[data-act="book-calendar"]').click()
    ics = Path(download.value.path()).read_text(); assert 'DTSTART:20270107T091000' in ics and 'DTSTART;VALUE=DATE' not in ics and ics.count('BEGIN:VALARM') == 2
    p.reload(); expect(view).to_be_visible(); car('colorado'); tab('home'); p.click('#dueCard [data-act="cal-open"][data-date="2027-01-07"]')
    expect(own).to_contain_text(title); expect(own.locator('.cal-done')).to_have_count(0)
    car('ray'); expect(details.locator('article')).to_have_count(0); fleet(); expect(own).to_have_count(1)
    print('PASS 오프라인 차량 지정 → 시각 일정 등록·완료/취소·다른 달로 수정 → 실제 .ics · 재실행/홈 D-day 연결', flush=True)

    # 기존 자료실 문서를 새 일정에 연결한 상태에서 삭제: 연결만 해제하고 근거 원본은 보존한다.
    p.evaluate('''async id => { const d = await DB.saveDocument('colorado', {title:'예약 안내문',text:'접수처 1층'});
        await DB.linkDocument('colorado',d.id,id); APP.renderAll(); }''',id)
    own.get_by_role('button',name='📁 예약 안내문').click(); expect(p.locator('#sheetTitle')).to_have_text('예약 안내문'); close()
    own.locator('[data-act="cal-remove"]').click(); sheet.locator('#sheetFoot [data-close]').click(); expect(own).to_have_count(1)
    own.locator('[data-act="cal-remove"]').click(); p.click('#confirmYes'); expect(own).to_have_count(0)
    assert p.evaluate('DB.documents("colorado")[0].reminderId === null && DB.documents("colorado")[0].text === "접수처 1층"')
    print('PASS 일정에서 연결 자료 열기 · 삭제 확인/취소 · 삭제 후 자료 보존', flush=True)

    jump('2026-11'); date('2026-11-30').click(); tax = entry('r_col_tax'); expect(tax).to_contain_text('다른 차량분')
    tax.locator('[data-act="task-toggle"]').click(); expect(p.locator('#expVehicle')).to_have_value(''); p.select_option('#expVehicle','ray'); p.click('#expSave')
    expect(p.locator('#sheetTitle')).to_have_text('월별 차량 정산'); close(); expect(tax.locator('.cal-done')).to_be_visible()
    car('ray'); date('2026-11-29').click(); kind('expense'); expect(details).to_contain_text('12,520원'); expect(details).to_contain_text('레이')
    details.locator('[data-act="book-expense"]').click(); expect(p.locator('#expVehicle')).to_have_value('ray'); expect(sheet).to_contain_text('연결 일정 · 콜로라도'); close()
    car('colorado'); kind('all'); date('2026-11-30').click(); tax.locator('[data-act="task-toggle"]').click(); p.click('#confirmYes'); expect(tax.locator('.cal-done')).to_have_count(0)
    assert p.evaluate('DB.expenses().length') == 0
    print('PASS 달력에서 원래 납부 흐름 사용 · 비용 차량/실제 지출일과 기한 분리 · 되돌리기', flush=True)

    jump('2028-10'); fleet(); expect(view.locator('.cal-unscheduled')).to_contain_text('날짜 미정'); expect(view.locator('.cal-unscheduled')).to_contain_text('180,000km')
    expect(view.locator('#calGrid .cal-dots i')).to_have_count(0); expect(view.locator('.cal-unscheduled [data-act="svc-calendar"]')).to_have_count(0)
    view.locator('.cal-unscheduled [data-act="svc-go"]').click(); expect(p.locator('#consumableBox [data-key="order:brake_fluid:replace"]')).to_have_attribute('open',''); assert p.evaluate('APP.S.vid') == 'ray'
    tab('calendar'); jump('2028-02'); date('2028-02-29').click(); p.keyboard.press('ArrowRight'); assert selected() == '2028-03-01'
    p.keyboard.press('ArrowLeft'); assert selected() == '2028-02-29'; expect(date('2028-02-29')).to_be_focused()
    view.locator('[data-act="cal-today"]').click(); assert selected() == '2026-11-29'
    p.clock.set_fixed_time('2026-12-01T00:01:00+09:00'); p.evaluate('dispatchEvent(new Event("focus"))'); assert selected() == '2026-12-01'
    view.locator('[data-act="cal-prev"]').click(); assert selected() == '2026-11-01'; view.locator('[data-act="cal-next"]').click(); assert selected() == '2026-12-01'
    for width in (320,390,430):
        p.set_viewport_size({'width':width,'height':812}); assert p.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert not errors, errors
    print('PASS 월 권장과 날짜 확정 구분 · 정비 원본 이동 · 윤년/월 경계 키보드 이동 · 로컬 자정과 모바일 너비', flush=True)
    ctx.close()


if __name__ == '__main__':
    server = start_server(0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            run(browser, 'http://127.0.0.1:%d/' % server.server_address[1]); browser.close()
    finally:
        server.shutdown()
