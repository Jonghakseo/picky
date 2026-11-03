---
id: github-pr
kind: guide
level: advanced
publishedOn: 2026-11-03
order: 22
---

# GitHub PR 따라가기

Pickle이 올린 PR의 리뷰·CI를 HUD에서 보고, 새 리뷰나 CI 실패를 Pickle에게 맡겨요.

## 1

Hub의 통합에서 GitHub 카드를 열어요. 이 Mac에 GitHub 도구(gh)가 없으면 ‘GitHub 준비하기’를 누르고, 이어서 ‘GitHub 로그인’을 눌러요. ‘코드 복사하고 GitHub 열기’로 카드에 뜬 일회용 코드를 브라우저에 입력하고 승인하면 연결돼요. ‘PR 따라가기’를 켜 두면 Pickle 작업 폴더의 브랜치로 열린 PR을 따라가고, 목록의 행을 누르면 그 Pickle이 열려요. 스위치를 끄면 새 활동 알림과 자동관리가 멈춰요.

![GitHub PR 따라가기 (1)](../../../Picky/Resources/HubGuides/guide-github-pr-1-ko.png)

## 2

Pickle 카드의 맥락 줄에 PR 배지가 보여요. 배지를 누르면 리뷰, 해결 안 된 대화, CI 상태를 볼 수 있어요. 상황에 따라 병합, ‘자동 병합 켜기’, ‘브랜치 최신화’도 배지를 눌러 연 창에서 해요. 병합은 방식과 커밋을 확인하는 질문에 답한 뒤에만 GitHub로 보내요.

![GitHub PR 따라가기 (2)](../../../Picky/Resources/HubGuides/guide-github-pr-2-ko.png)

## 3

새 리뷰나 CI 실패는 배지를 누르면 창 맨 위 상자에 떠요. ‘Pickle에게 맡기기’를 누르면 그 Pickle이 새 활동을 읽고 대응해요. 어떻게 대응할지는 ‘대응 방식’이 정해요. 상자 아래 줄이 쓰일 방식을 알려 주고, 화살표를 누르면 다른 방식을 고르거나 ‘직접 써서 맡기기…’로 이번에만 쓸 지시를 적을 수 있어요. 매번 누르지 않으려면 ‘이 PR 자동관리’를 켜고 방식을 골라요. ‘이 PR에만 덧붙일 말’은 자동관리가 꺼져 있어도 적을 수 있고, 적으면 이 PR을 맡길 때마다 함께 가요. 방식은 Hub 통합의 GitHub 카드에서 고치거나 새로 만들 수 있어요. ‘나중에’를 누르면 상자가 한 줄로 접혀요.

![GitHub PR 따라가기 (3)](../../../Picky/Resources/HubGuides/guide-github-pr-3-ko.png)
