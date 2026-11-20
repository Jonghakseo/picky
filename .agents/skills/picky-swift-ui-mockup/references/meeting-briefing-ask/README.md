# 회의 브리핑: 자동 작성 대신 물어보기 시안

회의 전 브리핑을 저절로 쓰지 않고, 회의 N분 전에 도크에서 "브리핑 준비할까요?"를 묻는 제안 목업이다. 앱에 적용한 화면이 아니다. 공통 절차는 [목업 런북](../../../../../runbook/swift-ui-mockup.md)을 따른다.

```bash
SKILL=.agents/skills/picky-swift-ui-mockup
bash "$SKILL/scripts/render-mockup.sh" \
  "$SKILL/references/meeting-briefing-ask/MeetingBriefingAskMockup.swift" build/render-gallery/meeting-briefing-ask
```

## 제안 동작

| 설정 | 동작 |
|---|---|
| 회의 전 브리핑 켬, 자동으로 준비 끔 (새 기본값) | 정한 시각(기본 10분 전)에 도크 회의 행이 "브리핑 준비할까요?"를 묻는다. 누르면 그때 쓰기 시작하고, 다 쓰면 같은 행이 "브리핑 있어요"로 바뀐다. 누르지 않으면 쓰지 않는다. |
| 자동으로 준비 켬 | 지금 동작. 묻지 않고 써서 정한 시각에 수신함에 도착시킨다. |
| 회의 전 브리핑 끔 | 묻지도 쓰지도 않는다. |

- 준비 버튼은 지금 "브리핑"(열기) 버튼이 있는 첫 자리에 둔다. 준비가 끝나면 그 자리가 "브리핑"으로 바뀌어 행 모양이 그대로다.
- 기록 창(시작 10분 전) 안에서는 "기록 시작"이 주 버튼으로 남고, 그보다 일찍 물으면 "브리핑 준비"가 주 버튼이다.
- 둘째 줄은 질문을 앞에 둔다("브리핑 준비할까요? · 10분 뒤"). S·M 행에서 잘려도 시간이 잘리고 질문은 남는다. 지금 "10분 뒤 시작 · 브리핑 있어요"는 M에서도 끝이 잘린다.
- 브리핑이 도착해도 그 회의 행이 떠 있으면 수신함 도착 행은 띄우지 않는다. 수신함에는 그대로 들어간다. 자동 모드에도 같이 적용한다.

## 재사용과 제안

| 영역 | production에서 가져온 것 | 이 시안에서 새로 그린 것 |
|---|---|---|
| 설정 | `PickyHubSettingsCard`, `PickyHubSettingsRow`, `PickyHubMenuPicker`, `PickyHubMeetingBriefingInstructionsRow`, `pickySwitch(.hub)` | "자동으로 준비" 행, "물어보는 시각" 이름과 설명 |
| 도크 | `PickyHUDDockMeetingRow`(준비됨 행), `PickyHUDDockMailRow`(지금의 도착 행), `PickyHUDDockMeetingGlyph`, `PickyHUDDockCompactLanes`, `PickyHUDDockMeetingLayout`, 행 치수 | 묻기·준비 중·못 만듦 행. 레이아웃과 버튼 단계는 production 행을 그대로 따랐다 |
| 카드 | `PickyMeetingCardView`(준비됨 카드), `PickyMeetingCardButton`, `PickyMeetingCardPolicy.metaLine` | 브리핑 자리의 묻기·준비 중·못 만듦 |

## 장면

- `01`~`03` 설정: 물어보기(기본), 자동, 끔.
- `10`~`12` 도크 회의 행 S·M·L, 평소와 포인터를 올렸을 때.
- `20` 브리핑이 도착했을 때 도크: 지금과 제안.
- `30`~`34` 회의 카드: 묻기(기록 창 안), 묻기(기록 창 전), 준비 중, 준비됨, 못 만듦.

12개 장면 × dark/light 24장에 글자 130% 2장(설정 물어보기, 카드 묻기)을 더해 26장이다.

## 그리지 않은 것

- Hub 회의 페이지의 예정 회의 패널("브리핑 예정" 자리)과 캘린더 팝오버. 물어보기 모드에서는 "N분 전에 물어봐요"와 "지금 준비" 버튼이 필요하다.
- 진행 표시는 정적 아이콘이다. 실패 이유 문구는 예시다.
- hover, 상태 전이, 도크 패널 배치는 검증하지 않았다.

## 2차: 회의 페이지에서 제어

사용자 의견("설정보다는 회의 탭에서 제어")에 따라 "자동으로 준비" 스위치를 설정에서 회의 페이지로 옮긴 안이다. 도크 행과 회의 카드는 1차 그대로다. 위 1차의 설정 장면(`01`~`03`)은 이 안의 `20`이 대신한다.

```bash
SKILL=.agents/skills/picky-swift-ui-mockup
bash "$SKILL/scripts/render-mockup.sh" \
  "$SKILL/references/meeting-briefing-ask/MeetingBriefingTabMockup.swift" build/render-gallery/meeting-briefing-tab
```

- 스위치는 목록의 "다가오는 회의" 머리에 "자동 브리핑"으로 둔다(추천). 영향을 받는 회의 바로 위이고, 페이지 머리글을 붐비게 하지 않는다. 머리글에 두는 안(`05`, `06`)은 비교용으로 함께 그렸다. 760pt 창에서는 부제가 세 줄로 밀린다.
- 예정 회의 패널의 첫 줄이 브리핑 상태를 말한다: "브리핑 · 10분 전에 물어봐요"(물어보기), "브리핑 · 10분 전에 도착해요"(자동), 준비 중, 예정, 있어요, 못 만듦. 쓰기 전에는 "지금 준비", 못 만들었으면 "다시 준비" 버튼이 있다. 좁은 패널에서는 버튼이 문장 아래로 내려간다.
- 설정에는 브리핑 켜기/끄기, 시각 하나("브리핑 시각": 묻는 시각이자 자동일 때 도착 시각), 지침만 남긴다. 브리핑을 끄면 회의 페이지의 스위치도 숨긴다.
- 스위치는 목록의 머리 줄 레이아웃 안에 둔다. 머리 줄을 스위치 높이로 잡고 아래에 `space2`(8pt)를 둬서 첫 회의의 선택 배경과 붙지 않게 했고, 220pt 목록에서는 스위치가 머리 아래 줄로 내려간다. 목록 행은 production `PickyHubMeetingRow`, 검색 칸은 정적 그림이다. 상세 패인의 머리는 production 토큰으로 다시 그렸고, 그 아래 맥락·메모·자료 칸은 생략했다.
- 장면: `01`~`04` 페이지(물어보기, 자동, 준비됨, 760pt), `05`~`06` 머리글 배치 비교, `10` 패널 상태 6가지, `20` 정리한 설정. dark/light 16장에 글자 130% 1장.
