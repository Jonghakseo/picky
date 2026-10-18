<p align="center">
  <img src="./assets/picky-header-logo.svg" alt="Picky" width="240" />
</p>

<p align="center">
  <a href="https://picky.day">
    <img src="https://img.shields.io/badge/Download-macOS-000?style=for-the-badge&logo=apple&logoColor=white" alt="macOS용 다운로드" />
  </a>
</p>

# Picky

<p align="center">
  <a href="./README.md">English</a>
</p>

**캡처해서 붙여넣지 마세요. 그냥 물어보세요.**

Picky는 보고 있는 화면에서 바로 묻는 Mac 앱이에요. 복잡한 화면에서 막히면 궁금한 곳을 표시하고 말이나 글로 물어보세요. 눌러야 할 곳 옆에서 답을 읽을 수 있어요.

<p align="center">
  <img src="./assets/screenshots/ko/01-hero.jpg" alt="“여기서 뭘 눌러야 해?” Picky가 스프레드시트의 피벗 테이블 메뉴에 번호 카드를 붙이고 커서 옆에서 답하는 화면" width="880" />
</p>

“거래처별 매출 합계를 보려면 어디 눌러?”처럼 실제로 막힌 것을 물어보세요.

자료 비교처럼 시간이 걸리는 일은 맡겨두고 내 일을 이어가세요. 따로 이어갈 일은 **Pickle**을 요청하면 도크에서 진행 상황을 확인하고, 같은 대화에서 추가로 지시하거나 작업을 멈출 수 있어요.

## 둘러보기

[GIF·스크린샷으로 보는 단계별 가이드](docs/guides/ko/README.md)에서 처음 사용부터 고급 기능까지 살펴보세요.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/ko/02-voice.jpg" alt="“복잡한 화면에서 바로 질문하세요” 매출표에서 거래처별 합계를 만드는 위치를 묻는 음성 질문이 표시된 화면" />
      <p><b>복잡한 화면에서 바로 질문하세요.</b> Control + Option을 누른 채 말하고, 손을 떼면 바로 보내요.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/ko/03-annotate.jpg" alt="“답은 화면 위에 바로” 삽입 메뉴의 피벗 테이블 항목 옆 번호 카드와 커서 옆 답변" />
      <p><b>답은 화면 위에 바로.</b> 눌러야 할 메뉴 항목 옆에 번호 카드가 붙고, 커서 옆 말풍선이 다음 단계를 알려줘요.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/ko/04-pickles.jpg" alt="“조사는 맡겨두고, 문서는 계속 쓰세요” 견적 비교가 도크에서 실행되는 동안 촬영 준비 메모가 열린 화면" />
      <p><b>조사는 맡겨두고, 문서는 계속 쓰세요.</b> 견적서의 추가 비용 비교를 Pickle에 맡겨보세요. 진행 상황은 도크에서 보고, 촬영 준비 메모는 계속 쓰세요.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/ko/05-conversation.jpg" alt="“이 조건도 추가해줘.” 견적 비교 대화에 수정 2회 기준으로 다시 계산해 달라는 요청을 보낸 화면" />
      <p><b>“이 조건도 추가해줘.”</b> 빠뜨린 조건이 있으면 같은 대화에서 “수정 2회 기준으로 비교해줘.”라고 덧붙여요.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/ko/06-quick-input.jpg" alt="“말하기 어려울 땐, 글로 물어보세요” 매출표 위 커서 옆 빠른 입력창에 거래처별 합계를 만드는 위치를 물은 화면" />
      <p><b>말하기 어려울 땐, 글로 물어보세요.</b> Control을 두 번 누르고 커서 옆에 질문을 적어요.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/ko/07-hub.jpg" alt="“설정과 AI 사용량” 현재 Hub의 통계 페이지와 설정 사이드바" />
      <p><b>설정과 AI 사용량.</b> 작업 이력과 AI 사용량을 확인하고, 플러그인·웹 접속·설정을 한 창에서 관리해요.</p>
    </td>
  </tr>
</table>

## 간단한 질문부터 실제 코드 작업까지

질문은 바로 답하고, 코드 작업은 프로젝트별 Pickle에 맡긴 뒤 diff로 검토하세요.

<p align="center">
  <img src="./assets/screenshots/ko/09-review.jpg" alt="파일 트리와 TypeScript diff, 재시도를 3번으로 줄여 달라는 줄 코멘트가 보이는 Picky 리뷰 창" width="880" />
