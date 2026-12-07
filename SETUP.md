# 알림·캘린더 동기화 설정 (Cloudflare Worker + 텔레그램 + 구글 캘린더)

앱은 지금처럼 폰 안(IndexedDB)에서 동작합니다. 아래를 설정하면 **검사·보험·자동차세·정비 일정만** 내 Cloudflare Worker로 올라가서

- 매일 **08:00(KST)** 텔레그램으로 D-30 · D-7 · D-1 · 당일 · 연체 알림 (같은 일정·단계는 한 번만)
- 구글 캘린더에 **URL 구독**으로 자동 갱신되는 일정 (OAuth 없음)

을 받습니다. 번호판·차대번호·증권번호·금액·첨부는 보내지 않습니다.

> 비밀값(토큰·키)은 이 저장소나 채팅에 붙여 넣지 마세요. 아래 위치(Cloudflare/GitHub 시크릿)에만 넣습니다.

## 0. 준비물
- Cloudflare 무료 계정, Node.js 20 이상(PC에서 `npx wrangler` 사용 시)
- 텔레그램 앱

## 1. 텔레그램 봇 만들기
1. 텔레그램에서 **@BotFather** → `/newbot` → 이름·아이디(…_bot) 입력 → **봇 토큰**을 받습니다. (→ `TELEGRAM_BOT_TOKEN`)
2. 만든 봇과 대화를 열고 아무 메시지나 한 번 보냅니다.
3. 브라우저에서 `https://api.telegram.org/bot<봇토큰>/getUpdates` 를 열어 `"chat":{"id": 123456789` 숫자를 확인합니다. (→ `TELEGRAM_CHAT_ID`)
   - 비어 있으면 봇에게 메시지를 한 번 더 보내고 새로고침하세요.

## 2. 동기화 키 정하기
- 32자 이상 임의 문자열을 하나 만듭니다. 예: PC 터미널에서 `openssl rand -hex 24` (→ `SYNC_KEY`)
- 같은 값을 나중에 앱 설정에도 넣습니다. 이 키는 **쓰기 권한**입니다. 캘린더 URL에는 이 키에서 파생된 **읽기 전용 키**만 들어갑니다.

## 3. Worker 배포 — 방법 A: PC에서 직접 (가장 간단)
```bash
git clone https://github.com/luxrank-ops/my-car-log.git && cd my-car-log/worker
npx wrangler login                          # 브라우저로 Cloudflare 로그인
npx wrangler kv namespace create CARLOG     # 출력된 id 를 wrangler.toml 의 REPLACE_WITH_KV_NAMESPACE_ID 자리에 넣기
npx wrangler secret put SYNC_KEY            # 2번 값 입력
npx wrangler secret put TELEGRAM_BOT_TOKEN  # 1번 토큰 입력
npx wrangler secret put TELEGRAM_CHAT_ID    # 1번 chat id 입력
npx wrangler deploy                         # 출력되는 https://my-car-log-sync.<계정>.workers.dev 가 Worker URL
```
※ KV id 는 비밀값이 아니지만, 공개 저장소에 커밋하지 않으려면 방법 B의 저장소 변수를 쓰세요.

## 3'. Worker 배포 — 방법 B: GitHub Actions 자동 배포 (main 머지 시)
1. Cloudflare 대시보드 → My Profile → **API Tokens** → Create Token → 템플릿 **Edit Cloudflare Workers** → 생성. (→ `CLOUDFLARE_API_TOKEN`)
2. 대시보드 Workers & Pages 화면 오른쪽의 **Account ID** 복사. (→ `CLOUDFLARE_ACCOUNT_ID`)
3. KV 만들기: 대시보드 → Storage & Databases → **KV** → Create → 이름 `CARLOG` → 생성된 **Namespace ID** 복사.
4. GitHub 저장소 → Settings → Secrets and variables → Actions
   - **Secrets**: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
   - **Variables**: `CARLOG_KV_ID` = 3번 ID
5. Actions → **Deploy Worker** → Run workflow (또는 worker/ 변경을 main에 머지). 셋 중 하나라도 없으면 자동으로 건너뜁니다.
6. 첫 배포 후 Worker 시크릿 3개 등록: 대시보드 → Workers → `my-car-log-sync` → Settings → **Variables and Secrets** → Add (Type: Secret)
   - `SYNC_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`
   - (또는 PC에서 `npx wrangler secret put …`)

## 4. 앱 연결
1. 앱 → **설정 → 알림·캘린더 동기화**에 Worker URL(`https://my-car-log-sync.<계정>.workers.dev`)과 `SYNC_KEY` 입력 → **저장** (바로 첫 동기화)
2. **✈️ 텔레그램 테스트** → 텔레그램에 테스트 메시지가 오면 완료
3. 이후 데이터를 바꾸거나 앱을 열 때 자동 동기화됩니다. (알림은 마지막으로 올린 내용 기준)

## 5. 구글 캘린더 구독
1. 앱 설정에서 **📅 캘린더 구독 URL 복사**
2. PC 브라우저에서 Google Calendar → 왼쪽 **다른 캘린더 ＋** → **URL로 추가** → 붙여넣기 → 캘린더 추가
3. 폰 구글 캘린더 앱에서도 자동으로 보입니다. 구글은 구독 캘린더를 **보통 몇 시간~하루 간격**으로 새로 읽으므로 즉시 반영되지는 않습니다.
- URL이 유출되면 `SYNC_KEY`를 바꾸세요(Worker 시크릿과 앱 설정 모두). 이전 구독 URL은 즉시 무효가 됩니다.

## 일정 규칙
| 항목 | 규칙 |
|---|---|
| 정기검사 | 차량 정보의 검사 만료일 |
| 보험 | 차량 정보의 보험 만기일, 이후 매년 같은 날 갱신 |
| 자동차세 | 6월 30일(1기분)·12월 31일(2기분), 1월 31일 연납 신청(선택). 차량에 `taxMode: 'annual'`이면 연납만, `'none'`이면 없음 |
| 정비 | 앱의 설명서 기준 다음 날짜(날짜 기준). 거리만 있는 항목은 도래·초과 시 텔레그램으로 한 번 |
| 내 일정·납부 | 완료하지 않은 앱 일정 |

알림 단계: D-30, D-7, D-1, 당일, 연체(D+1, 이후 7일마다 최대 8주). 같은 일정·마감일·단계는 KV에 기록해 다시 보내지 않습니다(마감일이 바뀌면 새 일정으로 봅니다).

## 수동 확인(선택)
```bash
curl -X POST -H "X-Sync-Key: $SYNC_KEY" https://<Worker URL>/run   # 오늘 점검 즉시 실행(중복 방지 적용)
curl https://<Worker URL>/health
```
