# 가상 회의 시안

[가상 회의 기획서](../../../../../docs/virtual-meeting-plan.md)의 1단계 화면을 그린 제안 목업이다. 구현한 화면이 아니다. 공통 절차는 [목업 런북](../../../../../runbook/swift-ui-mockup.md)을 따른다.

```bash
SKILL=.agents/skills/picky-swift-ui-mockup
bash "$SKILL/scripts/render-mockup.sh" \
  "$SKILL/references/virtual-meeting/VirtualMeetingMockup.swift" build/render-gallery/virtual-meeting
```

## 제안 동작

| 화면 | 동작 |
|---|---|
| 회의 페이지 | 머리에 "가상 회의" 버튼. 누르면 시작 시트가 열린다. |
| 시작 시트 | 아젠다만 쓰면 시작한다. 상대는 칩에서 고르고, 고른 상대가 어떻게 말하는지 칩 아래 한 줄로 보인다. "직접 만들기"는 설명 칸을 열고, "다음에도 쓰게 저장"을 켜면 이름을 붙여 상대 목록에 남긴다. |
| 도크 행 | 진행 중인 가상 회의는 도크 맨 위에 뜬다. 포인터를 올리면 "대화 끝내기"와 "잠시 멈추기"(멈춘 뒤에는 "이어서 대화")가 나온다. |
| 회의 카드 | 지금까지의 대화, 지금 누가 말하는지 한 줄, 글 입력 칸. 글로 보낸 말도 내 말로 남고 Picky는 목소리로 답한다. |
| 끝난 카드 | 정리와 할 일 사이에 피드백. "이어서 대화"로 끝난 회의를 다시 연다. |

- 색은 마이크를 따른다. 마이크가 열려 있으면 빨강이다: 핸즈프리는 대화 내내, 눌러서 말하기는 누르고 있는 동안만. 그래서 핸즈프리에서는 말하는 사람이 바뀌어도 행의 색이 바뀌지 않고 아이콘만 바뀐다(마이크, 파형, 점 세 개).
- 도크 행의 두 버튼은 모두 중립색이다. 좁은 행에서는 "대화 끝내기"가 아이콘으로 접히고 "잠시 멈추기"가 글자를 지킨다. 멈춘 행에서는 "이어서 대화"가 주 버튼이다.
- 회의 기록의 녹음 중 행에는 버튼이 없다(2026-11-05 결정). 가상 회의 행은 그 규칙의 예외다. 음성 단축키가 회의로 가 있는 동안 메인 Picky에게 말하려면 여기서 멈춰야 하기 때문이다.
- 스스로 멈춘 행의 둘째 줄은 "잠시 멈춤"을 앞에 둔다. S 행에서 잘려도 멈췄다는 사실은 남는다.

## 재사용과 제안

| 영역 | production에서 가져온 것 | 이 시안에서 새로 그린 것 |
|---|---|---|
| Hub | `PickyHubButton`, `PickyHubModalHeader`, `PickyHubVaultField`, `PickyHubVaultSegmentedControl`, `pickyCheckbox(.hub)`, `pickyHubInputChrome` | 시작 시트, 상대 칩, 페이지 머리의 버튼 배치 |
| 도크 | `PickyHUDDockMeetingRow`(정리하는 중, 정리됨 행), `PickyHUDDockCompactLanes`, `PickyHUDDockMeetingLayout`, 행 치수와 톤 | 대화 중과 멈춤 행. 레이아웃과 버튼 단계는 production 행을 그대로 따랐다 |
| 카드 | `PickyMeetingCardButton`, `PickyMeetingCardComposer`, `PickyMainAgentMarkdownText`, `PickyMeetingActionListView` | 대화 카드, 끝난 카드의 피드백과 "이어서 대화" 줄 |

## 장면

- `01` 회의 페이지 머리.
- `10`~`12` 시작 시트: 기본, 상대와 자료를 정했을 때, 상대 직접 만들기.
- `20`~`22` 도크 행 S·M·L, 평소와 포인터를 올렸을 때.
- `30`~`34` 회의 카드: 듣는 중, Picky가 말하는 중, 막 시작했을 때(눌러서 말하기, 자료 읽는 중), 스스로 멈춤, 끝난 뒤.

12개 장면 × dark/light 24장에 글자 130% 2장(시작 시트, 듣는 중 카드)을 더해 26장이다.

## 그리지 않은 것

- Hub 회의 목록의 가상 회의 행과 상세 페이지(정리 탭의 피드백, 전사 탭, 재생 막대), 저장한 상대를 고치거나 지우는 화면, 도크 "새로 만들기"의 가상 회의 항목, 가로 도크.
- 상대 칩은 production `PickyHubPluginCategoryChip`의 색과 크기를 쓰되 캡슐 대신 둥근 사각형으로 그렸다. 오프스크린 렌더가 캡슐 양 끝에 자국을 남긴다. 줄바꿈도 `PickyHubWrappingHStack` 대신 네 개씩 끊었다.
- 글 입력 칸은 정적이다. 진행 표시(받아쓰는 중인 말, 파형)는 정지 화면이다.
- hover, 상태 전이, 도크 패널 배치, 시트의 스크롤은 검증하지 않았다. 상대 직접 만들기 시트는 747pt라 기본 Hub 창(720pt)에서는 스크롤된다.
