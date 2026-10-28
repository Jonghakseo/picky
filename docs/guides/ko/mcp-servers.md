---
id: mcp-servers
kind: guide
level: advanced
publishedOn: 2026-10-12
order: 21
---

# MCP 서버 연결

MCP 서버를 추가하고, 메인 에이전트만 쓰게 할지 정해요.

## 1

Hub의 플러그인에서 MCP 서버 탭을 열고 서버 추가를 눌러요. 서버 항목 하나와 이름을 넣거나, 다른 앱의 mcpServers 블록을 통째로 붙여 넣을 수 있어요.

![MCP 서버 연결 (1)](../../../Picky/Resources/HubGuides/guide-mcp-servers-1-ko.png)

## 2

추가한 서버의 연결 상태를 확인해요. ‘로그인 필요’로 보이면 ‘로그인’을 눌러 브라우저에서 권한을 승인해요. 연결에 실패하면 카드에 표시된 오류를 확인해요. 사용 범위를 ‘메인 에이전트만’으로 바꾸면 Pickle에서는 이 서버를 쓰지 않아요. 변경은 자동으로 적용되며, 응답이나 백그라운드 작업이 진행 중이면 끝난 뒤 반영돼요.

![MCP 서버 연결 (2)](../../../Picky/Resources/HubGuides/guide-mcp-servers-2-ko.png)
