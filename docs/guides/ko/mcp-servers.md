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

Hub의 ‘통합’에서 MCP 서버 아래 ‘서버 추가’를 눌러요. ‘Picky에게 부탁’에 서비스 이름이나 설치 문서 링크를 적으면 Picky가 설정을 만들어 보여 줘요. 검토한 뒤 토큰 같은 비밀값은 직접 넣어요. 설정을 이미 알고 있으면 ‘직접 입력’에서 서버 항목과 이름을 넣거나, 다른 앱의 mcpServers 블록을 통째로 붙여 넣어요.

![MCP 서버 연결 (1)](../../../Picky/Resources/HubGuides/guide-mcp-servers-1-ko.gif)

## 2

추가한 서버의 연결 상태를 확인해요. ‘로그인 필요’로 보이면 ‘로그인’을 눌러 브라우저에서 권한을 승인해요. 연결에 실패하면 서버 줄에 표시된 오류를 확인하고, 원래 메시지는 ‘자세히’에서 봐요. ⋯ 메뉴의 ‘사용 범위’에서 ‘메인 에이전트만’을 고르면 피클에서는 이 서버를 쓰지 않아요. 변경은 자동으로 적용되며, 응답이나 백그라운드 작업이 진행 중이면 끝난 뒤 반영돼요.

![MCP 서버 연결 (2)](../../../Picky/Resources/HubGuides/guide-mcp-servers-2-ko.png)
