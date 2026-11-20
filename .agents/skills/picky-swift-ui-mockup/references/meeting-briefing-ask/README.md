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
