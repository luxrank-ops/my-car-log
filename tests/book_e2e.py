#!/usr/bin/env python3
"""모바일 PWA에서 고지서→납부→정산, 주유 3입력경로, 인쇄 전용 DOM, 수리 후속과 오프라인 재실행."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from e2e import start_server


def run(browser, url):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, timezone_id='Asia/Seoul', locale='ko-KR')
    p = ctx.new_page()
    errors = []
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.clock.set_fixed_time('2026-11-29T12:00:00+09:00')
    p.goto(url)
    expect(p.locator('#app')).to_be_visible()
    p.wait_for_function('!!navigator.serviceWorker.controller')
    ctx.set_offline(True)  # .ics·PDF·업로드·정산·조회 모두 외부 호출 불필요
    close = lambda: p.locator('#sheet .sheet-head [data-close]').click()
    tab = lambda name: p.click(f'[data-tab="{name}"]')
    car = lambda name: p.click(f'[data-act="vehicle"][data-id="{name}"]')

    def ask(text, answer, agent=True):
        field = '#agentInput' if agent else '#chatInput'
        p.fill(field, text)
        p.press(field, 'Enter')
        msg = p.locator(('#agentLog' if agent else '#chatLog') + ' .msg.a').last
        expect(msg).to_contain_text(answer)
        return msg

    p.click('#homeLibrary button'); p.click('#sheetFoot [data-act="lib-edit"]')
    notice = '91머4445 환경개선부담금 고지서\n발행일 2026-11-02 · 납부기한 2026-11-30 · 납부 금액 12,520원'
    p.set_input_files('#docFile', {'name': '부담금.txt', 'mimeType': 'text/plain', 'buffer': notice.encode()})
    expect(p.locator('#docPreview')).to_contain_text('콜로라도'); expect(p.locator('#docVehicle')).to_have_value('')
    p.select_option('#docVehicle', 'colorado'); p.click('#docSave')
    expect(p.locator('#sheetTitle')).to_have_text('일정 초안 검토'); expect(p.locator('#docTask')).to_have_value('r_col_tax')
    expect(p.locator('#sheetBody')).to_contain_text('기존 일정 연결 추천'); assert p.evaluate('DB.reminders("colorado").length') == 3
    assert p.evaluate('DB.documents("colorado")[0].reminderId === null && DB.expenses().length === 0')
    p.click('#linkSave'); expect(p.locator('#docLink')).to_have_text('연결 변경')
    with p.expect_download() as dl:
        p.click('#sheetBody [data-act="book-calendar"]')
    data = Path(dl.value.path()).read_bytes()
    assert all(v in data for v in [b'DTSTART;VALUE=DATE:20261130\r\n', b'TRIGGER:-P7D\r\n', b'TRIGGER:-P1D\r\n'])
    close(); print('PASS 고지서 차량 수정·기존 일정 추천·확인 전 무변경·알림 2개 .ics 다운로드', flush=True)

    car('colorado'); p.click('#agentFab')
    ask('환경개선부담금 12,520원 냈어', '비용은 어느 차에 넣을까요?')
    ask('환경개선부담금 12,520원 냈어', '중복 반영하지 않았습니다')
    assert p.evaluate('BOOK.monthly().total') == 122000
    msg = ask('레이에 넣어줘', '레이 지출에 12,520원')
    msg.locator('[data-act="book-expense"]').click(); expect(p.locator('#expVehicle')).to_have_value('ray')
    expect(p.locator('#sheetBody')).to_contain_text('부담금.txt')
    p.set_input_files('#expFile', {'name': '납부영수증.txt', 'mimeType': 'text/plain', 'buffer': '납부 영수증 12,520원'.encode()})
    p.click('#expSave'); expect(p.locator('#sheetTitle')).to_have_text('월별 차량 정산')
    expect(p.locator('.book-summary')).to_contain_text('134,520원'); expect(p.locator('.book-summary')).to_contain_text('세금 12,520원 증가')
    assert p.evaluate('DB.documents("colorado").length === 2 && DB.documents("ray").length === 0 && DB.expenses().length === 1')
    close(); p.click('#agentClose'); tab('manual')
    report = ask('이번 달 세 대에 얼마 썼어?', '134,520원', False)
    expect(report).to_contain_text('콜로라도 0원'); expect(report).to_contain_text('원/km: 자료 부족')
    report.locator('[data-act="book-month"]').click(); p.click('#newExpense'); p.select_option('#expVehicle', 'impala')
    p.fill('#expTitle', '공영주차장'); p.fill('#expAmount', '3000'); p.click('#expSave')
    expect(p.locator('.book-summary')).to_contain_text('137,520원'); p.fill('#bookMonth', '2026-10')
    expect(p.locator('.book-summary')).to_contain_text('531,344원'); close()
    print('PASS 두 비서·다른 차량 귀속·영수증 원본 연결·전월 정산·독립 주차 지출', flush=True)

    history = ask('레이 브레이크 이력 보여줘', 'BK0420-2026-3-005334', False)
    history.locator('[data-act="book-history"]').click(); expect(p.locator('#servicePaper section')).to_have_count(4)
    expect(p.locator('#servicePaper')).not_to_contain_text('26라2388'); expect(p.locator('#servicePaper')).not_to_contain_text('발전기')
    p.evaluate('window.print = () => { window.printRequested = true; }'); p.click('#histPrint'); assert p.evaluate('window.printRequested')
    p.emulate_media(media='print'); expect(p.locator('#historyPrint')).to_be_visible(); expect(p.locator('#app')).not_to_be_visible(); expect(p.locator('#sheet')).not_to_be_visible()
    printed = p.locator('body').inner_text(); assert '2026-11-25' in printed and '140,895km' in printed and '콜로라도' not in printed and '무상수리' not in printed
    assert p.pdf(format='A4').startswith(b'%PDF-'); p.emulate_media(media='screen'); close()
    assert p.locator('#historyPrint article').count() == 0; print('PASS 정비소용 관련 4항목만 표시·인쇄 매체 격리·PDF 렌더링', flush=True)

    car('impala'); tab('fuel'); p.click('#fuelSummary [data-act="add-fuel"]'); p.fill('#ff_date', '2026-11-03')
    p.fill('#ff_odo', '101000'); p.fill('#ff_liters', '5'); p.fill('#ff_amount', '10000'); p.select_option('#ff_fill', 'full'); p.click('[data-act="save-fuel"]')
    p.click('#quickBoxFuel [data-act="quick"]'); p.fill('#qiText', '11/10 임팔라 부분 주유 10L 2만원 송산주유소'); p.click('[data-act="qi-analyze"]')
    expect(p.locator('#ff_fill')).to_have_value('partial'); p.click('[data-act="qi-save"]')
    p.click('#agentFab'); p.fill('#agentInput', '11/24 임팔라 주유 20L 4만원 101360km 등록'); p.press('#agentInput', 'Enter')
    expect(p.locator('.acard select')).to_have_value('unknown'); p.select_option('.acard select', 'full'); p.click('[data-act="agent-ok"]'); p.click('#agentClose')
    expect(p.locator('#fuelList')).to_contain_text('12km/L'); assert p.evaluate('AI.fuelStats("impala").avgEco') == 12
    assert p.evaluate('AI.fuelStats("impala").totalAmount') == 70000
    print('PASS 직접·빠른·비서 카드 입력 가득→부분→가득 / 정확한 연비와 비용', flush=True)

    tab('home'); p.click('#homeBook [data-act="book-follow"]'); expect(p.locator('#sheetBody')).to_contain_text('무상수리'); expect(p.locator('#sheetBody')).to_contain_text('마지막 공식 조회: 미확인')
    expect(p.locator('#sheetBody a')).to_have_attribute('href', 'https://www.car.go.kr/ri/recall/list.do'); p.click('#sheetBody [data-act="book-follow-edit"]')
    p.select_option('#fuStage', 'booked'); p.fill('#fuBooked', '2026-12-04'); p.fill('#fuChecked', '2026-11-29'); p.fill('#fuResult', '직접 확인: 제작사 문의 안내'); p.click('#fuSave')
    expect(p.locator('#sheetBody')).to_contain_text('예약일: 2026-12-04'); close(); expect(p.locator('#dueCard')).to_contain_text('예약 ·')
    p.reload(); expect(p.locator('#app')).to_be_visible(); p.click('#homeBook [data-act="book-follow"]'); p.click('#sheetBody [data-act="book-follow-edit"]')
    expect(p.locator('#fuStage')).to_have_value('booked'); expect(p.locator('#fuChecked')).to_have_value('2026-11-29'); p.select_option('#fuStage', 'done'); p.click('#fuSave')
    expect(p.locator('#sheetBody')).to_contain_text('조치 완료'); expect(p.locator('#sheetBody')).to_contain_text('직접 확인: 제작사 문의 안내'); close()
    car('colorado'); p.locator('#dueCard summary').click(); p.locator('#dueCard details [data-act="task-toggle"]').click(); p.click('#confirmYes')
    expect(p.locator('#briefingCard')).to_contain_text('환경개선부담금'); assert p.evaluate('BOOK.monthly().amounts.tax') == 0
    assert p.evaluate('DB.documents("colorado").length') == 2
    print('PASS 오프라인 재실행·조회 결과/수리 상태 분리·연결 지출 되돌리기와 증빙 보존', flush=True)
    assert not errors, errors
    ctx.close()


if __name__ == '__main__':
    server = start_server(0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            run(browser, 'http://127.0.0.1:%d/' % server.server_address[1]); browser.close()
    finally:
        server.shutdown()
