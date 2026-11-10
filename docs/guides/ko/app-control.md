---
id: app-control
kind: guide
level: intermediate
publishedOn: 2026-10-31
order: 26
---

# 다른 앱 조작 맡기기

다른 앱에서 할 일을 부탁하면 Picky가 그 앱을 직접 클릭하고 입력해요. 그동안 나는 하던 일을 이어가요.

## 1

다른 앱에서 할 일을 말이나 글로 부탁하세요. 신청서 채우기처럼 여러 단계가 필요한 일도 Picky가 그 앱에서 직접 클릭하고 입력해요. 앱을 앞으로 가져오거나 내 포인터를 움직이지 않으니, 그동안 다른 앱에서 하던 일을 이어가도 돼요.

![다른 앱 조작 맡기기 (1)](../../../Picky/Resources/HubGuides/guide-app-control-1-ko.gif)

## 2

조작하는 동안 커서 옆 칩에 조작 중인 앱 이름이 떠요(예: ‘Safari 조작 중’). 클릭하거나 입력하기 전마다 누를 곳에 파란 링이 생기고, Picky 커서가 날아가 눌러요. 잘되면 물결이 퍼지고, 안 되면 커서가 고개를 저어요.

![다른 앱 조작 맡기기 (2)](../../../Picky/Resources/HubGuides/guide-app-control-2-ko.gif)

## 3

Picky가 조작하는 창에는 파란 테두리가 둘리고, 윗변 이름표에 누가 조작하는지 나와요. 메인 에이전트면 저장한 이름(기본값 Picky)이, 피클이면 그 피클의 제목이 떠요.

![다른 앱 조작 맡기기 (3)](../../../Picky/Resources/HubGuides/guide-app-control-3-ko.png)

## 4

Picky는 단계마다 묻지 않아요. 신청서 제출처럼 확인이 필요하다고 본 단계에서만 ‘이 단계를 진행할까요?’라고 물어요. ‘진행’을 고르고 ‘제출’을 눌러야 실행해요. ‘취소’를 고르거나, ‘건너뛰기’로 질문을 닫거나, 2분쯤 답하지 않으면 실행하지 않아요. 작업이 끝나면 테두리와 칩이 사라져요.

![다른 앱 조작 맡기기 (4)](../../../Picky/Resources/HubGuides/guide-app-control-4-ko.gif)

## 5

조작 중인 창을 직접 클릭하거나, 그 앱이 앞에 있을 때 키보드로 입력하면 Picky가 다음 단계 전에 멈춰요. 다른 앱에서 클릭하고 입력하는 건 괜찮아요. 직접 멈추려면 화면 위쪽의 ‘작업 중지’를 누르거나 Esc를 빠르게 두 번 누르세요. 피클이 조작 중이면 그 피클을 중지하세요.

![다른 앱 조작 맡기기 (5)](../../../Picky/Resources/HubGuides/guide-app-control-5-ko.gif)

## 6

Chrome 페이지는 내가 로그인해 둔 Chrome에서 그대로 조작해요. chrome://inspect/#remote-debugging 에서 원격 디버깅을 켜 두세요. 꺼져 있으면 Picky가 그 페이지를 열어 줘요. Chrome이 연결을 허용할지 물으면 Picky가 5초 뒤 대신 허용하고, 그 전에 멈출 수 있어요. 조작한 탭이 보이는 창에는 몇 초 동안 같은 테두리가 붙어요. 보고 있지 않은 탭이면 테두리 없이 칩에 ‘Google Chrome 다른 탭에서 조작 중’이 떠요.

![다른 앱 조작 맡기기 (6)](../../../Picky/Resources/HubGuides/guide-app-control-6-ko.gif)

## 7

앱 조작에는 손쉬운 사용 권한이 필요해요. 누를 곳을 찾으려고 Picky는 앱 창이나 페이지의 버튼 이름, 입력칸 내용 같은 글을 읽어 AI 서비스에 보내요. 조작하면 안 되는 앱은 Hub → 설정 → 고급 및 진단 → 앱 조작의 ‘조작하지 않을 앱’에 추가하세요. 그 앱은 보기만 하는 요청도 거절해요. 앱 조작을 아예 끄려면 같은 고급 및 진단의 Pi 실행 환경 → 내장 도구에서 ‘앱 조작’을 끄세요. 피클도 조작하게 하려면 Hub → 플러그인 → 스킬에서 ‘Picky 앱 조작 스킬’과 ‘Picky Chrome 스킬’을 설치하세요.

![다른 앱 조작 맡기기 (7)](../../../Picky/Resources/HubGuides/guide-app-control-7-ko.png)
