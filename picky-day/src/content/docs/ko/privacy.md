---
title: 개인정보 처리 안내
description: Picky 앱, 선택형 Picky 계정, Picky 웹사이트가 수집하는 정보를 안내해요.
lastUpdated: 2026-11-03
---

Picky는 로컬 우선 앱이에요. 앱, 선택형 계정, 웹사이트는 동작이 달라서 이 안내도 나눠서 설명해요.

## Picky 앱

Picky 앱은 텔레메트리나 사용 분석 데이터를 보내지 않아요. 요청, 화면 맥락, 대화는 Mac에 남아요. 다만 직접 고른 AI 모델, 도구, 플러그인에 보내는 내용은 각 서비스가 자기 약관에 따라 처리해요.

앱이 Picky가 운영하는 주소에 연결하는 경우는 아래뿐이에요.

- **업데이트 확인**: 4시간마다, 또는 **지금 확인**을 누를 때 `https://dl.picky.day/appcast.xml`을 읽어요. **업데이트**를 누르면 새 버전을 내려받아요. 일반 웹 요청과 마찬가지로 IP 주소와 앱 버전이 `dl.picky.day`를 제공하는 Cloudflare에 전달돼요.
- **피드백**: Picky Hub에서 **피드백 보내기**를 쓰면 메시지, 첨부한 파일, 그리고 켜 둔 경우 마스킹된 진단 정보가 메인테이너의 Slack 워크스페이스로 가요. **보내기**를 누르기 전에는 아무것도 보내지 않아요.
- **휴대폰 접속**: 기본값은 꺼짐이에요. 켜면 직접 설정한 네트워크 경로(내 Tailscale tailnet 또는 Cloudflare Tunnel)로 내 기기끼리만 통신해요. 알림을 켜면 브라우저의 푸시 서비스를 거쳐요.

## Picky 계정(선택)

Picky 계정은 선택이에요. 계정이 없어도 Picky 앱을 그대로 쓸 수 있어요. Google로 로그인하면 `api.picky.day`가 로그인한 사람이 누구인지 확인해요.

