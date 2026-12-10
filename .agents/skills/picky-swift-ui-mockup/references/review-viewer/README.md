# 리뷰 창(변경사항·파일 뷰어) 개선 시안 3개

피클 HUD의 리뷰 창(`Picky/HUD/Review/`)에서 고칠 만한 곳 세 군데의 제안 목업이다. 앱에 적용한 화면이 아니다. 공통 절차는 [목업 런북](../../../../../runbook/swift-ui-mockup.md)을 따른다.

```bash
SKILL=.agents/skills/picky-swift-ui-mockup
bash "$SKILL/scripts/render-mockup.sh" \
  "$SKILL/references/review-viewer/ReviewViewerMockup.swift" build/render-gallery/review-viewer-proposals
```

창 크기는 production 기본값 1180×760pt, 사이드바 300pt, 보기 영역 880pt(좁은 창은 760pt 창의 460pt)다. 예시 저장소는 Hub 가이드(`docs/guides/ko/review-window.md`)의 `shop · fix/login-tests`를 이어 쓴다.

## 안 1. 보낸 뒤 바뀐 것만 보기 (`p1-*`)

**지금:** "피클에 보내기" 뒤 피클이 고치면, 다시 열었을 때 보이는 건 여전히 HEAD 이후 전체 변경이다. 무엇이 리뷰 때문에 바뀌었는지는 다시 다 읽어야 안다. 확인함 표시는 파일 diff가 조금만 바뀌어도 통째로 풀린다. 보낸 코멘트는 앱을 끄기 전까지 초록 테두리와 "✓ 보냄"으로 남지만, 앵커가 작업 트리의 줄 번호라 피클이 위에 줄을 넣으면 엉뚱한 줄에 붙고, 그 줄이 바뀌었는지도 알려 주지 않는다.

**제안:**

- 보낼 때 작업 트리를 기억해 둔다(Host가 임시 index로 `git write-tree`, 작업 트리는 건드리지 않음). 타임라인의 "커밋 안 된 변경" 아래에 "검토 보낸 뒤" 줄이 생기고, 고르면 기억한 트리 → 지금의 diff만 보인다.
- 보낸 코멘트의 앵커 버전을 그 트리로 둔다. 그러면 "검토 보낸 뒤" 보기의 왼쪽 면이 정확히 그 버전이라, 코멘트가 보낸 시점의 줄에 붙고, 그 줄이 hunk 안에 있는지로 "줄 바뀜 / 그대로"를 판정할 수 있다.
- 보기 맨 위에 보낸 코멘트 목록. 줄이 그대로인 것부터, "다시 요청"은 원래 코멘트를 인용한 새 코멘트를 만든다.
- 전체 보기에서는 맨 위 안내와 파일 목록의 파란 점(새로고침 버튼의 "새 변경사항" 점과 같은 문법)으로 알려 준다.

"줄 바뀜"은 반영됐다는 뜻이 아니다(예시의 릴리즈 노트 코멘트는 줄은 그대로지만 CHANGELOG에서 반영됐다). 그래서 상태 칩은 사실만 말하고, 목록 머리에 "반영됐는지는 직접 확인해 주세요"를 둔다.

## 안 2. 코멘트 의도: 수정 요청 · 질문 · 코드 제안 (`p2-*`)

**지금:** 코멘트는 한 종류이고 메시지는 "각 코멘트를 반영해 주세요"로 시작한다(`PickyReviewPromptBuilder`). "왜 이렇게 했어요?"라는 질문도 수정 지시로 읽혀 피클이 코드를 바꿀 수 있다. 정확한 코드를 원할 때는 글로 풀어 써야 한다.

**제안:**

