#!/usr/bin/env python3
"""/my-car-log/ 설치본 업데이트: HTTP 캐시에 이전 셸이 남아 있어도 새 달력을 오프라인으로 열 수 있다."""
import functools
import http.server
import re
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
PREFIX = '/my-car-log/'


class Handler(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        return super().translate_path(path.removeprefix(PREFIX) if path.startswith(PREFIX) else path)

    def do_GET(self):
        # 실제 앱/DB로 첫 설치. HTML·JS에 이전 빌드 표식만 붙인다 (특정 git 이력 불필요).
        name = self.path.removeprefix(PREFIX) or 'index.html'
        if self.server.previous and name in ('index.html', 'js/app.js', 'sw.js'):
            body = (ROOT / name).read_text()
            if name == 'index.html': body = body.replace('</head>', '<meta name="previous-shell"></head>')
            if name == 'js/app.js': body += '\nwindow.previousBundle = true;'
            if name == 'sw.js': body = re.sub(r"^const VERSION = .*?;$", "const VERSION = 'car-log-vprevious';", body, flags=re.M)
            data = body.encode()
            self.send_response(200); self.send_header('Content-Type', self.guess_type(name)); self.send_header('Content-Length', str(len(data)))
            self.end_headers(); self.wfile.write(data)
        else: super().do_GET()

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store' if self.path.endswith('/sw.js') else 'public, max-age=600')
        super().end_headers()

    def log_message(self, *args): pass


def main():
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=ROOT)) as server:
        server.previous = True; threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            base = f'http://127.0.0.1:{server.server_port}{PREFIX}'
            with sync_playwright() as pw:
                b = pw.chromium.launch(); ctx = b.new_context(viewport={'width': 390, 'height': 844}, timezone_id='Asia/Seoul', locale='ko-KR')
                pg = ctx.new_page(); errors = []; pg.on('pageerror', lambda err: errors.append(str(err)))
                pg.goto(base + 'index.html'); expect(pg.locator('#app')).to_be_visible(); pg.wait_for_function('!!navigator.serviceWorker.controller')
                assert pg.evaluate('!!document.querySelector("[name=previous-shell]") && window.previousBundle === true')
                assert pg.evaluate('[DB.vehicles().length, DB.fuelLogs().length]') == [3, 8]
                scope = pg.evaluate('async () => (await navigator.serviceWorker.ready).scope'); assert scope == base
                pg.evaluate('''async () => { DB.addFuel({vehicleId:'ray',date:CORE.todayISO(),station:'업데이트 전 주유',amount:15000}); await DB.flush();
                    navigator.serviceWorker.addEventListener('controllerchange', () => { window.replaced = true; }, {once:true}); }''')
                server.previous = False; pg.evaluate('async () => (await navigator.serviceWorker.ready).update().then(()=>true)')
                pg.wait_for_function('window.replaced'); ctx.set_offline(True)
                pg.goto(base + '?reopen#calendar'); expect(pg.locator('#calDay')).to_contain_text('업데이트 전 주유')
                assert pg.evaluate('!document.querySelector("[name=previous-shell]") && !window.previousBundle')
                assert pg.evaluate('async () => (await (await fetch("manifest.json")).json()).start_url') == './index.html'
                assert not errors, errors
                print('PASS 하위 경로 SW scope, 시드 3대/주유 8건, 이전 HTML·JS 캐시 교체, 오프라인 달력과 기존 기록 보존, 페이지 오류 없음')
                b.close()
        finally:
            server.shutdown()


if __name__ == '__main__':
    main()
