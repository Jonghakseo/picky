# MCP 서버 추가·편집 시안

Hub > 통합 > MCP 서버의 제안 목업이다. 앱에 적용한 화면이 아니다.

- 재사용: `PickyHubTheme`, `PickyHubButton`, `PickyHubModalHeader`, `PickyHubInlineStatus`, `pickyHubCard`, `pickyHubInputChrome`. 모달 크롬은 `PickyHubModalOverlay`의 radius·fill·border를 옮겼고, 폭은 `presentAddDialog`의 560pt다. 목록 장면은 통합 페이지 콘텐츠 폭 780pt다.
- 제안: 추가 창의 두 탭(Picky에게 부탁 / 직접 입력), 준비·검토·연결 확인·자동 수정·연결됨 단계, 비밀값 직접 입력 칸, 서버 카드의 편집 버튼과 검토 대기 카드, 편집 창(stdio 폼, HTTP 폼, 서버 항목만의 원본 JSON, 말로 수정 후 변경점 검토).
- 메뉴 피커·입력란·토글은 오프스크린 렌더가 흔들리지 않게 정적인 모양으로 그렸다.
- 장면 14개 × dark/light, 토큰 입력 검토와 stdio 편집은 글자 130%를 더해 30장.

```bash
SKILL=.agents/skills/picky-swift-ui-mockup
bash "$SKILL/scripts/render-mockup.sh" \
  "$SKILL/references/mcp-servers/McpServersMockup.swift" \
  build/render-gallery/mcp-servers-proposal
python3 "$SKILL/scripts/make-gallery.py" build/render-gallery/mcp-servers-proposal \
  --title "MCP 서버 추가·편집 SwiftUI 시안"
```

정적 렌더라 탭 전환, 입력, 포커스, 비밀값 보기 토글, 실제 에이전트 Task 진행, 연결 상태 전이는 검증하지 않는다.