</p>

<b>고친 코드는 diff로 검토.</b> Pickle 대화 위쪽의 변경 줄 수(+39 −3)를 누르면 열려요. 확인한 파일은 접어 두고, 줄 번호 옆을 눌러 남긴 코멘트는 ‘Pickle에 보내기’로 한 번에 전달해요.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/ko/10-projects.jpg" alt="쇼핑몰, 결제 API, 사내 문서 그룹이 있는 Picky 도크와 브랜치·변경 줄 수가 보이는 코딩 Pickle 대화" />
      <p><b>프로젝트마다, 동시에.</b> 도크의 <code>+</code>에서 ‘새 그룹’을 만들고 Pickle을 끌어다 넣으세요. “쇼핑몰 Pickle끼리 묶어줘”처럼 Picky에게 정리를 맡겨도 돼요.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./assets/screenshots/ko/11-terminal.jpg" alt="Pickle 대화 아래에 로컬 터미널이 열려 테스트 3개 통과가 보이는 화면" />
      <p><b>직접 확인은 바로 아래 터미널에서.</b> 입력란의 터미널 버튼이나 <kbd>⌘E</kbd>로 열고 닫아요. 터미널 위의 막대를 끌면 높이를 바꿀 수 있어요.</p>
    </td>
  </tr>
</table>

## 밖에서도, 기다리는 질문에 답하세요

<p align="center">
  <img src="./assets/screenshots/ko/08-phone.jpg" alt="“밖에서도, 기다리는 질문에 답하세요” 폰의 작업 목록과 출장비 포함 여부를 묻는 견적 비교 대화" width="880" />
</p>

휴대폰 웹 앱에서 Mac을 떠나서도 같은 Picky·Pickle 대화의 진행 상황을 확인하고, 질문에 답하고, 새 지시를 보낼 수 있어요. 작업은 계속 Mac에서 실행돼요.

Hub의 **웹 접속**을 켜고 사용자의 Tailscale 또는 Cloudflare 연결을 통해 폰을 페어링하세요. 웹 접속은 기본으로 꺼져 있으며, Picky가 실행 중이고 Mac이 깨어 있어야 해요. Picky가 운영하는 서버는 사용하지 않아요. 자세한 내용은 [폰 연결과 사용법](docs/user-manual.md#15-web-access-this-macs-browser-and-your-phone)을 참고하세요.

## 시작하기

[picky.day](https://picky.day)에서 Picky를 내려받으세요. macOS 14.2 이상을 쓰는 Apple Silicon Mac이 필요해요. Intel Mac은 지원하지 않아요.

처음 실행하면 설정 체크리스트에 따라 macOS 권한을 허용하고, 지원하는 AI 계정을 연결하거나 모델을 설정하세요. 준비되면 화면에서 궁금한 내용을 말이나 글로 물어보세요. 자세한 사용법은 [사용자 매뉴얼](docs/user-manual.md)을 참고하세요.

## 권한

Picky는 음성 입력에 마이크, 전역 단축키와 상호작용에 손쉬운 사용, 스크린샷과 화면 정보 수집에 화면 기록 및 화면 콘텐츠 권한을 사용해요. Apple Speech 전사를 사용할 때는 음성 인식 권한을 요청해요. 화면에 주석이 표시된 동안에는 화면 변화를 감지하기 위해 화면을 다시 캡처할 수 있어요.

## 실행 방식과 데이터

Picky에는 Pi 에이전트 런타임이 들어 있어 Pi를 따로 설치하지 않아도 돼요. 작업은 내 Mac에서 실행하고, 앱에서 대화·진행 상황·도구 기록·결과물을 확인할 수 있어요.

Picky 앱은 별도의 텔레메트리를 보내지 않아요. 로컬 실행이 모델의 오프라인 실행을 뜻하지는 않아요. 선택한 AI·음성 서비스와 도구는 데이터를 네트워크로 보내거나 로그인·요금을 요구할 수 있어요. 자세한 내용은 [개인정보 처리 안내](https://picky.day/ko/privacy/)를 참고하세요.

## 라이선스

Picky는 독점 소프트웨어예요. [LICENSE](LICENSE)를 참고하세요. 2026-10-17 이전에 공개된 버전은 Apache License 2.0으로 배포됐어요.

- [Clicky](https://github.com/farzaa/clicky)에서 영감을 받았습니다.
- [Pi](https://github.com/earendil-works/pi)에서 영감을 받았습니다.
