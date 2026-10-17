---
title: 개인정보 처리 안내
description: Picky 웹사이트와 Picky 앱이 수집하는 정보를 안내해요.
lastUpdated: 2026-10-17
---

Picky는 로컬 우선 앱이에요. 앱과 웹사이트는 동작이 달라서 이 안내도 둘을 나눠서 설명해요.

## Picky 앱

Picky 앱은 텔레메트리나 사용 분석 데이터를 보내지 않아요. 요청, 화면 맥락, 대화는 Mac에 남아요. 다만 직접 고른 AI 모델, 도구, 플러그인에 보내는 내용은 각 서비스가 자기 약관에 따라 처리해요.

앱이 Picky가 운영하는 주소에 연결하는 경우는 아래뿐이에요.

- **업데이트 확인**: 4시간마다, 또는 **지금 확인**을 누를 때 `https://dl.picky.day/appcast.xml`을 읽어요. **업데이트**를 누르면 새 버전을 내려받아요. 일반 웹 요청과 마찬가지로 IP 주소와 앱 버전이 `dl.picky.day`를 제공하는 Cloudflare에 전달돼요.
- **피드백**: Picky Hub에서 **피드백 보내기**를 쓰면 메시지, 첨부한 파일, 그리고 켜 둔 경우 마스킹된 진단 정보가 메인테이너의 Slack 워크스페이스로 가요. **보내기**를 누르기 전에는 아무것도 보내지 않아요.
- **휴대폰 접속**: 기본값은 꺼짐이에요. 켜면 직접 설정한 네트워크 경로(내 Tailscale tailnet 또는 Cloudflare Tunnel)로 내 기기끼리만 통신해요. 알림을 켜면 브라우저의 푸시 서비스를 거쳐요.

## 이 웹사이트

`picky.day`는 방문과 다운로드 수를 세려고 Google Tag Manager로 Google Analytics 4를 불러와요. 기록하는 정보는 아래와 같아요.

- 본 페이지, 이전 페이지, 머문 시간
- 대략적인 위치(IP 주소로 추정한 국가와 도시. Google Analytics 4는 IP 주소 자체를 저장하지 않아요)
- 브라우저, 운영체제, 기기 종류, 화면 크기
- 다운로드 버튼 클릭과 어느 버튼을 눌렀는지

Google Analytics는 재방문을 구분하려고 `_ga`, `_ga_<ID>`라는 퍼스트파티 쿠키를 저장해요. 최대 2년 동안 유지돼요. 광고 기능, Google 신호, 교차 사이트 추적은 쓰지 않고, 분석 데이터를 다른 데이터와 결합하지 않아요. 이벤트 데이터는 Google Analytics 기본 보관 기간인 2개월 동안 보관돼요.

Google의 처리 방식은 [Google 서비스를 사용하는 사이트 또는 앱의 정보를 Google이 사용하는 방법](https://policies.google.com/technologies/partner-sites?hl=ko)에 있어요. 수집을 원하지 않으면 `picky.day` 쿠키를 차단하거나, 콘텐츠 차단기를 쓰거나, [Google 애널리틱스 차단 브라우저 부가기능](https://tools.google.com/dlpage/gaoptout?hl=ko)을 설치해요.

이 사이트의 미리보기 사본(`picky.day`의 하위 도메인)은 분석 스크립트를 불러오지 않아요.

## 호스팅

웹사이트와 다운로드 파일은 Cloudflare가 제공해요. Cloudflare는 사이트를 전달하고 보호하려고 IP 주소 같은 요청 정보를 처리해요. 자세한 내용은 [Cloudflare 개인정보 처리방침](https://www.cloudflare.com/ko-kr/privacypolicy/)에 있어요.

## 문의

이 안내에 대한 문의는 Picky Hub의 **피드백 보내기**로 보내 주세요. 안내가 바뀌면 페이지 아래의 날짜도 함께 바뀌어요.