- 입력 칸 오른쪽 위에 툴바와 같은 `PickyReviewSegmentedControl`로 수정 요청(기본값) · 질문 · 코드 제안을 고른다. 안내 줄 앞부분이 피클이 무엇을 하는지 말한다("피클이 답만 하고 코드는 그대로 둬요").
- 코드 제안은 고른 줄이 채워진 코드 칸을 고쳐 쓰고, 아래 미리보기가 diff 색과 `PickyReviewInlineDiff` 강조로 바뀌는 부분을 보여 준다. 이유는 선택이다.
- 저장된 카드와 보내기 확인에 종류 칩이 붙고, 메시지는 첫 줄에 종류별 할 일을 적은 뒤 `[코드 제안]`·`[질문]`·`[수정 요청]` 꼬리표와 바꿀 코드를 담는다.

## 안 3. 파일 뷰어에서 바뀐 곳을 제자리에서 보기 (`p3-*`)

**지금:** 파일 뷰어는 바뀐 줄의 색 막대와 지운 자리의 빨간 쐐기만 보여 준다. 무엇에서 바뀌었는지는 "변경사항에서 보기"로 넘어가야 알고, 위아래 버튼은 몇 번째 변경인지, 파일 전체에서 변경이 어디 몰려 있는지 알려 주지 않는다.

**제안:**

- 색 막대나 쐐기를 누르면 그 블록 바로 아래(쐐기는 그 자리)에 마지막 커밋의 줄이 diff 색으로 펼쳐지고, 지금 줄은 추가 줄처럼 바뀐 글자가 강조된다. 펼친 머리에서 바로 코멘트를 달거나 변경사항 보기로 넘어간다. 좁으면 설명이 먼저 빠지고 버튼이 아이콘으로 바뀐다.
- 머리의 위아래 버튼 사이에 "변경 3/5".
- 오른쪽 위치 막대: 바뀐 줄(색), 지운 자리(쐐기), 코멘트(점), 지금 블록(테두리), 보이는 범위(회색 상자). 줄 위치는 `PickyReviewChangeMarks`가 계산한 그대로다.

## 재사용과 한계

- production: `PickyReviewSegmentedControl`, `PickyReviewBranchButton`, `PickyReviewFilterField`, `PickyReviewSendButton`, `PickyReviewTextButtonStyle`, `PickyReviewSidebarRowStyle`, `PickyReviewStatusSymbol`; 모델 `PickyReviewHunk`·`PickyReviewDiffLine`·`PickyReviewFileDiff`; 정책 `PickyReviewLinePairing`·`PickyReviewInlineDiff`·`PickyReviewChangeMarks`; tree-sitter 강조(`PickyReviewSyntaxEngine`, `PickyReviewSyntaxLayout`); 표가 그릴 때 쓰는 `PickyReviewMetrics`·`PickyReviewDiffGutter`·`PickyReviewFileGutter`·`PickyReviewFonts`·`PickyReviewPalette`; `DS` 토큰과 `PickyHUDTypography`.
- 다시 그린 것: 툴바 조합, 타임라인 줄, 파일 트리 줄, diff·파일 줄, 파일 머리, 코멘트 카드, 입력 칸, 보내기 확인. production은 AppKit 셀이거나 살아 있는 `PickyReviewStore`가 있어야 그려진다. hunk 줄의 숨긴 줄 펼치기 버튼은 `•••`로 그렸고, 입력 칸의 위쪽 꼬리는 생략했다.
- 장면 13개, dark/light 24장(안 3의 쐐기 장면은 dark, 좁은 창은 light만). 글자 130%는 렌더하지 않았다(리뷰 창 글꼴은 env가 아니라 `PickyAppFontScaleStore`의 정적 배율을 읽는다). hover, 클릭, 스크롤, 위치 막대 드래그, VoiceOver, 실제 git 계산은 확인하지 않았다.
- 덤으로 보인 것: production `PickyReviewSendButton`의 비활성 상태는 light에서 흰 글자가 `surface3` 위 60% 불투명도로 그려져 거의 보이지 않는다(`p1-*-light` 오른쪽 아래).
