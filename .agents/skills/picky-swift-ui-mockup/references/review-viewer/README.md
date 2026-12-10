# 리뷰 창: 보내기 영역 시안 (버전 A · B · C)

피클 HUD의 리뷰 창(`Picky/HUD/Review/`)에서 "무엇을 보낼지 보고, 전체 의견을 쓰고, 보내는 곳"을 어디에 둘지에 대한 제안 목업이다. 세 버전은 같은 문제의 서로 다른 답이라 하나만 고른다.

> 적용: 사용자가 A를 골라 앱에 적용했다(`PickyReviewSendBar`, `PickyReviewSendSheet`, 정책 `PickyReviewSendBarPresentation`). 아래 `0-today-*`는 적용 전 화면이고, B와 C는 적용하지 않았다. 공통 절차는 [목업 런북](../../../../../runbook/swift-ui-mockup.md)을 따른다.

```bash
SKILL=.agents/skills/picky-swift-ui-mockup
bash "$SKILL/scripts/render-mockup.sh" \
  "$SKILL/references/review-viewer/ReviewViewerMockup.swift" build/render-gallery/review-viewer-versions
```

창 크기는 production 기본값 1180×760pt, 사이드바 300pt다. 예시 저장소는 Hub 가이드(`docs/guides/ko/review-window.md`)의 `shop · fix/login-tests`를 이어 쓴다. 모든 버전을 같은 두 상태로 그렸다: 코멘트를 달기 전, 그리고 코멘트 2개 + 전체 의견 + 확인한 파일 1개.

## 지금 (`0-today-*`)

뷰어 아래 바(`PickyReviewSendBar`)가 늘 두 줄(약 61pt)이다.

- 보낼 게 없어도 빈 입력 칸과 꺼진 버튼이 있다.
- 안내 문장("줄 번호 옆 +를 누르거나 끌어서…")은 코멘트를 단 뒤에도 남는다.
- 전체 의견 칸이 한 줄 `TextField`라 줄을 바꿔 쓸 수 없고 긴 의견은 끝이 잘린다.
- 단 코멘트를 한꺼번에 보려면 "피클에 보내기"로 확인 창을 열어야 한다(파일별 개수는 사이드바에 있다).

## 버전

| | 어디에 | 얻는 것 | 내주는 것 |
|---|---|---|---|
| A (`a-*`) | 뷰어 아래 한 줄 | 바가 한 줄(44pt)로 줄고, 보낼 게 없을 때 꺼진 버튼이 없다. 전체 의견은 확인 창의 여러 줄 칸에서 쓴다. 사이드바·뷰어는 그대로라 바뀌는 범위가 가장 작다. | 전체 의견만 보낼 때도 확인 창을 한 번 거친다. 쓰는 동안 코드가 창에 가린다. |
| B (`b-*`) | 왼쪽 사이드바 아래 | 뷰어가 창 끝까지 코드를 보여 준다(+61pt). 사이드바가 위에서 아래로 검토 순서(범위, 파일, 보내기)가 된다. 전체 의견이 여러 줄로 보인다. | 파일 목록이 쓸 높이가 140pt쯤 준다. 커밋이 많고 파일도 많으면 목록 스크롤이 늘어난다. |
| C (`c-*`) | 오른쪽 패널 | 단 코멘트가 목록으로 늘 보이고 누르면 그 줄로 간다. 전체 의견이 여러 줄로 보이고, 뷰어는 창 끝까지 내려간다. | 코드 폭이 280pt 준다(좌우로 나눠 보기에서 특히). 1000pt보다 좁은 창에서는 패널을 펼 자리가 없어 접힌 채 시작한다(`c-3`); 그 폭에서 어떻게 열지 정해야 한다. 바뀌는 범위가 가장 크다. |

세 버전 모두 새 기능은 없다. 같은 코멘트, 같은 전체 의견, 같은 메시지를 보낸다. A만 확인 창의 전체 의견 자리가 읽기에서 입력으로 바뀌고, B와 C의 확인 창은 지금과 같다. 툴바, 타임라인, 파일 목록, diff 줄, 코멘트 카드는 세 버전에서 지금 그대로다(C는 툴바에 패널을 접고 펴는 단추 하나가 더 있다).

추천은 B다. 코드 영역을 가장 많이 돌려주면서 폭을 내주지 않고, 새로 배울 것이 없다. 파일 목록 높이가 걱정이면 A가 가장 안전하다. C는 코멘트를 많이 다는 검토에 가장 좋지만 좁은 창 규칙까지 정해야 한다.

## 문구

| 위치 | 문구 | 비고 |
|---|---|---|
| A, 보낼 게 없을 때 버튼 | 전체 의견만 보내기 | 새 문구. 확인 창을 연다. |
| C, 툴바 단추 | 코멘트 / 코멘트 2 | 새 문구. 패널을 접고 편다. |
| 그 밖 | 기존 `hud.review.*` 키 그대로 | 요약 문장은 `PickyReviewPromptBuilder.summary` |

## 재사용과 한계

- production: `PickyReviewSegmentedControl`, `PickyReviewBranchButton`, `PickyReviewFilterField`, `PickyReviewSendButton`, `PickyReviewTextButtonStyle`, `PickyReviewSidebarRowStyle`, `PickyReviewStatusSymbol`, `PickyReviewPromptBuilder.summary`; 모델 `PickyReviewHunk`·`PickyReviewDiffLine`; 정책 `PickyReviewLinePairing`·`PickyReviewInlineDiff`; tree-sitter 강조; 표가 그릴 때 쓰는 `PickyReviewMetrics`·`PickyReviewDiffGutter`·`PickyReviewFonts`·`PickyReviewPalette`; `DS` 토큰과 `PickyHUDTypography`.
- 다시 그린 것: 툴바 조합, 타임라인 줄, 파일 트리 줄, diff 줄, 파일 머리, 코멘트 카드, 확인 창. production은 AppKit 셀이거나 살아 있는 `PickyReviewStore`가 있어야 그려진다. 여러 줄 입력 칸은 상자와 글자만 그렸다(적용할 때는 `PickyGrowingTextEditor`).
- 장면 10개, 19장(dark/light, 좁은 창은 light만). 변경사항 탭만 그렸다; 보내기 영역은 파일 탭에서도 같은 자리다. 글자 130%는 렌더하지 않았다(리뷰 창 글꼴은 env가 아니라 `PickyAppFontScaleStore`의 정적 배율을 읽는다). hover, 클릭, 입력, 스크롤, VoiceOver는 확인하지 않았다.
- 버전과 별개로 보이는 것: production `PickyReviewSendButton`의 꺼진 상태는 light에서 흰 글자가 `surface3` 위 60% 불투명도로 그려져 거의 보이지 않는다(`0-today-1`, `b-1`, `c-1`의 light).

## 앞선 시안에서 뺀 것

첫 시안(커밋 `df877312`)은 서로 무관한 기능 묶음 셋이었고, 아래는 UX 개선이 아니라 새 기능이라 뺐다.

- 검토를 보낸 시점의 작업 트리를 기억해 "보낸 뒤 바뀐 것만" 보기, 보낸 코멘트의 줄 바뀜/그대로 판정, 다시 요청
- 코멘트 종류(수정 요청·질문·코드 제안)와 종류별 메시지
- 파일 뷰어에서 이전 줄을 제자리에 펼치기, 오른쪽 위치 막대
