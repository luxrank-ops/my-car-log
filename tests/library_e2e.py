#!/usr/bin/env python3
"""차량 자료실과 비서의 실제 UI → IndexedDB → 오프라인 재실행 검증."""
from pathlib import Path
import json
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
    p.locator('[data-act="vehicle"][data-id="colorado"]').click()
    expect(p.locator('#briefingCard')).to_contain_text('환경개선부담금 12,520원 납부 D-1')
    p.locator('#homeLibrary button').click()
    p.locator('#sheetFoot [data-act="lib-edit"]').click()
    original = '환경개선부담금 고지서\n담당 창구는 별관 17번입니다.\n납부 확인은 별도입니다.'
    p.set_input_files('#docFile', {'name': '고지서.txt', 'mimeType': 'text/plain', 'buffer': original.encode()})
    expect(p.locator('#docText')).to_have_value(original)
    p.fill('#docTitle', '11월 고지서')
    p.click('#docSave')
    p.locator('.doc-row').click()
    with p.expect_download() as event:
        p.click('#docDownload')
    download = event.value
    assert download.suggested_filename == '고지서.txt' and Path(download.path()).read_bytes() == original.encode()
    p.click('#docLink'); p.select_option('#docTask', 'r_col_tax'); p.click('#linkSave')
    expect(p.locator('#sheetBody')).to_contain_text('연결 일정: 환경개선부담금')
    p.locator('#sheetPanel .sheet-head [data-close]').click()
    expect(p.locator('#dueCard [data-act="lib-view"]')).to_have_text('📁 11월 고지서')
    print('PASS 파일 업로드 → 본문·원본 검증 → 차량 일정에 자료 연결')

    p.click('[data-tab="manual"]'); p.fill('#chatInput', '담당 창구 어디야?'); p.press('#chatInput', 'Enter')
    expect(p.locator('#chatLog .msg.a').last).to_contain_text('별관 17번')
    p.locator('#chatLog [data-act="lib-view"]').click()
    expect(p.locator('#sheetTitle')).to_have_text('11월 고지서')
    p.locator('#sheetPanel .sheet-head [data-close]').click()
    p.locator('[data-act="vehicle"][data-id="ray"]').click()
    expect(p.locator('#manualLibrary')).to_contain_text('자료 0건')
    expect(p.locator('#chatLog')).not_to_contain_text('별관 17번')
    p.click('#agentFab'); p.fill('#agentInput', '레이 저장소에 고지서 있어?'); p.press('#agentInput', 'Enter')
    expect(p.locator('#agentLog .msg.a').last).to_contain_text('등록된 자료가 없습니다')
    p.fill('#agentInput', '콜로라도 고지서 담당 창구는?'); p.press('#agentInput', 'Enter')
    expect(p.locator('#agentLog .msg.a').last).to_contain_text('별관 17번')
    p.click('#agentClose')
    print('PASS 두 채팅의 출처 열람, 차량 전환 시 격리, 명시 차량 검색')

    p.click('[data-tab="settings"]'); p.click('#btnAddVehicle')
    p.fill('#vf_plate', '99가0009'); p.fill('#vf_name', '새 밴'); p.click('[data-act="save-vehicle"]')
    p.click('[data-tab="home"]'); p.locator('#homeLibrary button').click(); p.locator('#sheetFoot [data-act="lib-edit"]').click()
    p.fill('#docTitle', '주차권 안내'); p.fill('#docText', '주차권 수령 위치는 서관입니다.'); p.click('#docSave'); p.locator('.doc-row').click()
    p.click('#docLink'); p.select_option('#docTask', 'new'); p.fill('#docTaskTitle', '주차권 수령 확인'); p.fill('#docDue', '2026-12-01'); p.click('#linkSave')
    expect(p.locator('#sheetBody')).to_contain_text('주차권 수령 확인')
    p.locator('#sheetPanel .sheet-head [data-close]').click()
    expect(p.locator('#dueCard')).to_contain_text('D-2'); expect(p.locator('#dueCard')).not_to_contain_text('환경개선부담금')
    print('PASS 신규 차량 저장소 → 자료에서 새 일정 생성 → 홈 D-day')

    p.locator('[data-act="vehicle"][data-id="colorado"]').click()
    p.wait_for_function('!!navigator.serviceWorker.controller')
    ctx.set_offline(True)
    p.click('#agentFab')
    for text, reply in [('환경개선부담금 납부 완료했어?', '미완료'), ('납부 완료했어', '납부 완료로 기록했습니다'), ('납부 완료했어', '중복 반영하지 않았습니다')]:
        p.fill('#agentInput', text); p.press('#agentInput', 'Enter')
        expect(p.locator('#agentLog .msg.a').last).to_contain_text(reply)
    p.click('#agentClose')
    expect(p.locator('#briefingCard')).not_to_contain_text('환경개선부담금'); expect(p.locator('#briefingCard')).to_contain_text('압류 해제 확인')
    p.reload(); expect(p.locator('#app')).to_be_visible()
    expect(p.locator('#homeLibrary')).to_contain_text('자료 1건')
    expect(p.locator('#dueCard summary')).to_have_text('완료한 일정 1건'); p.locator('#dueCard summary').click()
    expect(p.locator('#dueCard details')).to_contain_text('납부 완료 · 기록 2026-11-29')
    p.locator('#dueCard details [data-act="task-toggle"]').click()
    expect(p.locator('#briefingCard')).to_contain_text('환경개선부담금 12,520원 납부 D-1')
    p.click('[data-tab="manual"]'); p.fill('#chatInput', '환경개선부담금 납부했으니 앱에 반영해줘'); p.press('#chatInput', 'Enter')
    expect(p.locator('#chatLog .msg.a').last).to_contain_text('납부 완료로 기록했습니다')
    p.fill('#chatInput', '고지서 담당 창구는?'); p.press('#chatInput', 'Enter')
    expect(p.locator('#chatLog .msg.a').last).to_contain_text('연결 일정: 환경개선부담금 12,520원 납부 — 납부 완료')
    print('PASS 오프라인 납부 보고·중복 방지·다른 일정 유지·새로고침·되돌리기·자료의 최신 상태')
    # PDF 원본은 선택만으로 전송/저장되지 않는다. 외부 API 대신 모의 응답을 사용한다.
    ctx.set_offline(False)
    sent = []
    def mock_model(route):
        sent.append(route.request.post_data_json)
        route.fulfill(content_type='application/json', body=json.dumps({
            'candidates': [{'content': {'parts': [{'text': '창고 위치: 서관 209호'}]}}]
        }))
    p.route('https://generativelanguage.googleapis.com/**', mock_model)
    p.evaluate("DB.setSetting('geminiKey', 'test-only')")
    p.locator('#manualLibrary button').click(); p.locator('#sheetFoot [data-act="lib-edit"]').click()
    p.set_input_files('#docFile', {'name': '안내.pdf', 'mimeType': 'application/pdf', 'buffer': b'%PDF-1.4 demo'})
    expect(p.locator('#docRead')).to_be_visible(); assert not sent
    p.click('#docRead'); expect(p.locator('#docText')).to_have_value('창고 위치: 서관 209호')
    assert len(sent) == 1 and any(part.get('inline_data', {}).get('mime_type') == 'application/pdf' for part in sent[0]['contents'][0]['parts'])
    p.fill('#docText', '창고 위치: 서관 210호 (확인)'); p.click('#docSave')
    expect(p.locator('.doc-row').first).to_contain_text('안내.pdf')
    p.locator('.doc-row').first.click(); expect(p.locator('.doc-text')).to_contain_text('210호')
    p.click('#docDelete'); p.click('#confirmYes'); expect(p.locator('.doc-row')).to_have_count(1)
    print('PASS PDF 원본 전송은 명시적 선택 시에만, 인식 본문 검토·수정·삭제 (모의 Gemini)')
    assert not errors, errors
    ctx.close()


if __name__ == '__main__':
    server = start_server(0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            run(browser, 'http://127.0.0.1:%d/' % server.server_address[1])
            browser.close()
    finally:
        server.shutdown()
