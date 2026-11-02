---
id: pi-handoff
kind: guide
level: advanced
publishedOn: 2026-10-12
order: 24
---

# Pi에서 Picky로 넘기기

Pi 터미널에서 하던 일을 새 Pickle로 넘겨 이어가요.

## 1

Picky를 실행하고 Hub의 플러그인에서 ‘Pi 대화 가져오기 명령’을 설치한 뒤, Pi에서 `/reload`를 실행해요. 그다음 Pi 터미널에서 `/handoff-to-picky 이어서 할 지시`를 입력해요. Pi가 작업 중일 때 지시를 생략하면 `continue`가 전달돼요.

![Pi에서 Picky로 넘기기 (1)](../../../Picky/Resources/HubGuides/guide-pi-handoff-1-ko.gif)

## 2

Pi가 작업 중이면 진행 중인 응답을 멈추고, Picky가 새 Pickle을 만들어 도크에 추가해요. Pi에는 새 Pickle의 제목이 알림으로 나와요. Pi가 쉬는 중이면 지시를 적었더라도 새 작업을 시작하지 않고 완료된 Pickle 카드로 도크에 고정해요.

![Pi에서 Picky로 넘기기 (2)](../../../Picky/Resources/HubGuides/guide-pi-handoff-2-ko.gif)

## 3

작업 중에 넘겼다면 입력한 지시가 새 Pickle의 첫 요청으로 전달되어 자동으로 실행돼요. 도크에서 카드를 열어 진행 상황을 확인해요. Pi의 작업 폴더와 대화 내용도 함께 이어받아요.

![Pi에서 Picky로 넘기기 (3)](../../../Picky/Resources/HubGuides/guide-pi-handoff-3-ko.png)
