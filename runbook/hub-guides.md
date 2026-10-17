# Runbook: Hub 가이드 만들고 검수받기

Hub → **가이드 및 업데이트**에 들어가는 GIF·스크린샷 가이드를 제안하고, 만들고, 사용자 검수를 받아 커밋하는 절차다. 렌더 도구의 구조와 명령은 [tools/hub-guides/README.md](../tools/hub-guides/README.md)가 정본이고, 이 런북은 작업 순서와 검수 기준만 다룬다.

`voice`, `quick-input`, `ink-mark`, `pickle`, `results`와 `phone-access` 3단계의 정적 장면은 [제품 콘텐츠 렌더러](../tools/product-content/README.md)가 만든다. 이 장면은 `tools/product-content/render.sh`로 렌더하고 검수 후 `export.py --apply`로 반영한다. 기존 `render-hub-guides.sh`는 `.native` 단계를 검증·보존하며, 나머지 GIF와 PNG만 다시 만든다.

## 1. 제안

1. [사용자 매뉴얼](../docs/user-manual.md)과 현재 코드에서 실제로 있는 기능만 고른다. 계획 문서나 미완성 기능은 넣지 않는다.
2. 난이도 네 단계로 나눈다: 입문(`starter`), 초급(`beginner`), 중급(`intermediate`), 고급(`advanced`). 한 레벨 안의 순서가 곧 읽는 순서다.
3. 가이드마다 `제목 / 보여줄 장면 / 렌더 가능 여부`를 표로 제안한다. 렌더 가능 여부에는 지금 스테이지로 되는지, 새 레이어·픽스처가 필요한지, 연출(가짜 화면)이 필요한지를 적는다.
4. 사용자가 고른 목록과 빼거나 바꾼 항목을 기록한 뒤 만든다. 사용자가 바꾼 범위는 임의로 넓히거나 줄이지 않는다.

## 2. 동작 확인

캡션과 장면은 지금 앱이 실제로 하는 일을 보여야 한다. 만들기 전에 가이드마다 다음을 확인한다.

- 매뉴얼의 해당 절과 View·store 코드를 함께 읽는다. 둘이 다르면 코드가 맞고, 매뉴얼 불일치는 따로 보고한다.
- 단축키는 사용자가 바꿀 수 있으므로 `설정 이름(기본값 …)` 형태로 쓴다. 예: `눌러서 말하기 단축키(기본값 Control + Option)`.
- 조건이 있는 동작(설정 토글, 권한, 특정 상태에서만 보이는 버튼)은 조건을 캡션에 적거나 그 조건이 성립하는 장면만 보여준다.
- 문구는 [UX Writing Guide](../design/UX_WRITING.md)를 따른다. 화면에 보이는 라벨은 앱의 실제 번역 문자열과 같은 말로 부른다.

## 3. 제작

1. 제목·요약·단계별 캡션과 미디어 링크는 `docs/guides/ko/<id>.md`, `docs/guides/en/<id>.md`에 작성하고 언어별 `README.md` 목차에 연결한다. 레벨 Swift 파일(`tools/hub-guides/Sources/Guides/Levels/<Level>.swift`)에는 가이드 ID·클립·전용 레이어만 둔다. 여러 사람이 동시에 만들면 가이드 또는 레벨 단위로 나눠 맡고, 공용 스테이지(`Sources/Stage/`) 수정은 한 사람이 모아서 한다.
2. Picky 화면은 production 컴포넌트를 목 데이터로 렌더한 레이어만 쓴다. 비슷하게 다시 그린 UI는 쓰지 않는다. 배경화면·브라우저·터미널·폰 베젤·키캡처럼 Picky 밖의 것만 연출한다.
3. `GUIDE_ONLY=<id>`로 그 가이드만 렌더하고, `build/hub-guides/<lang>/frames/`에서 핵심 프레임을 직접 열어 본다. GIF는 8초 안팎, 장면 하나에 동작 하나만 담는다.
4. 한국어와 영어를 모두 렌더한다. 한 화면에 두 언어가 섞이면 안 된다(연출상 원문 페이지는 예외). 이미지 밖의 문구만 바꾸면 `python3 tools/hub-guides/catalog.py`로 앱 카탈로그만 갱신하며, GIF를 다시 만들 필요는 없다.

## 4. 자체 검수

사용자에게 넘기기 전에 다음을 모두 통과해야 한다.

| 항목 | 기준 |
|---|---|
| 사실 | 캡션의 모든 문장이 매뉴얼·코드 근거를 가진다. 근거를 찾지 못한 문장은 지운다. |
| 화면 | 잘림, 겹침, 빈 레이어, 다른 언어 섞임, 커서가 엉뚱한 곳을 누르는 장면이 없다. |
| 흐름 | 단계 순서대로 보면 사용자가 그대로 따라 할 수 있다. 캡션이 장면보다 앞서가지 않는다. |
| 용량 | 렌더 로그의 파일 크기를 확인한다. GIF 하나가 1.5MB를 넘으면 길이·카메라·프레임 수를 줄인다. |
| 계약 | `python3 tools/hub-guides/catalog.py --check`로 Markdown·JSON·미디어 연결을 확인하고 `PickyHubGuideCatalogTests`가 통과한다(JSON 전체 디코딩, 모든 미디어 번들 포함). |

## 5. 사용자 검수

1. `python3 tools/hub-guides/preview.py`로 `build/hub-guides/preview.html`을 만들고 `open`으로 연다. 렌더 스크립트는 끝에서 이 파일을 자동으로 다시 만든다. 일부만 보여주려면 `preview.py <id>,<id>`.
2. 검수 요청에는 다음만 짧게 적는다.
   - 새로 만들거나 바뀐 가이드 id와 레벨
   - 연출한 부분(가짜 화면, 손으로 다시 그린 요소)과 실제 앱과 다를 수 있는 점
   - 사실 확인이 애매해 사용자 판단이 필요한 문장
3. 피드백은 가이드 id·단계 번호 단위로 받는다. 고친 가이드만 `GUIDE_ONLY`로 다시 렌더하고 미리보기를 다시 연다. 같은 피드백이 두 번 나오면 원인(동작 오해, 장면 설계)을 먼저 짚고 고친다.
4. 사용자가 승인하기 전에는 커밋하지 않는다. 미디어와 JSON이 앱 번들에 그대로 들어가기 때문이다.

## 6. 승인 후

1. Debug 빌드 후 `PickyHubGuideCatalogTests`를 돌린다. 앱 화면 변경이 있으면 `./scripts/render-ui-gallery.sh hub`로 가이드 페이지와 뷰어를 확인한다.
2. [picky-commit 스킬](../.agents/skills/picky-commit/SKILL.md)대로 커밋한다. 다른 세션이 같은 저장소에서 동시에 커밋할 수 있으니 stage 직후 `git diff --cached --stat`로 범위를 다시 확인한다.
3. 실행 중인 Picky 앱은 다시 띄우지 않는다. 실제 앱에서의 GIF 재생·단계 이동 확인은 사용자가 다음 빌드에서 한다.
