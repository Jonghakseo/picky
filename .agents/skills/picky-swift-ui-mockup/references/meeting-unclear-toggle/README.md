# 받아쓰기 탭: 알아듣기 어려운 줄 스위치 시안

Hub 회의 > 받아쓰기 탭 아래쪽의 "알아듣기 어려운 줄 N개 보기 / 숨기기"가 버튼인데 회색 라벨처럼 읽힌다는 제보(Slack #feedback, 0.23.8 build 3628, 2026-12-01)에 대한 제안 목업이다. 앱에 적용한 화면이 아니다. 공통 절차는 [목업 런북](../../../../../runbook/swift-ui-mockup.md)을 따른다.

```bash
SKILL=.agents/skills/picky-swift-ui-mockup
bash "$SKILL/scripts/render-mockup.sh" \
  "$SKILL/references/meeting-unclear-toggle/MeetingUnclearToggleMockup.swift" build/render-gallery/meeting-unclear-toggle
```

## 지금 무엇이 헷갈리나

`PickyHubMeetingTranscriptView.unclearToggle`은 `.buttonStyle(.plain)` 버튼이고 글자는 caption·`textSecondary`다. 바로 위 "보고 있는 받아쓰기" 라벨과 크기·색이 거의 같아서 값 없는 라벨 한 줄로 읽힌다. 문구는 눌렀을 때 할 일("보기"/"숨기기")인데, 사용자는 이것을 지금 상태로 읽는다.

## 안

| 안 | 모양 | 판단 |
|---|---|---|
| 추천: 찾기 줄 스위치 (`10`~`12`) | 찾기 칸 오른쪽에 "? 알아듣기 어려운 줄 표시 3개" + mini 스위치 | 목록을 거르는 보기 옵션이므로 거르는 목록 위, 찾기 칸 옆에 둔다. 찾기 개수와 재생 막대 표시도 이 스위치에 따라 바뀌므로 같은 줄에 있는 게 맞다. 긴 받아쓰기에서도 스크롤하지 않고 보인다. 푸터에는 받아쓰기 선택과 다시 정리만 남는다. 모양은 목록의 "자동 브리핑" 스위치(`PickyHubMeetingsList.autoBriefingSwitch`)와 같다. |
| 대안 A: 푸터 스위치 (`20`, `21`) | 지금 자리에 같은 스위치 | 바꾸는 범위가 가장 작다. 목록 끝까지 내려가야 보이는 문제는 남는다. |
| 대안 B: 버튼 유지 (`30`, `31`) | `PickyHubButton`(보조) + 눈 아이콘 | 누르는 것이라는 건 분명해지지만, 상태는 여전히 문구를 읽어야 안다. 버튼 두 개가 세로로 쌓인다. |

## 문구 (추천안)

| 키 | Before | After |
|---|---|---|
| `hub.meetings.transcript.unclear.show` / `.showOne` / `.hide` | 알아듣기 어려운 줄 %lld개 보기 / 1개 보기 / 숨기기 (상태마다 바뀜) | 스위치 라벨 "알아듣기 어려운 줄 표시" + 개수 "%lld개" (상태와 무관) |
| 영어 | Show %lld unclear lines / Hide unclear lines | Show unclear lines · %lld |

스위치 라벨은 켰을 때의 효과를 말한다(UX writing 가이드의 설정 토글 규칙). 도움말로 `hub.meetings.transcript.suspect`("받아쓴 글이 정확하지 않을 수 있어요")에 "정리에는 쓰지 않았어요"를 더할지는 적용할 때 정한다.

## 재사용과 한계

- production: `PickyHubMenuPicker`, `PickyHubButton`, `pickySwitch(.hub)` mini, `pickyHubInputChrome`, `PickyHubMeetingHighlight`, `PickyHubMeetingsPresentation`(화자 라벨, 시각, 숨김 목록), `PickyHubTheme`·`DS` 토큰.
- 다시 그린 것: 받아쓰기 줄(`PickyHubMeetingSegmentRow`가 private), 찾기 줄, 푸터. 같은 토큰과 치수를 썼다.
- 빠진 것: 재생 막대와 화자 이름 안내 줄(이 시안에서 바뀌지 않음). 실제 목록은 스크롤되지만 여기서는 모든 줄을 펼쳤다. 패인 폭은 600pt(1020pt 창)와 420pt(760pt 창)로 고정했다.
- 장면 9개 × dark/light 18장 + 글자 130% 2장(`10` dark, `12` light) = 20장. hover, 스위치 전환, 스크롤, VoiceOver는 확인하지 않았다.