- **Google에서 받는 정보**: Google 계정 식별자, 이메일 주소, 이름, 프로필 사진 주소예요. 요청하는 권한은 `openid`, `email`, `profile`뿐이에요.
- **함께 기록하는 정보**: 로그인 세션마다 IP 주소, 브라우저 정보(user-agent), 만든 시각, 만료 시각을 기록해요. 로그인한 기기 목록을 보여 주고 로그인을 보호하는 데 써요. 로그인 요청이 몰리지 않게 IP 주소별 요청 수도 잠시 기록해요.
- **저장하지 않는 정보**: Picky 서버는 Google 액세스 토큰, 리프레시 토큰, ID 토큰을 저장하지 않아요. Picky 계정으로 로그인해도 Picky가 Google 계정의 메일, 파일, 일정 같은 데이터에 접근하지는 않아요. 아래의 선택형 서비스 연결은 따로 동작하며 내 Mac에서만 실행돼요.
- **사용과 공유**: 받은 정보는 로그인과 계정 관리에만 써요. 광고, 판매, 분석, AI 모델 학습에 쓰지 않고 다른 곳에 넘기지 않아요. Google API에서 받은 정보를 쓰고 옮기는 방식은 제한적 사용(Limited Use) 요건을 포함한 [Google API 서비스 사용자 데이터 정책](https://developers.google.com/terms/api-services-user-data-policy)을 따라요.
- **저장 위치**: Cloudflare D1 데이터베이스에 저장해요.
- **보관 기간**: 계정 정보는 계정을 삭제할 때까지 보관해요. 로그인 세션은 7일 뒤 만료되고, 만료된 세션은 하루 한 번 도는 정리 작업이 지워요. 끝내지 않은 로그인 기록은 만료되면, IP 주소별 요청 수는 하루가 지나면 같은 작업이 지워요.
- **로그아웃과 삭제**: 로그아웃하면 그 세션은 서버에서 바로 지워져요. 계정 삭제를 원하면 Picky Hub의 **피드백 보내기**로 요청해 주세요. 계정, Google 연결, 모든 세션을 지워요. Picky 서버는 Google 토큰을 갖고 있지 않아서 Google 쪽 연결은 직접 해제해야 해요. Google 계정의 [서드 파티 앱 및 서비스](https://myaccount.google.com/connections)에서 Picky를 지우면 돼요.

## 서비스 연결(선택)

Picky Hub의 **통합**에서 Notion, Google Workspace, Gmail을 내 계정으로 연결할 수 있어요. 연결은 선택이고, 연결하지 않아도 Picky를 그대로 쓸 수 있어요. 연결은 내 Mac에서 실행되며 Picky 서버를 거치지 않아요.

- **Picky가 읽는 데이터**: 연결할 때 고른 항목뿐이에요. Google Workspace는 캘린더, 문서와 시트, Drive(Picky에서 고르거나 만든 파일만)예요. Gmail은 별도 카드예요. 내 Google Cloud 프로젝트에 만든 OAuth 클라이언트로 설정해야만 연결되고, Picky의 Google 클라이언트는 Gmail 권한을 요청하지 않아요. Picky는 메일을 읽고 초안을 만들 수 있지만 메일을 보내지는 않아요. Gmail을 쓰기 전에 매번 확인받고 싶으면 Hub의 Gmail 카드에서 "Gmail 실행 전 확인"을 켜세요. 기본값은 꺼짐이에요. 이 데이터는 내가 요청한 작업에 필요할 때만 읽어요.
- **로그인 정보 저장 위치**: Google 로그인 정보는 내 Mac의 키체인에 저장되고 Picky 서버로 보내지 않아요. Notion 로그인 정보는 Picky에 내장된 Pi 런타임이 내 Mac에 저장해요.
- **데이터가 가는 곳**: Google 데이터는 내 Mac과 Google 사이로, Notion 데이터는 내 Mac과 Notion 서비스 사이로 오가요. 작업에 쓰려고 읽은 내용은 대화의 일부가 되어서, 답을 만들려고 내가 설정한 AI 모델 제공자에게 보내질 수 있어요. 그 제공자는 자기 약관에 따라 처리해요.
- **내 Mac에 남는 내용**: 읽은 내용은 그 대화 기록으로도 내 Mac에 남아요. Picky의 대화 파일과 Pi의 세션 파일(`~/.pi/agent/sessions` 아래)에 들어가요. Picky에서 피클을 지우면 Picky의 파일은 지워지지만 Pi의 세션 파일은 남을 수 있어요. 그 파일은 직접 지울 수 있어요. Picky가 작업(Task)이나 회의 자료를 위해 문서를 읽으면 그 작업의 기록이 내 Mac의 Picky 폴더에 남고, 회의 자료는 간추린 내용이 그 회의에 남아요. 자료를 빼거나 회의를 지우면 함께 지워져요.
- **사용 방식**: 내가 요청한 작업을 하는 데만 써요. 이 데이터를 광고에 쓰거나 판매하거나 AI 모델 학습에 쓰지 않아요. Google API에서 받은 정보를 Picky가 쓰고 옮기는 방식은 제한적 사용(Limited Use) 요건을 포함한 [Google API 서비스 사용자 데이터 정책](https://developers.google.com/terms/api-services-user-data-policy)을 따라요. 원문은 다음과 같아요. "Picky's use and transfer of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements."
- **AI 모델**: Picky는 Google 사용자 데이터를 AI·머신러닝 모델을 개발하거나 개선하거나 학습하는 데 쓰지 않고, 그런 목적으로 다른 AI 서비스에 보내지도 않아요. Google 데이터는 내가 요청한 작업에 필요할 때만 AI 모델에 전달되고, 받는 곳은 내가 Picky에 설정한 제공자뿐이에요. Picky는 그 제공자를 운영하지 않고, 제공자에게서 이 데이터를 돌려받지도 않아요. Google Workspace API에서 받은 원본 데이터나 가공 데이터는 제한적 사용(Limited Use) 요건을 포함한 Google 사용자 데이터 정책에 따라 써요.
- **보호 방식**: 데이터는 내 Mac과 Google 사이에서 암호화된 HTTPS 연결로 오가요. 로그인 정보는 내 Mac의 키체인에 있고, Picky 서버는 Google 데이터나 토큰을 받지 않아요.
- **연결 해제와 삭제**: Picky Hub의 서비스 카드에서 **연결 해제**를 누르세요. Google은 키체인에서 로그인 정보를 지우고 Google에 권한 철회를 요청해요. Mac이 오프라인이면 이 Mac의 로그인 정보는 지워지지만 Google 쪽 권한은 남아 있어요. 이때는 Google 계정의 [서드 파티 앱 및 서비스](https://myaccount.google.com/connections)에서 Picky를 지워 주세요. 오프라인이 아니어도 언제든 그곳에서 지울 수 있어요. Notion은 **연결 해제**가 이 Mac에서 로그아웃해요.

## 이 웹사이트

`picky.day`는 방문과 다운로드 수를 세려고 Google Tag Manager로 Google Analytics 4를 불러와요. 기록하는 정보는 아래와 같아요.

- 본 페이지, 이전 페이지, 머문 시간
- 대략적인 위치(IP 주소로 추정한 국가와 도시. Google Analytics 4는 IP 주소 자체를 저장하지 않아요)
- 브라우저, 운영체제, 기기 종류, 화면 크기
- 다운로드 버튼 클릭과 어느 버튼을 눌렀는지

Google Analytics는 재방문을 구분하려고 `_ga`, `_ga_<ID>`라는 퍼스트파티 쿠키를 저장해요. 최대 2년 동안 유지돼요. 광고 기능, Google 신호, 교차 사이트 추적은 쓰지 않고, 분석 데이터를 다른 데이터와 결합하지 않아요. Google Analytics는 이벤트 데이터를 14개월 동안, 방문자 식별자에 연결된 데이터를 마지막 방문 후 14개월 동안 보관해요.

Google의 처리 방식은 [Google 서비스를 사용하는 사이트 또는 앱의 정보를 Google이 사용하는 방법](https://policies.google.com/technologies/partner-sites?hl=ko)에 있어요. 수집을 원하지 않으면 `picky.day` 쿠키를 차단하거나, 콘텐츠 차단기를 쓰거나, [Google 애널리틱스 차단 브라우저 부가기능](https://tools.google.com/dlpage/gaoptout?hl=ko)을 설치해요.

## 호스팅

웹사이트와 다운로드 파일은 Cloudflare가 제공해요. Cloudflare는 사이트를 전달하고 보호하려고 IP 주소 같은 요청 정보를 처리해요. 자세한 내용은 [Cloudflare 개인정보 처리방침](https://www.cloudflare.com/ko-kr/privacypolicy/)에 있어요.

## 문의

이 안내에 대한 문의는 Picky Hub의 **피드백 보내기**로 보내 주세요. 안내가 바뀌면 페이지 아래의 날짜도 함께 바뀌어요.
