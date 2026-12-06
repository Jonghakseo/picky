# 생각 중 칩 → 작업 과정 패널 (제안 목업, 실데이터)

피클 HUD의 presence 칩을 누르면 칩 문구('생각 중', '답 쓰는 중', '파일 읽는 중' 등)와 상관없이, 도구 패널 대신 같은 사이드 패널 자리에 이번 턴의 작업 과정(생각과 도구 호출을 나온 순서대로)을 여는 제안안이다. 앱에는 적용되지 않았다. 현재는 칩이 항상 도구 패널을 열고, 생각 메시지(`.agentThinking`)는 `PickyTurnBodyPolicy`가 대화에서 걸러낸다(`design/proposals/messenger-ux-2026-10.md` §157 결정).

## 데이터

패널 내용은 지어낸 예시가 아니라 실제 Pi 세션 파일(`~/.pi/agent/sessions/.../*.jsonl`)에서 읽는다. `extract_pi_session.py`가 사용자 턴마다 assistant 메시지의 `thinking`과 `toolCall`을 나온 순서대로 JSON에 옮기고, 목업은 `THINKING_PANEL_FIXTURE`로 그 JSON을 읽는다. 시각은 그 블록을 담은 Pi 메시지가 끝난 시각이다. fixture에는 대화 원문이 들어가므로 커밋하지 않고 `build/render-gallery/` 아래에 둔다.

실데이터로 확인한 사실:

- Claude(Opus, thinking medium)의 생각은 대화가 한국어여도 영어 요약문으로 온다. 블록당 대개 100~500자, 길면 2,000자 이상.
- 모든 assistant 메시지에 생각이 있지는 않다. 첫 생각 전에 도구 호출이 여러 개 먼저 나오기도 한다.
- 데몬은 턴이 끝나면 `agent_thinking` 메시지를 지운다(`runtime-event-handler.ts`의 `clearAllThinking`, `terminal-durable-commit.ts`). 지난 턴의 생각을 보여 주려면 Pi 세션 파일에서 읽어야 한다.

## 시안

- 패널 이름은 '작업 과정'. 생각과 도구가 한 목록에 함께 나오므로 '생각 과정'이라고 부르지 않는다. 헤더는 `PickyToolCallPanelHeader`와 같은 줄(40pt, `PickyReportToolButtonStyle`)이고, 따로 '도구 기록' 버튼을 두지 않는다. 도구 줄을 누르면 그 호출의 상세가, 창 버튼을 누르면 기존 도구 기록 창이 열린다.
- 생각 블록을 시간 순서로, 블록 사이에 실행된 도구를 한 줄로 끼운다. 연속 도구가 4개 이상이면 앞 2개와 '도구 N개 더'로 접는다.
- 진행 중인 항목은 강조색으로 표시한다: 생각 블록은 막대와 커서, 도구 줄은 '실행 중'과 테두리. 패널은 아래를 따라간다(정적 렌더라 아래 기준으로 잘라 보여 준다).
- production 재사용: `PickyUserBubbleView`, `PickyConversationPresenceRow`, `PickyConversationComposerView`, 사이드 패널 셸, `PickyReportSidePanelLayout`의 gap·최소 폭.

재현:

```bash
SKILL=.agents/skills/picky-swift-ui-mockup
OUT=build/render-gallery/thinking-panel-real
mkdir -p "$OUT"
python3 "$SKILL/references/thinking-panel/extract_pi_session.py" <pi-session.jsonl> "$OUT/fixture.json"
THINKING_PANEL_FIXTURE="$PWD/$OUT/fixture.json" bash "$SKILL/scripts/render-mockup.sh" \
  "$SKILL/references/thinking-panel/ThinkingPanelMockup.swift" "$OUT"
python3 "$SKILL/scripts/make-gallery.py" "$OUT" --title "작업 과정 패널 시안 (실데이터)"
```

장면은 fixture의 앞 세 턴을 쓴다(조사 턴, 긴 작업 턴, 도구 없는 짧은 턴). 진행 중 장면은 턴을 특정 생각 블록이나 도구 호출에서 잘라 만든다. 정적 렌더라 클릭, 스트리밍, 자동 스크롤, hover, 130% 글자 크기는 검증하지 않는다.
