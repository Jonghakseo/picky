---
id: phone-access
kind: guide
level: advanced
publishedOn: 2026-10-12
order: 23
---

# 폰에서 이어가기

원격 접속에서 웹 앱을 켜고 폰을 연결해 두면 Mac과 같은 대화를 이어갈 수 있어요. Mac이 깨어 있고 Picky가 실행 중이어야 해요.

## 1

Hub의 원격 접속에서 ‘웹 앱 사용’을 켜고, ‘다른 기기에서’의 ‘접속 방법’을 골라요. Tailscale Serve를 쓰려면 Mac과 폰을 같은 테일넷에 연결하고 Mac에서 ‘Serve 켜기’를 눌러요. Cloudflare Tunnel은 ‘내 도메인’을 골라 직접 운영하는 주소를 넣거나, cloudflared를 설치하고 ‘임시 주소’를 골라요. 임시 주소는 Cloudflare 계정 없이 쓸 수 있어요. ‘잠자기 방지’를 켜면 Mac의 자동 잠자기를 막지만, 덮개를 닫으면 여전히 잠자기에 들어가요.

![Hub의 원격 접속 설정 화면](../../../Picky/Resources/HubGuides/guide-phone-access-1-ko.png)

## 2

연결한 기기는 이 Mac의 피클과 메인 대화를 열고 지시를 보내며, 셸 명령이 포함된 작업도 실행할 수 있어요. 신뢰하는 기기만 연결해요. ‘기기 연결’을 누른 뒤 폰 브라우저에서 표시된 주소를 열어 홈 화면에 추가해요. 그 앱에서 QR 코드를 스캔하거나 연결 코드를 입력해요. 코드 하나로 기기 하나를 연결하며, 만료되면 새 코드를 만들어요.

![기기 연결 버튼과 연결된 기기 목록이 보이는 Hub 화면](../../../Picky/Resources/HubGuides/guide-phone-access-2-ko.png)

## 3

연결한 폰에서 목록의 피클을 열면 Mac과 같은 대화를 이어갈 수 있어요. ‘출장비도 포함해서 비교할까요?’ 같은 질문은 질문 안에서 선택지를 골라 답해요. 쓰지 않는 기기는 Mac의 ‘연결한 기기’ 목록에서 ‘연결 해제’를 눌러요. 임시 주소는 터널을 다시 열 때 바뀌므로, 새 주소에서 홈 화면 추가와 기기 연결을 다시 해요.

![폰 화면의 피클 목록과 견적 비교 피클이 '출장비도 포함해서 비교할까요?'라고 묻는 질문, 포함과 제외 선택지](../../../Picky/Resources/HubGuides/native-guide-phone-access-3-ko.png)
