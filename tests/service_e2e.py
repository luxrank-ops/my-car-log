#!/usr/bin/env python3
"""모바일 · 오프라인에서 사용자 입력 → 실측/날짜 도래 → 실제 작업 → 재알림까지.
기기 권한/알림 표면만 모의 처리한다(실제 OS나 캘린더 앱의 전달을 단정하지 않는다)."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from e2e import start_server


def run(browser, url):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, timezone_id='Asia/Seoul', locale='ko-KR')
    ctx.add_init_script('''(() => {
      const l = localStorage;
      Object.defineProperty(window, 'Notification', { value: class {
        static get permission() { return l.getItem('perm') || 'default'; }
        static async requestPermission() { l.setItem('requests', String(1 + Number(l.getItem('requests')))); return this.permission; }
      }, configurable: true });
      ServiceWorkerRegistration.prototype.showNotification = async function(title, options) {
        if (Notification.permission !== 'granted') throw Error('denied');
        const messages = JSON.parse(l.getItem('shown') || '[]'); messages.push({title, options}); l.setItem('shown', JSON.stringify(messages));
      };
    })()''')
    p = ctx.new_page(); errors = []
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.clock.install(time='2026-11-29T23:00:00+09:00')
    p.goto(url); expect(p.locator('#app')).to_be_visible()
    p.wait_for_function('!!navigator.serviceWorker.controller'); ctx.set_offline(True)
    tab = lambda name: p.click(f'[data-tab="{name}"]')
    car = lambda vid: p.click(f'[data-act="vehicle"][data-id="{vid}"]')
    close = lambda: p.click('#sheet .sheet-head [data-close]')
    center = lambda: p.click('#serviceBell')
    def row(id): return p.locator(f'#consumableBox details[data-key="{id}"]')
    def expand(id):
        r = row(id)
        if not r.evaluate('e=>e.open'): r.locator('summary').click()
        return r
    def base(id, date, km=''):
        expand(id).locator('[data-act="svc-base"]').click()
        p.fill('#svcDate', date); p.fill('#svcKm', km); p.click('#serviceSave'); expect(p.locator('#sheet')).to_be_hidden()
    def n_messages(n):
        p.wait_for_function(f'JSON.parse(localStorage.getItem("shown")||"[]").length === {n}')
    oil, wiper = 'engine_oil:replace', 'wiper:inspect'
    expect(p.locator('#serviceAlert')).to_be_hidden()
    expect(p.locator('#serviceGuide')).to_contain_text('기준·실측 확인 필요'); p.click('#serviceGuide'); expect(p.locator('#serviceCenter')).to_contain_text('0건')
    p.click('[data-act="svc-manage"][data-vid="impala"]')
    expect(row(wiper)).to_contain_text('기준 기록 필요'); expect(p.locator('#consumableBox')).to_contain_text('계기판 갱신 필요')
    base(wiper, '2026-05-29', '99535')
    expect(p.locator('#serviceAlert')).to_contain_text('임팔라'); expect(row(wiper).locator('summary')).to_contain_text('기간')
    expect(row(wiper).locator('summary')).to_contain_text('현재 실측 km 필요')
    car('ray'); base(oil, '2026-11-15', '125312'); expect(row(oil).locator('summary')).to_contain_text('1km 남음')
    p.click('[data-act="svc-car"]'); p.fill('#vf_odo','140312'); p.fill('#vf_ododate','2026-11-29'); p.click('[data-act="save-vehicle"]')
    expect(p.locator('#serviceAlert')).to_contain_text('정비 알림 2건')
    center(); expect(p.locator('#serviceCenter')).to_contain_text('기간'); expect(p.locator('#serviceCenter')).to_contain_text('거리'); expect(p.locator('#serviceCenter [data-act="svc-go"]')).to_have_count(2)
    with p.expect_download() as info: p.click('[data-act="svc-fleet-calendar"]')
    bulk = Path(info.value.path()).read_text(); assert bulk.count('BEGIN:VEVENT') == 2 and bulk.count('TRIGGER:PT0M') == 2 and '20281001' not in bulk
    assert not p.evaluate('localStorage.getItem("requests")'); p.evaluate('localStorage.setItem("perm","denied")'); p.click('[data-act="svc-notify"]'); n_messages(0)
    expect(p.locator('#serviceCenter [data-act="svc-go"]')).to_have_count(2)
    p.evaluate('localStorage.setItem("perm","granted")'); p.click('[data-act="svc-notify"]'); n_messages(1)
    p.evaluate('APP.renderAll(); window.dispatchEvent(new Event("focus"))'); n_messages(1)
    p.click('[data-act="svc-go"][data-vid="impala"]'); expect(row(wiper)).to_have_attribute('open','')
    with p.expect_download() as info: row(wiper).locator('[data-act="svc-calendar"]').click()
    ics = Path(info.value.path()).read_text(); assert 'DTSTART;VALUE=DATE:20261129' in ics and 'TRIGGER:PT0M' in ics and ics.count('BEGIN:VALARM') == 3
    print('PASS 실측 거리 동일 경계 + 다른 차량 기간 동일 경계, 회원가입 없이 오프라인 전체 목록·권한 폴백·ICS')

    row(wiper).locator('[data-act="svc-log"]').click(); expect(p.locator('#mf_action')).to_have_value('inspect'); expect(p.locator('#mf_itemKey')).to_have_value('wiper')
    p.fill('#mf_odo','101500'); p.click('[data-act="save-maint"]'); expect(p.locator('#serviceAlert')).to_contain_text('정비 알림 1건')
    assert p.evaluate('DB.maintLogs("impala")[0].serviceAction') == 'inspect'
    p.click('#maintList [data-act="del-maint"]'); p.click('#confirmYes'); expect(p.locator('#serviceAlert')).to_contain_text('정비 알림 2건'); n_messages(2)
    p.evaluate('() => DB.flush()')  # 60ms 디바운스 저장을 기다린 뒤 새로고침한다.
    p.reload(); expect(p.locator('#serviceAlert')).to_contain_text('정비 알림 2건'); n_messages(2)
    print('PASS 점검 등록·원본 삭제 시 해당 차량만 해제/재알림, 같은 주기 재실행 중복 없음')

    car('ray'); tab('maint'); p.click('#btnQuickTop'); p.fill('#qiText','레이 엔진오일 교환 9만원 142999'); p.click('[data-act="qi-analyze"]')
    expect(p.locator('#mf_odo')).to_have_attribute('data-estimated','1'); expect(p.locator('#mf_action')).to_have_value('replace'); p.click('[data-act="qi-save"]')
    expect(p.locator('#serviceAlert')).to_contain_text('정비 알림 1건'); expect(row(oil).locator('summary')).to_contain_text('마지막 작업 km 필요')
    expand(oil).locator('[data-act="svc-edit-log"]').click(); p.fill('#mf_odo','140312'); p.click('[data-act="save-maint"]')
    assert p.evaluate('DB.maintLogs("ray")[0].odometerEstimated') is False
    p.click('[data-act="svc-mode"]'); p.select_option('#svcMode','severe'); p.click('#serviceSave'); expect(row(oil).locator('summary')).to_contain_text('147,812km')
    print('PASS 빠른 입력 추정 km 제외 → 원본 수정으로 실측 복구 → 레이 가혹 조건 주기 반영')

    car('colorado'); expand(oil).locator('[data-act="svc-signal"]').click(); p.fill('#svcKm','55000'); p.click('#serviceSave')
    expect(row(oil).locator('summary')).to_contain_text('계기판 교환 메시지'); expect(row(oil).locator('summary')).to_contain_text('56,000km'); n_messages(3)
    expand(oil).locator('[data-act="svc-log"]').click(); p.fill('#mf_odo','55000'); p.click('[data-act="save-maint"]'); expect(p.locator('#serviceAlert')).to_contain_text('정비 알림 1건')
    base('owner_check:inspect','2026-10-30'); expect(row('owner_check:inspect').locator('summary')).to_contain_text('2026-11-30')
    p.clock.fast_forward(3602000); expect(p.locator('#serviceAlert')).to_contain_text('정비 알림 2건'); expect(row('owner_check:inspect').locator('summary')).to_contain_text('D-DAY'); n_messages(4)
    p.evaluate('document.dispatchEvent(new Event("visibilitychange"))'); n_messages(4)
    print('PASS OLM 표시 입력·실제 교환으로 해제, 앱을 계속 열어 둬도 자정 도래·복귀 재점검')

    p.click('[data-act="svc-edit"][data-id=""]'); p.select_option('#svcItem','battery'); p.select_option('#svcAction','inspect'); p.fill('#svcMonths','2'); p.fill('#svcSource','보유 설명서 확인 테스트 p.10'); p.click('#serviceSave')
    custom = p.locator('#consumableBox [data-key^="user:"]'); expect(custom).to_have_count(1); custom.locator('summary').click(); expect(custom).to_contain_text('사용자 확인 설명서'); expect(custom).to_contain_text('p.10')
    car('ray'); expect(p.locator('#consumableBox [data-key^="user:"]')).to_have_count(0)
    p.reload(); expect(p.locator('#serviceAlert')).to_contain_text('정비 알림 2건'); n_messages(4)
    center(); expect(p.locator('#serviceCenter')).to_contain_text('앱 종료 중 푸시'); assert p.evaluate('document.documentElement.scrollWidth <= innerWidth'); assert not errors, errors
    print('PASS 사용자 확인 주기의 차량 격리 · 오프라인 재부팅 · 모바일 너비 · 페이지 오류 없음')
    p.click('[data-act="svc-notify"]'); close(); tab('maint'); car('ray')
    cabin, daily = 'cabin_filter:replace', 'daily_check:inspect'
    expect(row(cabin).locator('summary')).to_contain_text('설명서 대조 필요'); expect(expand(cabin).locator('[data-act="svc-base"]')).to_have_count(0)
    expand(daily).locator('[data-act="svc-daily"]').click(); expect(row(daily).locator('summary')).to_contain_text('오늘 운행 전')
    expand(daily).locator('[data-act="svc-log"]').click(); p.click('[data-act="save-maint"]'); expect(row(daily).locator('summary')).to_contain_text('미도래')
    p.clock.fast_forward(24 * 60 * 60 * 1000); expect(row(daily).locator('summary')).to_contain_text('오늘 운행 전'); expect(row(daily).locator('summary')).not_to_contain_text('초과')
    expand(daily).locator('[data-act="svc-daily"]').click(); expect(row(daily).locator('summary')).not_to_contain_text('기준 도래')
    order = 'order:brake_fluid:replace'
    expand(order).locator('[data-act="svc-edit-log"]').click(); expect(p.locator('#mf_nextdate')).to_have_value('2028-10')
    p.fill('#mf_nextdate','2026-12'); p.click('[data-act="save-maint"]'); expect(row(order).locator('summary')).to_contain_text('2026-12 중')
    expect(expand(order).locator('[data-act="svc-calendar"]')).to_have_count(0)
    expand(order).locator('[data-act="svc-edit-log"]').click(); p.select_option('#mf_precision','date'); expect(p.locator('#mf_nextdate')).to_have_value('')
    p.fill('#mf_nextdate','2026-12-05'); p.click('[data-act="save-maint"]'); expect(expand(order).locator('[data-act="svc-calendar"]')).to_be_visible()
    print('PASS 보유본 대조 보류 · 운행 전 안내 선택/다음 날 재안내 · 월 단위 명세서 수정과 날짜 내보내기 구분')

    car('colorado'); expand(oil).locator('[data-act="svc-signal"]').click(); p.select_option('#svcSignal','reset'); expect(p.locator('#svcKm')).to_be_disabled(); p.click('#serviceSave')
    expect(row(oil).locator('summary')).to_contain_text('60,000km'); expect(row(oil).locator('summary')).to_contain_text('2027-11-29')
    p.click('[data-act="svc-car"]'); p.fill('#vf_odo','60000'); p.fill('#vf_ododate','2026-12-01'); p.click('[data-act="save-vehicle"]'); expect(row(oil).locator('summary')).to_contain_text('거리')
    expand(oil).locator('[data-act="svc-signal"]').click(); p.click('[data-act="svc-clear-signal"]'); expect(row(oil).locator('summary')).not_to_contain_text('60,000km')
    car('ray'); p.click('#btnQuickTop'); p.fill('#qiText','레이와 임팔라 엔진오일 교환 20만원'); p.click('[data-act="qi-analyze"]')
    expect(p.locator('#qiResult')).to_contain_text('번호판 하나'); expect(p.locator('[data-act="qi-save"]')).to_have_count(0)
    # 네트워크 전송이 아닌 인식 결과 이후의 실제 사진·검토·저장 경로만 확인한다.
    p.evaluate("""() => { AI.geminiKey = () => 'offline-test'; AI.geminiOCR = async () => [{
      plate: DB.vehicle('impala').plate, date: CORE.todayISO(), amount: 30000, odometer: 102000, item: '와이퍼 블레이드 교체', photo: 1 }]; }""")
    p.set_input_files('#fileReceipt', Path(__file__).resolve().parents[1] / 'icons/icon-192.png'); expect(p.locator('#qiResult')).to_contain_text('임팔라')
    expect(p.locator('#mf_odo')).to_have_attribute('data-estimated','1'); p.click('[data-act="qi-save"]')
    expect(row(wiper).locator('summary')).to_contain_text('마지막 작업 km 필요'); assert p.evaluate('DB.vehicle("impala").odometer') == 99535
    expand(wiper).locator('[data-act="svc-edit-log"]').click(); p.click('[data-act="confirm-odo"]'); p.click('[data-act="save-maint"]')
    expect(row(wiper).locator('summary')).to_contain_text('107,000km'); assert p.evaluate('DB.vehicle("impala").odometer') == 102000 and p.evaluate('DB.vehicle("colorado").odometer') == 60000
    assert not errors, errors
    print('PASS OLM 실수 리셋의 5,000km/연간 상한 · 사진 인식 초안 차량 분리/미확인 거리 제외/원본 대조 후 반영')
    ctx.close()


if __name__ == '__main__':
    server = start_server(0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(); run(browser, f'http://127.0.0.1:{server.server_address[1]}/'); browser.close()
    finally: server.shutdown()
