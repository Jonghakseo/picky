# 원격 접속: 메신저 채널 계획

_상태: 1단계(Telegram MVP)와 2단계(Picky에게 연결 맡기기, 링크 연결, 음성 메모, `/new`, 명령 메뉴, Vault·Gmail 승인, 수신함·알람 전달) 구현됨, 실제 Telegram 서버와 실제 앱으로는 아직 확인하지 않음 · 작성일: 2026-12-10_

Hub의 '웹 접속'을 **'원격 접속'**으로 바꾸고, 그 아래에 웹(PWA)과 나란히 **메신저** 채널을 둔다. 메신저 첫 어댑터는 Telegram이고, Slack 같은 다른 메신저는 어댑터만 더해서 붙일 수 있게 만든다. 메신저로 할 수 있는 일은 지금은 Picky 메인 대화뿐이다.

참고한 제품: Hermes Agent(Nous Research)의 메시징 gateway([문서](https://hermes-agent.nousresearch.com/docs/user-guide/messaging), [Telegram](https://hermes-agent.nousresearch.com/docs/user-guide/messaging/telegram)). 프로세스 하나가 플랫폼 어댑터를 들고, Telegram은 long polling으로 밖으로 나가는 연결만 쓰고, 모르는 사용자는 DM으로 연결 코드를 받아 로컬에서 승인받아야 하고, 에이전트 질문은 인라인 버튼으로 보여 준다.

## 결정

| # | 결정 | 이유 |
|---|---|---|
| 1 | Hub 메뉴 '웹 접속'(Web access)을 '원격 접속'(Remote access)으로 바꾼다 (2026-12-10 사용자 결정) | 웹 말고도 메신저로 Mac에 닿는 길이 생긴다. 설정 키는 처음부터 `remoteAccess`/`settings.remote.*`라 데이터 이전은 없다 |
| 2 | 원격 접속 아래 채널은 "웹"과 "메신저" 두 갈래다. 메신저는 Telegram을 먼저 붙이고 Slack 등은 나중에 어댑터로 더한다 (2026-12-10 사용자 결정) | Telegram은 봇 토큰 하나와 long polling만으로 터널 없이 동작한다. Slack도 Socket Mode로 같은 성질을 가진다 |
| 3 | 메신저는 기존 gateway 프로세스 안에서 돈다. 별도 사이드카나 primary agentd 밑 프로세스를 만들지 않는다 | 2026-08-19 계획은 primary 밑 사이드카였다. 지금은 gateway가 바깥 입력을 받는 유일한 프로세스이고 hub 요청(`main.send`, `main.answer`, `main.abort`, `mac.presence`), Host 링크, 알림 판단, 업로드가 이미 있다. 같은 자리에 두면 "바깥 입력은 gateway만"이라는 경계가 그대로 유지된다 |
| 4 | gateway는 채널이 하나라도 켜져 있으면 뜬다. 웹 채널이 꺼져 있으면 gateway는 `/hub` 말고 아무 HTTP·WebSocket 경로도 열지 않는다(모두 404) | 웹이 꺼진 사용자는 웹 서버가 있다는 사실을 몰라도 된다. Tailscale Serve 매핑이 남아 있어도 들어올 곳이 없다. 웹 채널 상태는 실행 환경변수(`PICKY_GATEWAY_WEB`)로 받고, 바꾸면 앱이 gateway를 다시 띄운다. hub 메시지로 받으면 hub가 붙기 전 짧은 순간의 정책이 모호해진다 |
| 5 | 메신저 소유자는 한 명, 개인 대화만 받는다. 소유자는 Hub에서만 정하고 바꾼다 | 2026-08-19 계획의 제품 계약을 그대로 쓴다. 승인한 계정이 곧 Mac 셸 권한을 가진다 |
| 6 | 소유자 연결은 "봇이 개인 대화에서 연결 코드를 보낸다 → 사용자가 그 코드를 Hub에 입력한다" 순서다 | Hub에 후보 이름만 보여 주고 누르게 하면, 같은 시각에 봇에 말을 건 다른 사람을 고를 수 있다. 코드를 직접 옮겨 적으면 자기 Telegram을 손에 쥔 사람만 승인할 수 있다. 코드 규칙은 폰 페어링과 같다(8자, 5번 틀리면 폐기) |
| 7 | 봇 토큰은 앱의 Keychain에만 저장하고, hub 소켓(loopback, 허브 토큰 인증)으로 gateway 메모리에 넘긴다 | settings.json, 환경변수, 명령 인자, connection file, 로그, 감사 로그 어디에도 남지 않는다. gateway가 꺼지면 사라진다 |
| 8 | 메신저 메시지는 웹과 같은 `main.send`로 메인 대화에 들어간다. 모델에게 "메신저에서 왔다"를 알리는 출처 값은 추가하지 않는다 | `docs/remote-pwa-plan.md` 결정 3과 같다. 모델이 "사용자가 Mac 앞에 없다"는 것을 알아야 하는 문제가 확인될 때만 추가한다 |
| 9 | Telegram 메시지는 Mac 메인 대화가 쉬는 동안에만 하나씩 보낸다(FIFO). 메인이 일하는 중이면 gateway가 줄을 세운다 | 메인 에이전트는 일하는 중에 새 입력이 오면 그 턴을 끊는다(`deliverMainPrompt`의 `interrupt`). Telegram 메시지가 Mac에서 하던 일을 끊으면 안 되고, Telegram 메시지끼리도 서로 끊으면 안 된다 |
| 10 | 턴 대응은 gateway가 정한 context id로 한다. `main.send`에 `contextId`를 실어 보내고, 앱은 그 id로 컨텍스트를 만든다 | 데몬의 `quickReply`와 `mainTurnSettled`는 context id를 싣는다. id를 gateway가 먼저 알면 응답이 도착하는 순서와 상관없이 어느 요청의 답인지 정확히 안다. 다른 턴의 답이 섞이지 않는다 |
| 11 | 알림(Pickle 완료·실패·질문)은 기본으로 Mac 앞에 없을 때만 보낸다. Hub에서 알림을 끄거나 "Mac을 쓰는 중에도 받기"를 켤 수 있다 | 웹 푸시와 같은 presence 규칙(`isMacInUse`, 2분)이다. 메인 응답은 Telegram에서 보낸 요청의 답이라 이 규칙에 걸리지 않는다 |
| 12 | 웹훅 서버, Picky 백엔드, 중계 서버, 원격 분석은 두지 않는다. Telegram Bot API는 의존성 없이 `fetch`로 직접 부른다 | local-first 규칙. Telegram과의 연결은 Mac에서 밖으로 나가는 HTTPS뿐이다 |
| 13 | 소유자 연결에 "링크로 연결"을 더한다. Mac이 일회용 코드를 받아 `https://t.me/<봇>?start=<코드>` 링크와 QR로 보여 주고, 그 링크를 열어 시작(Start)을 누른 계정이 소유자가 된다. 봇이 보낸 코드를 Hub에 입력하는 길은 대체 수단으로 남긴다 (2026-12-10) | 결정 6과 같은 것을 증명한다. 결정 6은 비밀이 Telegram에서 Mac으로 가고, 이 길은 Mac에서 소유자에게 간다. 어느 쪽이든 Mac 앞에 있는 사람이 손에 쥔 Telegram 계정만 소유자가 된다. 코드는 24바이트 무작위 값(`pk_` + base64url 32자)이고 10분 유효, 한 번에 하나(새로 받으면 앞의 것은 무효), gateway 메모리에만 있고, 비교는 상수 시간이다. 틀린 시작 코드는 Hub에서 틀린 코드와 같이 센다(5번이면 링크와 봇 코드를 모두 폐기). 링크를 다른 사람에게 보내면 그 사람이 소유자가 되므로 Hub는 그렇게 적어 둔다 |
| 14 | Telegram 연결을 Picky에게 맡길 수 있다. 메인 에이전트가 `picky telegram-*` 명령(`picky telegram-status`, `telegram-connect`, `telegram-link`, `telegram-off`)과 `picky-cli` 스킬의 Telegram 절을 따라 진행한다. 켜기 동의는 지금처럼 Mac의 Hub 확인 창에서만 받는다 (2026-12-10) | 사용자가 직접 할 일은 BotFather에서 봇을 만들고 토큰을 복사하기, Mac에서 켜기 확인, 휴대폰에서 링크를 열고 시작 누르기뿐이다. 토큰은 대화에 붙여 넣지 않고 클립보드에서 앱이 바로 읽는다(`--from-clipboard`). 폰이나 메신저에서 온 호출은 연결과 링크 만들기를 거절한다. 명령의 자세한 동작은 `docs/user-manual.md` 15.6과 `pi-skills/picky-cli/SKILL.md`에 있다 |

`docs/remote-pwa-plan.md`의 "텔레그램 원격 계획은 진행하지 않기로" 결정(2026-10-05)은 결정 1·2로 뒤집혔고, 그 줄에 기록했다.

## 구조

```text
원격 접속 gateway (127.0.0.1, 바깥 입력의 유일한 입구)
 ├─ 웹 채널 (PWA; Tailscale/Cloudflare 필요, PICKY_GATEWAY_WEB=0이면 닫힘)
 └─ 메신저 공통층 (agentd/src/gateway/messenger/)
     ├─ 소유자 연결, 명령어, 질문 브리지, 턴 대응, FIFO, 알림, 상태
     ├─ Telegram 어댑터 (Bot API long polling, 밖으로 나가는 연결만)
     └─ (나중) Slack 어댑터 (Socket Mode)
```

### 어댑터 경계

어댑터(`MessengerAdapter`, `agentd/src/gateway/messenger/types.ts`)는 플랫폼 입출력만 한다.

- 수신: 플랫폼 이벤트를 `MessengerInbound`로 정규화해 공통층에 넘긴다. 메시지(`senderId`, `chatId`, `chatType`, 표시 이름, username, 글, 첨부, 포워드·봇 여부)와 버튼 누름(`callbackId`, `data`)이 있다.
- 송신: 글 보내기, 글 고치기, 버튼 달기, 버튼 눌림 확인, "입력 중" 표시, 첨부 받기.
- 능력 선언(`MessengerCapabilities`): 버튼, 글 고치기, 스레드, 파일, 한 메시지 최대 길이, 마크업 형식.
- 연결 수명: 시작·중지, 계정 확인(Telegram `getMe`), 재시도와 대기(`429 retry_after`, 네트워크 실패), 상태 보고.
- 커서 저장: 재시작 뒤 같은 이벤트를 다시 받지 않게 하는 위치(Telegram `update_id`)를 공통층이 주는 저장소에 남긴다.

공통층(`MessengerChannel`)이 정하는 것: 누가 말할 수 있는지(소유자, 개인 대화, 포워드·봇 거절), 연결 코드, 명령어 해석, 질문을 단계로 나누고 답을 모으는 규칙, 메인 턴과의 대응과 FIFO, 같은 이벤트 중복 처리 막기, 긴 답 나누기, 알림 판단, Hub에 보이는 상태.

**Slack을 붙일 때 필요한 것:** `MessengerAdapter` 구현 하나(Socket Mode 연결, 이벤트 정규화, Block Kit 버튼, `chat.update`), 채널 이름(`"slack"`)을 hub 프로토콜의 채널 목록과 Swift 설정·Keychain 계정에 추가, Hub 메신저 섹션에 행 하나. 공통층은 바꾸지 않는다. Slack은 앱 토큰과 봇 토큰 두 개가 필요하므로 hub 메시지의 `credential`은 문자열 하나 대신 어댑터가 정하는 키-값으로 넓혀야 한다(그때 프로토콜 버전을 올린다). Slack DM은 `chatType: "private"`으로 정규화한다.

## 제품 계약 (Telegram MVP)

### 켜기 전 확인

메신저를 켤 때마다 확인을 받는다. 문구는 세 가지를 말한다(UX writing 표는 `Localizable.xcstrings`의 `settings.remote.telegram.confirm.*`).

- 승인한 Telegram 계정은 Mac에서 입력하는 것과 같은 권한으로 Picky를 쓸 수 있다(파일, 명령 실행, 설치된 도구, Pickle).
- 봇 대화는 Telegram 서버를 거치고 종단간 암호화가 아니다.
- 봇 토큰이나 Telegram 계정이 털리면 다른 사람이 이 Mac을 조작할 수 있다.

### 봇 토큰

- Hub의 Telegram 행에서 붙여 넣는다. 형식(`<숫자>:<영숫자_->`)만 앱이 확인하고 Keychain(`PickySecretAccount.telegramBotToken`)에 저장한다.
- 앱은 hub 연결이 열릴 때와 설정이 바뀔 때 `hub.messenger.config`로 gateway에 넘긴다. gateway는 메모리에만 들고 `getMe`로 검증한다.
- 로그, 감사 로그, 오류 문구, 상태 메시지에는 토큰도, 토큰이 든 URL(`/bot<token>/`, `/file/bot<token>/`)도 넣지 않는다. Bot API 클라이언트는 실패를 URL 없이 메서드 이름과 코드로만 올린다.
- 토큰을 지우면 채널은 "토큰 필요"로 돌아가고 폴링을 멈춘다.
- 다른 봇의 토큰으로 바꾸면(`getMe`의 봇 id가 다르면) 소유자와 수신 위치를 지운다. 새 봇에서 다시 승인한다.

### 소유자 연결

**링크로 연결 (기본, 결정 13).** 소유자 승인 대기 중에 Hub의 "Telegram에서 연결"(또는 `picky telegram-link`)을 누르면 앱이 `hub.messenger.ownerLink`를 보내고, gateway가 `gateway.messenger.ownerLink`로 링크와 만료 시각을 답한다. 채널이 실행 중이고 봇 계정(username)을 알 때만 링크를 만들고, 소유자가 있으면 `hasOwner`, 아니면 `notConnected`로 답한다. 소유자의 개인 대화에서 `/start <코드>`가 오면(오래되지 않았고, 개인 대화이고, 봇이 아니고, 포워드가 아닐 때) 코드가 맞고 만료 전이면 보낸 사람이 소유자가 된다. 저장, 감사 로그(`messenger.pair`, `via: "link"`), 대기 중인 봇 코드와 링크 폐기, 연결됐다는 안내와 도움말, 상태 알림은 Hub 코드 승인과 같다. 틀리거나 만료된 시작 코드는 틀린 추측으로 세고(감사 로그 `messenger.link.redeem`), 그 사람에게는 아래의 봇 코드 답을 보낸다. 그냥 `/start`는 예전과 같다. 링크는 채널이 멈출 때, 토큰이나 봇이 바뀔 때, 소유자를 해제할 때 지운다.

**봇이 보낸 코드로 연결 (대체 수단).**

1. 소유자가 없으면 상태는 "소유자 승인 대기"다.
2. 누군가 봇과의 개인 대화에서 아무 메시지(`/start` 포함)를 보내면, 봇이 8자 연결 코드(`XXXX-XXXX`)로 답한다. 코드는 10분 유효, 사용자마다 하나, 동시에 최대 5명. 같은 사용자가 다시 보내면 30초에 한 번까지만 같은 코드를 다시 보낸다.
3. Hub는 코드를 받은 계정(표시 이름, username)을 보여 주고, 사용자가 Telegram에 온 코드를 입력해 승인한다.
4. 틀린 코드 5번이면 그때까지 발급한 코드를 모두 폐기한다. 만료된 코드는 "만료", 코드가 없으면 "받은 코드 없음"으로 알린다.
5. 승인하면 숫자 user id와 chat id를 `Remote/messenger/telegram.json`(0600)에 저장하고 소유자에게 연결됐다는 안내와 도움말을 보낸다.
6. 그 뒤로는 user id, chat id, `private` 타입이 모두 맞는 메시지만 처리한다. 다른 사용자에게는 답하지 않는다.
7. 소유자 해제와 교체는 Hub에서만 한다. Telegram에서 소유자를 바꾸는 길은 없다.

### 거르는 입력 (agentd에 닿기 전)

그룹·슈퍼그룹·채널 메시지, 봇이 쓴 메시지, 포워드한 메시지, 고친 메시지(`edited_message`), 소유자가 아닌 사람의 메시지, 소유자의 다른 대화, 지난 질문의 버튼. 모두 답 없이 버린다(소유자 승인 대기 중 개인 대화의 첫 메시지만 연결 코드를 받는다).

### 메인 대화

- 소유자의 글은 줄을 서서 하나씩 `main.send { text, contextId }`로 들어간다. 데스크톱 컨텍스트(화면, 앱, 선택 글)는 없다. 앱은 웹과 같은 remote-owned 컨텍스트로 등록해 Mac에 커서 말풍선과 음성이 나오지 않는다.
- 메인이 일하는 중이면 보내지 않고 기다린다. 기다리는 동안 "Mac에서 진행 중인 대화가 끝나면 보낼게요"라고 한 번 알린다. 줄은 최대 10개이고, 넘치면 거절을 알린다.
- 턴이 끝난 직후(최종 `quickReply`, 최종 `mainTurnSettled`, 조용해져 닫힌 턴)와 gateway 시작·재연결 직후에는 3초(`DISPATCH_SETTLE_MS`) 기다렸다 보낸다. 턴이 끝나자마자 메인이 Task·Pickle 보고 턴을 스스로 시작할 수 있는데, 그 턴은 아직 아무 활동도 보이지 않기 때문이다. 그 사이 턴 이벤트가 오면 그 턴이 끝날 때까지 기다린다. 이 짧은 대기는 따로 알리지 않는다.
- 턴이 열려 있는지는 턴 이벤트(`mainActivityUpdated`, `mainMessageAppended`, `quickReply`, `mainTurnSettled`, `mainExtensionUiRequested`)로만 판단한다. 작업 목록 같은 다른 메인 이벤트는 열린 턴을 연장하지 않는다. 턴 이벤트 없이 2분(`MAIN_TURN_STALE_MS`)이 지나면 그 턴은 끝난 것으로 본다.
- Telegram 요청이 아닌 턴(Mac 입력)도 활동이 사라진 뒤 8초 안에 끝 이벤트가 없으면 Mac에서 멈춘 것으로 보고 닫아, 기다리던 메시지를 보낸다. `/stop`이 성공하면 멈춘 턴은 바로 닫힌다.
- 보낸 뒤에는 "입력 중" 표시를 4초마다 다시 보낸다.
- `main.send`가 hub 응답 시간 초과(`timeout`)로 끝나면 Mac이 받았을 수도 있으므로 실패로 끝내지 않는다. 요청을 진행 중으로 두고 그 context id의 답을 계속 기다리며(10분 조용함 한도는 그대로), "Mac이 아직 받았다고 알리지 않았어요. 답이 오면 보내 드릴게요. 같은 메시지를 다시 보내지 마세요."라고 한 번 알린다. 그 밖의 실패는 "Mac에 보내지 못했어요"로 끝낸다.
- 채널이 멈추면(토큰 교체, 끄기, gateway 종료) 줄에 남았거나 진행 중이던 요청 수를 "Picky의 메신저 연결을 다시 시작해서 보내지 못한 메시지가 N개 있어요"로 한 번 알리고, 열린 질문은 닫힘 줄로 바꾼다. 이 마무리는 최대 2초(`STOP_NOTICE_TIMEOUT_MS`)만 기다리고, Telegram 호출은 어댑터가 멈추면 바로, 아니면 30초(`TELEGRAM_CALL_TIMEOUT_MS`) 뒤에 끊기므로 막힌 전송이 멈춤이나 설정 변경을 붙잡지 않는다.
- 같은 context id의 `quickReply`(`isFinal`이 거짓이 아닌 것)가 오면 그 글이 답이다. 중간 단계 글(`isFinal: false`)은 모아 두었다가 최종 글이 없이 턴이 끝나면(`mainTurnSettled isFinal`) 대신 보낸다. 둘 다 없으면 "답 없이 끝났어요"를 보낸다.
- 다른 context id의 턴이 끝나면(Mac 입력이 이 턴을 끊었다) 이 요청은 "중단됨"으로 끝나고 Telegram에 그렇게 알린다. Mac에서 멈춤을 누르면 데몬은 끝 이벤트를 보내지 않으므로, 메인이 쉬는 상태가 된 뒤 8초 안에 이 턴의 끝 이벤트가 없으면 "Mac에서 멈췄어요"로 끝낸다.
- Mac 연결(hub)이나 Host 링크가 끊기면 이 요청은 "Mac과 연결이 끊겨서 답을 받지 못했어요"로 끝난다. 줄에 남은 요청은 연결이 돌아오면 이어서 보낸다. 다만 끊긴 시간이 10분(`MESSENGER_MAX_MESSAGE_AGE_MS`)을 넘으면 줄에 남은 요청을 모두 보내지 않고 오래된 메시지와 같은 줄로 한 번 알린다(감사 로그 `messenger.drop`, 이유 `stale`). 연결된 채로 긴 Mac 턴 뒤에서 기다린 요청은 약속대로 보낸다. "Mac에서 멈췄어요"와 연결 끊김으로 끝난 요청은 웹의 Picky 방에도 끝났다고 알린다.
- 오래 걸리는 턴은 끝까지 기다린다. 다만 요청이 진행 중인데 활동 표시도 턴 이벤트도 없이 10분(`RUNNING_QUIET_LIMIT_MS`)이 지나면(활동을 보이기 전에 멈췄거나 답을 놓친 경우) "Mac에서 멈췄어요"로 끝낸다. 활동이 보이는 동안에는 끝내지 않는다.
- 보낸 지 10분(`MESSENGER_MAX_MESSAGE_AGE_MS`)이 넘은 메시지(Telegram `message.date` 기준)는 실행하지 않는다. Telegram은 받지 못한 메시지를 24시간 들고 있으므로, Mac이 잠들었거나 Picky가 꺼졌거나 채널을 껐다 켠 사이에 온 지시가 몇 시간 뒤 Mac 권한으로 실행되는 것을 막는다. 소유자에게는 이어진 오래된 메시지마다 한 번 "Mac에 연결되지 않은 동안 온 메시지라 실행하지 않았어요. 필요하면 다시 보내 주세요."라고 알리고, 감사 로그에 `messenger.drop`(이유 `stale`)로 남긴다. 오래된 메시지는 연결 코드도 받지 않는다.

### 질문 브리지

메인 에이전트 질문(`mainExtensionUiRequested`)은 Telegram 요청이 진행 중이면 Telegram으로 보낸다. 진행 중인 Telegram 요청이 없을 때(예: Pickle·Task 보고 턴의 질문)는 마지막 Telegram 메시지 뒤 30분 안(`MAIN_REPLY_WINDOW_MS`)이고 Mac을 쓰는 사람이 없을 때(`mac.presence`, 알림과 같은 2분 기준)만 보낸다. Hub의 "Mac을 쓰는 중에도 받기"를 켜면 Mac을 쓰는 중에도 보낸다.

| 질문 | Telegram |
|---|---|
| `select` | 선택지마다 버튼, 누르면 그 선택지 |
| `confirm` | "예"(true) / "아니요"(취소) 버튼 |
| `input`, `editor` | 다음 일반 메시지가 답 |
| `askUserQuestion` radio | 선택지 버튼. "직접 입력" 허용이면 일반 메시지도 답 |
| `askUserQuestion` checkbox | 선택지 버튼을 눌러 ☑/☐ 토글, "제출" 버튼 |
| `askUserQuestion` text | 다음 일반 메시지가 답 |
| 여러 질문 묶음 | 하나씩 순서대로 받고, 다 받으면 `main.answer`에 `{ value: { <id>: ... } }` 한 번 |

- 모든 질문에 "건너뛰기" 버튼(`{ cancelled: true }`)이 있다.
- Picky가 그리는 확인 카드(`presentation`) 중 아는 것은 메신저 문구로 바꿔 보여 준다(`messenger/confirmation-copy.ts`, 웹의 `presentation-copy.ts`와 같은 카탈로그 문장). 질문 id와 선택지 값은 그대로라 답은 Mac과 같다.
  - `vaultUseApproval`(인증 정보 사용 승인): 누가 어느 항목을 어디에 쓰는지, 범위 버튼 "이번만 허용"/"이 대화에서 허용"/"항상 허용"(Host가 준 범위만), "허용 안 함" 버튼(`{ cancelled: true }`, Host는 거절로 받는다). 제한 시간이 있으면 "답이 없으면 N초 뒤 거절돼요"를 붙인다. 답은 `{ value: { scope: "<값>" } }`.
  - `connectorGmailSearch`, `connectorGmailReadThread`, `connectorGmailCreateDraft`: 무엇을 하려는지와 "허용"/"허용 안 함" 버튼. 건너뛰기 버튼은 없다.
- 보여 줄 수 없는 형태(모르는 `presentation` 코드, 질문 20개 초과, 선택지 20개 초과)는 "Mac이나 웹에서 답해 주세요"로 알린다. Telegram 요청이 시작하지 않은 턴의 질문에 대한 presence 규칙은 확인 카드에도 그대로다.
- 질문이 다른 곳에서 답해졌거나 닫히면(`mainExtensionUiCancelled`) 버튼을 거두고 알린다. 여기서 보낸 답을 데몬이 받아 질문을 닫은 경우(답의 hub 응답보다 닫힘 이벤트가 먼저 오는 경우가 많다)는 "답했어요" 줄을 그대로 둔다. 답이 오가는 사이 닫혔는데 그 답이 실패하면 질문을 다시 열지 않고 닫힘 줄로 끝낸다.
- Mac 사용 여부를 확인하는 사이 질문이 닫혔거나 더 이상 열린 질문이 아니면 보여 주지 않는다. 그래서 닫힌 질문이 다음 글을 답으로 가져가지 않는다.
- 지금 단계가 글로 답하는 질문(`input`, `editor`, `askUserQuestion` text, "직접 입력"을 허용하는 radio)이면 `/stop`, `/status`, `/help`, `/start`, `/new`만 명령이고, 그 밖의 `/`로 시작하는 글(예: `/Users/jong/out.txt`)은 답이다.
- 질문이 열려 있는 동안 질문의 답이 아닌 일반 메시지는 메인에 보내지 않고 "먼저 위 질문에 답해 주세요"로 알린다.
- 버튼 데이터는 질문 번호·단계·선택지 번호뿐이다(64바이트 제한). 질문 번호는 gateway 프로세스마다 무작위 값에서 시작하고, 버튼은 지금 질문의 메시지에서 눌린 것만 받는다. 지난 질문의 버튼(재시작 전 질문 포함)은 "이미 지난 질문이에요"로 답한다.

### 명령

| 명령 | 동작 |
|---|---|
| `/start` | 소유자면 도움말, 아니면 연결 코드 |
| `/help` | 할 수 있는 일, 보안 안내 |
| `/status` | 모델 호출 없이 Mac 연결, 메인 상태, 줄 길이, 열린 질문, 진행·응답 대기 Pickle 수 |
| `/stop` | 현재 메인 턴 중단(`main.abort`)과 줄 비우기 |
| `/new` | 새 메인 대화 시작(hub `main.new`, 앱의 "새 대화"와 같다). 여기서 보낸 요청이 진행 중이거나, 줄이 비어 있지 않거나, 받아쓰는 음성 메모가 있거나, 질문이 열려 있거나, 메인이 일하는 중이면 "진행 중인 일이 있어요. 끝나거나 /stop으로 멈춘 뒤 다시 보내 주세요."로 거절한다 |

그 밖의 `/`로 시작하는 글은 Pi 슬래시 명령으로 넘기지 않고 거절한다.

봇은 시작할 때마다(`getMe` 성공 뒤) `setMyCommands`로 Telegram 명령 메뉴에 start, new, status, stop, help를 짧은 설명과 함께 올린다. 기본(영어)과 `language_code: "ko"` 두 번이다. 실패하면 로그만 남기고(토큰 없이) 무시한다.

### 답 보내기

- 4096자 제한에 맞춰 3500자 안팎에서 문단·줄·공백 경계로 나눈다. 여러 조각이면 `(1/3)`처럼 순번을 붙인다.
- Markdown 일부(굵게, 인라인 코드, 코드 블록, http(s) 링크)를 Telegram HTML로 바꾸고 나머지는 모두 이스케이프한다. Telegram이 파싱을 거절하거나(`can't parse entities`) 변환 결과가 4096자를 넘으면 그 조각을 평문으로 다시 보낸다.
- 429는 `retry_after`만큼, 네트워크 실패와 5xx는 1초부터 두 배씩 최대 30초 기다렸다가 다시 보낸다(최대 5번). 그동안 상태는 "재연결 중"이다.

### 알림

- Pickle 방의 상태 전이(질문 생김, 완료, 실패·막힘)를 웹 푸시와 같은 `diffRoomPushEvents`로 판단하고, 방마다 10초에 한 번까지만 보낸다.
- Mac을 쓰는 중(`mac.presence`, 2분)이면 보내지 않는다. Hub의 "Mac을 쓰는 중에도 받기"를 켜면 보낸다. 알림 자체도 끌 수 있다.
- 메인 답장 중 Telegram 요청에 속하지 않은 완료 보고(Pickle·Task 완료를 메인이 정리한 보고)는 질문과 같은 규칙으로만 전문을 보낸다: 마지막 Telegram 메시지 뒤 30분 안이고 Mac을 쓰는 사람이 없을 때(Hub의 "Mac을 쓰는 중에도 받기"를 켜면 쓰는 중에도). 그 밖의 Mac 턴 답장은 보내지 않는다.
- 알림 글에는 Pickle 제목과 상태만 넣는다. 도구 기록, 파일 내용, 화면은 보내지 않는다.
- 수신함: gateway의 Host 링크가 `inbox` 능력을 등록하고, 수신함에 항목이 도착하면(`inboxItemArrived`, 등록 때 오는 목록은 쓰지 않는다) 소유자에게 `📬 제목`과 본문(Markdown, 답과 같이 나눔)을 보낸다. 첨부는 "첨부 N개는 Mac에서 볼 수 있어요"로만 알린다. Pickle 알림과 같은 스위치와 presence 규칙("Mac을 쓰는 중에도 받기" 포함)을 따른다. 수신함 목록과 도착은 웹 채널(폰)로는 가지 않는다.
- 알람: Host가 모든 등록 클라이언트에 보내는 알람 목록(`alarmsUpdated`)에서 상태가 `ringing`으로 바뀐 알람(같은 알람의 같은 `firedAt`은 한 번)을 `⏰ 이름: 메시지`로 보낸다. 울린 지 2분(`ALARM_FORWARD_WINDOW_MS`)이 넘은 것(Mac이 잠든 사이 울린 것, gateway가 늦게 들은 것)과 `missed`는 보내지 않는다. 같은 스위치와 presence 규칙을 따른다.

### 첨부

- 사진: 가장 큰 크기(20MB 이하)를 받아 웹 업로드와 같은 저장소(`Remote/uploads/`)에 넣고 경로를 글 뒤에 붙인다(`submissionTextWithAttachments`). 사진 설명(caption)이 글이 된다.
- 음성 메모(Telegram `voice`, OGG Opus): 10분이나 20MB가 넘으면 받지 않고 그렇게 알린다. 아니면 gateway의 `Remote/tmp/telegram-voice-<무작위>.ogg`에 받아 hub에 `dictation.transcribe`(mime `audio/ogg`)를 보내고, 받아쓴 글을 `🎙️ “…”`로 되돌려 보여 준 뒤(300자에서 자름) 소유자가 그 글을 친 것과 똑같이 다룬다(줄, 질문의 답). 받아쓴 글은 `/`로 시작해도 명령이 아니다. 음성 메모의 설명(caption)은 받아쓴 글 뒤에 붙는다. hub 오류 코드(`macPermission`, `macService`, `macUnavailable`, `noSpeech`, 그 밖)마다 "글로 보내 주세요"로 끝나는 줄을 보낸다. 임시 파일은 hub가 지우고, 요청이 나가지 못했거나 실패하면 gateway가 지운다. 음성 메모 뒤에 보낸 글과 사진은 받아쓰기가 끝날 때까지 기다려 순서를 지키고, 명령과 버튼은 기다리지 않는다.
- 그 밖의 파일(음악 파일, 원형 영상 포함)·스티커·위치는 "글, 사진, 음성 메모만 받을 수 있어요"로 알린다.

### Hub에 보이는 상태

꺼짐 / 토큰 필요 / 연결 중 / 소유자 승인 대기 / 연결됨 / 재연결 중(이유, 다음 시도) / 실패(토큰이 맞지 않음, 이 봇을 다른 곳에서 쓰는 중, 그 밖). 로그에만 남기지 않는다.

## 보안

- 바깥 입력은 gateway만 받는다. 메신저 어댑터는 Telegram으로 나가는 HTTPS 연결만 만들고 포트를 열지 않는다.
- 웹 채널이 꺼져 있으면 gateway는 `/hub`(loopback, 허브 토큰) 말고 모두 404다. `/hub`는 지금처럼 loopback peer와 전달 헤더 없음을 확인한다.
- 소유자 확인, 개인 대화 확인, 포워드·봇 거절은 hub 요청을 만들기 전에 한다(`policy.ts`의 `classifyInbound`).
- 연결 코드는 Telegram 개인 대화로만 나가고, 입력은 Hub에서만 받는다. 5번 틀리면 모두 폐기한다.
- 감사 로그(`Remote/audit.jsonl`)에 메신저 사건을 남긴다: 코드 발급(채널, 사용자 id), 승인 시도(결과), 소유자 연결(`messenger.pair`, 연결한 길), 링크 발급(`messenger.link`)과 틀린 시작 코드(`messenger.link.redeem`), 소유자 해제, 메인 명령(`messenger.command`: 채널, 종류, 글자 수나 음성 바이트 수), 버려진 입력(이유). 메시지 본문, 받아쓴 글, 코드, 토큰은 남기지 않는다.
- 저장 파일 `Remote/messenger/telegram.json`(0600)에는 봇 id·username, 수신 위치, 소유자 id·chat id·표시 이름·승인 시각만 있다.

## 단계

1. **Telegram MVP (이번)**: 개명, Hub 재구성, 채널 구조, 토큰·소유자·메인 대화·질문·명령·알림·사진, 계약 테스트와 가짜 Telegram 서버 통합 스모크.
2. **Picky에게 연결 맡기기와 사용성 (2026-12-10)**: Picky에게 연결 맡기기(결정 14), 링크 연결과 QR(결정 13), 음성 메모, `/new`, 명령 메뉴, Vault·Gmail 승인, 수신함·알람 전달. 메신저는 여전히 Picky 메인 대화만 다룬다.
3. **후속 후보** (사용자가 요청할 때): Pickle 대화(토픽·스레드 매핑), Pickle 질문 답하기, Slack 어댑터, 출처 값(문제가 확인되면).

## 알려진 한계

- 실제 Telegram 서버와 실제 앱 재시작으로는 확인하지 않았다. 사용자 확인 순서: BotFather에서 봇 만들기 → Hub > 원격 접속 > 메신저 > Telegram에 토큰 붙여 넣기 → 켜기 확인 → 봇에게 `/start` → 받은 코드를 Hub에 입력 → 대화.
- Telegram이 메시지를 받아 들인 뒤 gateway가 죽으면 같은 답이 두 번 보일 수는 있다. 지시는 수신 위치를 먼저 저장하고 처리하므로 다시 실행되지 않는다(대신 저장과 처리 사이에 죽으면 그 메시지는 처리되지 않는다).
- 메인이 쉬는지는 gateway가 보는 이벤트(활동, 턴 끝)로 판단한다. Mac 입력이 활동을 보이기 전 아주 짧은 순간에 Telegram 메시지가 나가면 Mac 턴을 끊을 수 있다.
- Mac에서 멈춤을 누른 경우는 끝 이벤트가 없어 8초 대기로 판단한다. 활동을 보이기 전에 멈췄거나 답을 놓치면 10분 뒤에야 "Mac에서 멈췄어요"로 끝난다.
- 턴이 끝난 뒤 3초 대기는 메인이 그 안에 다음 턴의 활동을 보인다는 가정에 기댄다. 3초보다 늦게 활동을 보이는 내부 턴은 Telegram 메시지에 끊길 수 있다.
- 10분이 넘은 메시지는 실행하지 않으므로, Mac이 오래 잠든 사이 보낸 지시는 다시 보내야 한다. Mac 시계나 Telegram의 `date`가 크게 어긋나면 이 판단도 어긋난다.
- 앱이 종료되거나 죽어 gateway가 함께 끝나면 "보내지 못한 메시지가 N개 있어요" 알림을 보낼 수 없다. 그때 줄에 있던 메시지는 알림 없이 사라진다.
- Mac이 잠들거나 Picky가 꺼지면 동작하지 않는다. Telegram은 받지 못한 메시지를 24시간까지만 들고 있다.
- 메신저는 메인 대화만 다룬다. Pickle 방은 웹에서 본다.
- 음성 메모는 Mac이 OGG Opus를 `AVAudioFile`로 열 수 있어야 받아쓴다. macOS 27.2.1에서만 확인했다. 더 오래된 macOS에서 열지 못하면 사용자는 "이 Mac에서 음성 메모를 받아쓰지 못했어요. 글로 보내 주세요." 줄을 받는다.
- 받아쓰는 동안 뒤에 보낸 글과 사진은 기다린다. 받아쓰기가 오래 걸리면(최대 hub 받아쓰기 시간) 그만큼 늦게 나간다.
- 링크로 연결할 때, 링크를 연 사람이 소유자가 된다. 링크가 새어 나가면 Hub 코드와 달리 Mac에서 막을 단계가 없다. 그래서 10분 유효·한 번만·새로 받으면 앞의 것은 무효로 두고, Hub와 CLI가 "다른 사람에게 보내지 마세요"라고 적는다.
- 알람은 울린 뒤 2분 안에 gateway가 들은 것만 보낸다. Picky가 꺼져 있거나 Host 링크가 끊긴 사이 울린 알람은 Telegram으로 가지 않는다.
