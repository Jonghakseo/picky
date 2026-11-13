# Vault (인증 정보) 시안

[Vault 기획서](../../../../../docs/vault-plan.md)의 제안 목업이다. 앱에 적용한 화면이 아니다. 공통 절차는 [목업 런북](../../../../../runbook/swift-ui-mockup.md)을 따른다.

## 재사용과 제안

| 영역 | production에서 가져온 것 | 이 시안에서 새로 그린 것 |
|---|---|---|
| Hub 페이지 | `PickyHubTheme`, `PickyHubButton`, `PickyHubInlineStatus`, `pickyHubCard`, `pickyHubInputChrome`, `PickyHubSettingsRowDivider`. 콘텐츠 폭 780pt | 인증 정보 페이지, 목록 행, 탭, 빈 상태 |
| Hub 창 | 창 크기 1020×720, 사이드바 폭 190pt, nav 행 치수, `PickyHubPage`의 메뉴 이름과 아이콘, 로고 에셋 | 사이드바 자체(같은 토큰으로 다시 그림, 아래쪽 앱 조작 버튼 없음), 새 메뉴 행 |
| 다이얼로그 | `PickyHubModalHeader`, `PickyHubModalOverlay`의 radius·fill·border, 폭 560pt | 항목 상세, 추가, OTP 추가, 1Password 연결, Chrome 가져오기 |
| HUD 승인 카드 | `PickyAskUserQuestionFormBody`(선택 행), `PickyQuestionPrimaryButtonStyle`, `PickyQuestionGhostButtonStyle`, `PickyQuestionMarkdown`, `PickyConversationBubbleLayout`, `hud.question.needed` 문구 | 카드 머리와 꼬리(거절/허용, "답이 없으면 N초 뒤 거절" 줄, 경고 줄) |
| HUD 구석 카드 | `PickyHUDNoticeCard`(Chrome 연결 허용 대기와 같은 컴포넌트) | 문구와 버튼 구성 |
| HUD 값 요청 카드 | 말풍선 모양, 버튼 스타일, `DS`, `PickyHUDTypography` | 카드 전체 |
| 대화 | `PickyUserBubbleView` | Picky의 답 문장(예시) |

메뉴, 스위치, 입력 칸, 체크박스, 라디오는 오프스크린 렌더가 흔들리지 않게 정적인 모양으로 그렸다. 쓰기 전 확인 메뉴는 native 팝업을 본뜬 그림이다. OTP 코드, 남은 시간, 진행 단계, 개수는 고정 값이다.

## 장면

- `01`~`04` 페이지: 창 안의 목록, 목록 단독, 쓰기 전 확인 메뉴, 빈 상태.
- `05`~`07` 항목 상세: 웹 로그인(OTP 포함), API 토큰, 1Password 연결.
- `08`~`09` 추가: 웹 로그인, API 토큰.
- `10`~`10c` OTP 추가: Picky에게 맡기기와 직접 넣기, Picky가 등록하는 중, QR을 직접 넣은 뒤.
- `11` 1Password에서 연결.
- `12`~`13c` Chrome에서 가져오기: 바로 읽기, 키체인 허용 대기, 허용하지 않았을 때, 읽은 뒤, 내보낸 파일로, 파일을 읽은 뒤.
- `14` 가져온 직후의 목록.
- `20`~`22` 승인 카드: API 토큰, 로그인과 OTP(30초 뒤 거절), 명령에 넘기기.
- `23`~`24` 알리고 N초 뒤 사용: 대기 카드, 쓴 뒤와 취소한 뒤.
- `25`~`26` 한 번 쓰는 값 요청: 명령에 넘김, 인증 정보에 저장.
- `27`~`28` 말로 OTP 등록을 시켰을 때: 확인 카드, 마친 뒤.
- `29` 참고: 같은 승인 요청을 지금 production 질문 카드(`PickyQuestionBubbleView`)에 그대로 넣은 모습. 버튼이 건너뛰기/제출이다.

30개 장면 × dark/light 60장에 글자 130% 3장(목록, 웹 로그인 상세, Chrome 바로 읽기, dark)을 더해 63장이다.

## 기획서와 다르게 그린 곳

- 기획서 5.1은 "승인"과 "답이 없을 때"를 두 설정으로 적는다. 목록 행에서는 한 메뉴로 합쳤다(바로 쓰기 / 알리고 N초 뒤 사용 / 물어보고 쓰기 / 물어보고, N 뒤 거절). 항목 상세에서는 기획서대로 나뉜다.
- 비밀번호와 OTP가 둘 다 물어보기면 승인 카드 하나로 묻는다(`21`).
- 승인 카드의 "거절"을 선택 행이 아니라 버튼으로 뒀다. 지금 질문 카드는 건너뛰기/제출이라 이 버튼 이름은 앱 변경이 필요하다(`29`와 비교).
- 시간 선택지는 알리고 3/5/10초, 거절 30초/1분/5분으로 그렸다. 값은 정해진 것이 아니다.

## 재현

```bash
SKILL=.agents/skills/picky-swift-ui-mockup
bash "$SKILL/scripts/render-mockup.sh" \
  "$SKILL/references/vault/VaultMockup.swift" \
  build/render-gallery/vault-proposal
```

정적 렌더라 메뉴 펼침, 스위치, 입력, 포커스, hover, 카운트다운, 스크롤, macOS 키체인 창, 1Password 승인 창, 실제 가져오기와 로그인 흐름은 검증하지 않는다. 폰 PWA의 승인 화면은 이 시안에 없다.
