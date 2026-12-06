# 생각 중 칩 → 생각 과정 패널 (제안 목업)

피클 HUD의 presence 칩이 '생각 중'이나 '답 쓰는 중' 계열일 때 누르면, 도구 패널 대신 같은 사이드 패널 자리에 이번 턴의 생각 과정을 여는 제안안이다. 앱에는 적용되지 않았다. 현재는 칩이 항상 도구 패널을 열고, 생각 메시지(`.agentThinking`)는 `PickyTurnBodyPolicy`가 대화에서 걸러낸다(`design/proposals/messenger-ux-2026-10.md` §157 결정).

- 패널: 헤더는 `PickyToolCallPanelHeader`와 같은 줄(40pt, `PickyReportToolButtonStyle`). '도구 기록'으로 기존 도구 패널로 넘어간다.
- 본문: 이번 턴의 생각 블록을 시간 순서로, 블록 사이에 실행된 도구를 한 줄로 끼운다(누르면 그 호출을 도구 패널에서 연다). 진행 중 블록은 강조색 막대와 커서로 표시한다.
- 아래 안내: 모델에 따라 요약본만 오거나 일부가 빠질 수 있음을 밝힌다.
- 빈 상태: 생각 수준 off이거나 모델이 생각 텍스트를 보내지 않은 턴.
- production 재사용: `PickyUserBubbleView`, `PickyConversationPresenceRow`, `PickyConversationComposerView`, 사이드 패널 셸(surface1, panel radius, borderSubtle), `PickyReportSidePanelLayout`의 gap·최소 폭.

재현:

```bash
SKILL=.agents/skills/picky-swift-ui-mockup
OUT=build/render-gallery/thinking-panel-proposal
bash "$SKILL/scripts/render-mockup.sh" "$SKILL/references/thinking-panel/ThinkingPanelMockup.swift" "$OUT"
python3 "$SKILL/scripts/make-gallery.py" "$OUT" --title "생각 과정 패널 시안"
```

정적 렌더라 클릭, 스트리밍, 자동 스크롤, hover, 130% 글자 크기는 검증하지 않는다.
