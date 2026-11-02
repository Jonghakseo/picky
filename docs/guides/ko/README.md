# Picky 가이드

Picky는 보고 있는 화면에서 바로 묻는 Mac 앱이에요. 궁금한 곳을 표시하고 말이나 글로 물어보고, 오래 걸리는 일은 맡겨두고 내 일을 이어가요. [picky.day](https://picky.day/ko/guides/)에서도 볼 수 있어요.

[English](../en/README.md) · [Picky](https://picky.day/ko/)

## 입문

- [말로 물어보기](voice.md): 매출표에서 거래처별 합계를 만들고 싶을 때, 어디를 눌러야 하는지 물어봐요.
- [글로 물어보기](quick-input.md): 말하기 어려울 땐 앱을 바꾸지 않고 커서 옆 입력창에 질문을 써서 보내요.
- [Pickle에게 맡기기](pickle.md): 견적 비교처럼 시간이 걸리는 일은 Pickle에게 맡기고, 진행 상황은 도크에서 확인해요.
- [화면에 표시하며 묻기](ink-mark.md): 물어보는 동안 열 제목에 동그라미를 그려 어느 항목을 기준으로 묶을지 알려줘요.
- [어떤 화면이 같이 가는지](screen-context.md): 다음 요청에 보낼 화면을 파란 테두리로 확인하고, 원하지 않는 화면은 제외해요.
- [화면 표시 지우고 작업 멈추기](clear-stop.md): 화면에 남은 표시는 지우고, 진행 중인 작업은 멈추거나 응답만 닫아요.
- [Hub 둘러보기](hub-tour.md): 메뉴 막대에서 Hub를 열고 대화와 대시보드를 살펴봐요.

## 초급

- [후속 요청과 끼어들기](follow-up-steer.md): 맡긴 일이 진행 중이어도 추가 지시를 보낼 수 있어요. Return은 실행 중 지시를, Option + Return은 응답 뒤에 처리할 후속 요청을 보내요.
- [Pickle 질문에 답하기](answer-question.md): 답변이 필요한 Pickle을 도크에서 확인하고, 같은 대화에서 바로 답해요.
- [Dock 정리하기](dock-organize.md): Pickle을 그룹으로 묶고, 필요 없는 Pickle은 꾹 눌러 보관해요. 실수하면 바로 되돌릴 수 있어요.
- [단축키로 빠르게 이동](shortcuts.md): Command를 길게 누르면 Dock에 번호가 떠요. 번호로 Pickle을 열고, 안 읽은 Pickle은 단축키 하나로 열어요.
- [끝나면 알림 받기](notify-done.md): 다른 일을 하다가도 끝난 때를 알 수 있어요. Pickle마다 완료 알림을 켜 두면 macOS 알림으로 알려줘요.
- [정한 시간에 알람 받기](alarm.md): 정한 시간에 들어야 할 말을 Picky에게 맡겨요. 알람은 확인할 때까지 Dock에 남아 있어요.

## 중급

- [다음 입력을 특정 Pickle로 보내기](arm-pickle.md): 음성이나 빠른 입력을 메인 에이전트 대신 내가 고른 Pickle에게 바로 보내요.
- [파일 첨부와 @·/ 자동완성](attach-mention.md): 파일을 끌어다 놓고, @로 파일을, /로 명령을 빠르게 넣어요.
- [결과물 확인하기](results.md): 견적 비교의 마지막 답변을 큰 창에서 읽고, 합계와 원문 조건을 확인해요.
- [빠른 시작으로 첫 작업](quick-start.md): Hub의 빠른 시작에서 작업을 고르면 Picky가 필요한 내용을 하나씩 물어봐요.
- [플러그인 설치](plugins.md): Hub에서 필요한 기능을 찾아 설치하면 실행 중인 세션에도 바로 적용돼요.
- [다른 앱 조작 맡기기](app-control.md): 다른 앱에서 할 일을 부탁하면 Picky가 그 앱을 직접 클릭하고 입력해요. 그동안 나는 하던 일을 이어가요.

## 고급

- [Picky에게 규칙 가르치기](teach-rules.md): 계속 지켜 줬으면 하는 규칙을 말하면 Picky가 AGENTS.md에 적어 둬요.
- [터미널로 이어가기](terminal-resume.md): Pickle의 Pi 세션을 내 터미널에서 이어 쓰고, 한 일을 카드로 가져와요.
- [예약 작업](scheduled-jobs.md): 반복 일정을 말로 만들고, Hub 캘린더에서 실행 기록과 예정을 확인해요.
- [MCP 서버 연결](mcp-servers.md): MCP 서버를 추가하고, 메인 에이전트만 쓰게 할지 정해요.
- [GitHub PR 따라가기](github-pr.md): Pickle이 올린 PR의 리뷰·CI를 HUD에서 보고, 새 리뷰나 CI 실패를 Pickle에게 맡겨요.
- [폰에서 이어가기](phone-access.md): 웹 접속을 켜고 폰을 미리 연결해 두면 자리를 비운 사이에도 Pickle을 확인하고 답할 수 있어요. Mac이 잠자기 상태가 아니고 Picky가 실행 중이어야 하며, 직접 마련한 Tailscale Serve나 Cloudflare Tunnel 경로가 필요해요.
- [Pi에서 Picky로 넘기기](pi-handoff.md): Pi 터미널에서 하던 일을 새 Pickle로 넘겨 이어가요.
