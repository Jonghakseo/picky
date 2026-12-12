# Picky UI 커스터마이징 기획서

- 버전: 1.4
- 작성일: 2026-11-15 (KST)
- 상태: 1단계(색 69개, 이미지 슬롯 12개) 구현, 독립 리뷰 반영(11절). 토큰 세분화는 B안으로 1~5단계를 구현했다(12.10절, 2026-11-16). 6단계(팝오버, 알림, 빠른 입력, 리뷰 창, 도구 기록, 회의 카드)는 필요할 때 한다. 2단계 이후는 사용자가 요청할 때 시작한다.
- 코드 조사 기준: Picky `71a73ba9c`
- 계기: "t3code처럼 Picky 구성요소 전체를 커스터마이징하게 하고, `picky-ui-customise` 스킬로 Picky가 스스로 UI를 바꿔 앱 재실행 없이 바로 반영하고 싶다. 이 계획을 검토하고, 사용자 개입 없이 동작 검증까지 할 수 있게 해 달라"는 요청(2026-11-15).

이 문서는 검토 결론, 1단계 구현, 사람이 보지 않아도 되는 검증 방법, 남은 단계를 기록한다. 앱 재실행, 배포, push는 범위가 아니다.

## 1. 검토 결론

계획은 성립한다. 다만 "t3code처럼"과 "전체"는 그대로 옮겨지지 않는다.

- **t3code가 실제로 여는 것은 색 역할과 CSS 한 덩어리다.** 컴포넌트를 갈아 끼우는 기능이 아니다(2절). 웹 앱이라 CSS를 실행 중에 끼워 넣으면 레이아웃까지 바뀐다.
- **Picky는 SwiftUI/AppKit 네이티브 앱이라 CSS에 해당하는 실행 중 스타일 언어가 없다.** 바꿀 수 있는 값은 Picky가 이름을 붙여 내놓은 것뿐이다. 그래서 "전체 커스터마이징"은 한 번에 되는 일이 아니고, 내놓는 값의 종류를 단계로 넓혀 가는 일이다(8절).
- **재실행 없는 반영은 된다.** 색 토큰을 `@Observable` 저장소에서 읽게 하면 SwiftUI가 그 값을 읽은 뷰만 다시 그린다. 뷰를 다시 만들지 않으므로 입력 중이던 글과 스크롤 위치가 남는다(3절, 실측).
- **임의 코드로 UI를 바꾸는 길은 닫는다.** 에이전트가 컴파일한 Swift를 실행 중인 앱에 넣으려면 library validation을 꺼야 하고, 그 앱은 Keychain과 화면 기록 권한을 쥐고 있다(7.3절).
- **사람 없이 검증할 수 있는 범위가 있고, 없는 범위가 있다.** 테마가 뷰에 닿는지는 오프스크린 픽셀로, 기본 모습이 그대로인지는 테마 도입 전 코드에서 기록한 팔레트로 판정한다(6절). 화면에 떠 있는 창이 실제로 다시 그려졌는지는 이 방법으로 증명되지 않는다(6.1절).

1단계는 색이며, 후속 요청으로 이미지 슬롯 12개를 추가했다. 색 참조 3,442곳 중 3,293곳(95.7%)이 이미 `DS.Colors`와 `PickyHubTheme.Colors` 토큰을 거치고 있어서, 토큰 69개를 열면 독, 대화, 리뷰 창, Hub의 색 대부분이 따라온다.

## 2. t3code가 실제로 하는 것

1차 자료는 t3code 저장소의 [`t3code/docs/user/appearance.md`](https://github.com/pingdotgg/t3code/blob/main/docs/user/appearance.md)와 [PR #35247](https://github.com/pingdotgg/t3code/pull/35247)이다. 2026-11-14 nightly(`v0.1.10-nightly.20261114.4669`)에만 들어 있다.

| 항목 | t3code |
| --- | --- |
| 테마 | 색 역할 팔레트(JSON). `canvas`와 `accent`만 주면 나머지는 만들어 준다. |
| 색으로 안 되는 변경 | 테마에 붙는 Custom CSS 문자열. 앱 스타일 뒤에 적용된다. |
| 에이전트 | 도구 두 개. 하나는 기존 테마와 스타일 가이드를 읽고, 하나는 테마(색과 CSS)를 게시해 연결된 클라이언트를 그 테마로 바꾼다. |
| 안정적인 선택자 | 클래스 이름은 릴리즈마다 바뀌므로 `data-slot` 같은 `data-` 속성을 겨냥하라고 안내한다. |
| 유출 방지 | CSS의 `@import`, `image-set()`, `url()`(data 주소 제외)은 무시한다. |
| 되돌리기 | `t3 theme set <내장 테마>` 또는 단축키. |
| 업데이트로 깨질 때 | 공식 답은 "에이전트에게 고쳐 달라고 하라"다. |

여기서 Picky가 정한 것은 다섯 가지다. 색 역할을 이름으로 내놓는다, 에이전트는 읽기와 적용 두 동작으로 일한다, 이름은 릴리즈 사이에 바꾸지 않는다, 테마는 코드가 아니라 데이터다, 언제든 한 번에 되돌릴 수 있다. 이름을 바꾸지 않는다는 것은 Picky의 결정이다. t3code 문서는 `data-` 속성을 겨냥하라고 권할 뿐 그 이름이 유지된다고 약속하지 않는다.

표는 2026-11-15에 읽은 `main`의 문서 기준이다. 해당 nightly 커밋에 고정해 대조하지는 않았다.

가져오지 않는 것은 Custom CSS다. 네이티브 뷰에는 그 문자열을 해석할 엔진이 없다.

## 3. 재실행 없이 반영되는 원리와 근거

### 3.1 SwiftUI

토큰은 `DS.Colors.surface1` 같은 정적 접근자다. 값을 정적 상수에서 `PickyThemeStore`(Observation)로 옮겼다. Apple 문서는 뷰가 관찰 대상을 저장하지 않고 전역이나 싱글턴으로 읽어도 `body`가 읽은 속성에 의존이 생긴다고 적는다([Managing model data in your app](https://developer.apple.com/documentation/swiftui/managing-model-data-in-your-app)). 그래서 호출부 3,293곳은 고치지 않았다.

독립 스파이크(`NSHostingView`를 보이지 않는 창에 올리고 저장소 값을 바꾼 뒤 픽셀을 읽음)의 결과다.

| 토큰을 읽는 자리 | 테마 변경 뒤 |
| --- | --- |
| 입력이 없는 자식 뷰, `Equatable` 자식 뷰 | 새 색 |
| `ButtonStyle`/`ToggleStyle`의 `makeBody`, `ViewModifier.body` | 새 색 |
| `LazyVStack`/`VStack`의 `ForEach` 클로저, `GeometryReader`, `.background { }` | 새 색 |
| `Canvas` 그리기 클로저, `NSViewRepresentable.updateNSView` | 새 색 |
| `static let`에 담아 둔 SwiftUI `Color` | **옛 색 그대로** |
| 같은 뷰의 `@State` | 유지됨 |

런 루프를 돌리지 않아도 다음 레이아웃에서 반영됐다. `static let` 캡처만 따라오지 않으므로 아키텍처 가드가 막는다(5.4절).

저장소는 테마가 바뀔 때마다 토큰별 `Color`를 새로 만든다. 같은 값을 돌려주면 SwiftUI가 뷰가 그대로라고 보고 이미 해석한 색을 계속 쓰기 때문이다.

### 3.2 AppKit

토큰의 `NSColor`는 동적 색이고, 그릴 때 저장소의 현재 팔레트를 찾는다. `NSColor(name:dynamicProvider:)`는 색 성분이 필요할 때마다 provider를 부른다([Apple 문서](https://developer.apple.com/documentation/appkit/nscolor/init(name:dynamicprovider:))). 확인한 것:

- `NSColor(Color(nsColor: 동적색))`은 같은 객체를 돌려준다. `.opacity()`를 붙여도 동적이다.
- 테마 변경 전에 만들어 캐시한 `NSAttributedString`이 다음에 그려질 때 새 색으로 그려진다.
- provider는 메인 스레드 밖에서 불려도 안전하다(팔레트는 잠금 뒤에 있다).

그래서 AppKit 쪽은 다시 그리게만 하면 된다. `PickyThemeStore.apply`가 모든 창의 모든 뷰에 `needsDisplay`를 세운다. CGColor로 굳혀 둔 값(레이어 배경, 직접 그리는 하위 레이어)은 다시 넣어야 하므로 `PickyThemeRefreshing`을 따르는 뷰가 스스로 다시 넣는다(지금 세 곳: 에이전트 말풍선, 사용자 말풍선, 리뷰 코드 뷰).

### 3.3 비용

같은 스파이크에서 잰 토큰 읽기 한 번의 시간이다(M4, `-O`).

| 읽는 방식 | 시간 |
| --- | --- |
| 정적 상수(이전) | 5.9 ns |
| 저장소 접근자, 추적 밖 | 18.3 ns |
| 저장소 접근자, `body` 추적 안 | 86.8 ns |
| 토큰을 읽는 `body` 하나가 추적을 등록하는 비용 | 약 0.6 µs |

`body` 200개가 토큰을 5개씩 읽는 무거운 프레임에서 약 0.2 ms다. 실제 저장소는 잠금이 하나 더 있어 읽기가 이보다 조금 느리다. HUD 실측(`docs/perf-profiling.md`의 signpost)은 하지 않았다. 9절에 남긴다.

## 4. 테마 문서

```json
{
  "schemaVersion": 1,
  "name": "Paper",
  "colors": {
    "accent": "#B45309",
    "surface1": { "light": "#FDF6E3", "dark": "#1F1B16" }
  },
  "images": {
    "cursor.normal": "./cat.svg",
    "pickle": { "file": "./pickle.png", "rendering": "original" },
    "logo.menuBar": { "symbol": "pawprint.fill" }
  }
}
```

- 색은 `#RRGGBB` 또는 `#RRGGBBAA`. 문자열 하나는 두 외관에 같이 쓰이고, `light`/`dark`를 나누면 준 쪽만 바뀐다.
- 넣지 않은 색은 Picky의 값이다. 테마는 항상 전체를 바꾼다. 일부만 고치려면 현재 테마를 읽어 고친 뒤 전체를 다시 적용한다.
- 토큰 이름은 `DS` 속성 이름과 같다. Hub는 `hub.`, 독 그룹색은 `groupAccent.`, 코드 색은 `syntax.`을 붙인다. `picky ui-theme-tokens`가 정본이다. 이름은 공개 계약이라 바꾸면 사용자의 테마가 깨진다.
- `diff*`와 `dockShellScrim`은 각각 `success`/`destructive`와 `surface1`을 따라간다. 따로 주면 그 값을 쓴다.

이미지는 파일 경로 문자열 또는 `file`/`symbol` 중 하나를 가진 객체다. 기본 `template`은 알파를 모양으로 쓰고 기존 상태 색으로 칠한다. `original`은 원래 색을 쓰지만 글로우·강조·처리 펄스는 실루엣을 유지한다. `logo.menuBar`는 항상 template이며 original 지정은 거절한다.

커서 표정 4개는 `cursor.normal`, 피클 상태 3개는 `pickle`로 대체된다. 테마에 둘 다 없으면 번들 그림을 쓴다. Hub는 `logo.hub`, `logo.hubSymbol`이다. 파일은 PNG/JPEG/HEIC/TIFF/GIF/SVG, 최대 4 MB, 한 변 4096픽셀 이하다. 앱은 파일을 적용할 때 한 번만 그려 긴 변 512픽셀 이하의 PNG로 보관하고, 그 뒤로는 그 PNG만 읽는다(7.5절). 상대 경로는 CLI가 테마 파일의 폴더 기준으로 풀고, 표준 입력이면 cwd를 쓴다. `~/`도 지원한다.

적용할 때와 읽어 올 때의 엄격함이 다르다.

| | 누군가 적용하는 테마 | 저장돼 있던 테마 |
| --- | --- | --- |
| 모르는 색 이름, 잘못된 색 | 전체 거절, 문제를 전부 나열 | 건너뛰고 읽을 수 있는 것만 그림 |
| 모르는 이미지 슬롯, 읽을 수 없는 파일 | 전체 거절, 문제 경로 나열 | 해당 항목을 건너뛰고 대체 슬롯 또는 번들 그림 사용 |
| 이유 | 조용히 빠뜨리면 적용된 것처럼 보인다 | 다른 버전이 저장한 테마 때문에 앱이 못 뜨면 안 된다 |

## 5. 구조

```mermaid
flowchart LR
  A[에이전트: 메인, 피클, 터미널] -->|picky ui-theme-apply file| C[picky CLI]
  C -->|setPickySettings ui.theme| D[primary 데몬]
  D -->|pickySettingsRequested| S[PickySettingsControlHandler]
  S -->|검사, settings.json 저장| P[(settings.json)]
  S -->|apply| T[PickyThemeStore]
  T -->|Observation| U[SwiftUI 뷰]
  T -->|needsDisplay, PickyThemeRefreshing| K[AppKit 뷰]
  S -->|바뀐 색, 읽기 어려운 쌍| C
```

### 5.1 앱

- `Picky/Theme/PickyColorToken.swift`: 토큰 69개와 테마가 없을 때의 값.
- `Picky/Theme/PickyThemeDocument.swift`: 문서 모델과 엄격한 파서. 오류는 경로와 함께 전부 모은다(`colors.sufrace1: Unknown color. Did you mean surface1?`).
- `Picky/Theme/PickyThemePalette.swift`: 문서를 두 외관의 색으로 푼다. 대비 검사와 보고서.
- `Picky/Theme/PickyThemeStore.swift`: 실행 중인 테마. SwiftUI와 AppKit에 변경을 알린다.
- `Picky/Theme/PickyImageSlot.swift`, `PickyThemeGlyph.swift`: 공개 이미지 슬롯, 대체 규칙과 공통 그리기.
- `Picky/Theme/PickyThemeImageLibrary.swift`: 적용 전 검사, 그리고 원본을 한 번 그려 `<app support>/ThemeImages/<내용의 sha256>.png`로 보관. 저장 문서는 그 사본의 절대 경로를 쓴다. 적용·초기화 뒤 미참조 파일을 지운다.
- `Picky/Theme/PickyThemeSettings.swift`: `ui.theme` 설정 값과 응답 JSON.
- `DesignSystem.swift`, `PickyHubTheme.swift`: 색 리터럴 대신 `.themed(.token)`을 읽는다.

### 5.2 적용 경로

새 프로토콜 메시지를 만들지 않았다. 테마는 Mac 앱이 소유한 화면 설정이라 기존 설정 제어 경로(`setPickySettings` → 앱 → `completePickySettingsRequest`)에 `ui.theme` 키로 실었다. 앱은 검사하고, `settings.json`에 저장하고, 저장이 끝난 뒤 화면에 적용하고, 무엇이 바뀌었는지 답한다.

`picky ui-theme-show`, `-tokens`, `-apply <file>`, `-reset`은 이 키를 읽고 쓰는 얇은 명령이다(`agentd/src/cli/ui-theme-cli.ts`). 색 이름과 이미지 슬롯은 앱만 안다. CLI와 데몬은 모른다.

스냅샷 PNG, 테마 여러 개 보관처럼 설정 하나로 표현되지 않는 기능이 생기면 그때 전용 슬라이스로 옮긴다. 스킬이 쓰는 명령 이름은 그대로 둘 수 있다.

### 5.3 에이전트

- 피클과 터미널 Pi: 번들 스킬 `pi-skills/picky-ui-customise/SKILL.md`. 앱이 설치한다.
- 메인 에이전트: 상시 규칙 한 줄(`agentd/src/domain/picky-runtime-contract.ts`).
- Task 워커: `ui-theme-*`는 허용 목록에 없어 거절된다. 전역 설정을 바꾸지 않는다는 기존 규칙 그대로다.

스킬과 상시 규칙이 같이 요구하는 것: 사용자가 요청할 때만 한다, 재실행하지 않는다, 명령의 답을 읽고 읽기 어렵다고 나온 쌍을 고친 뒤에 끝났다고 말한다.

### 5.4 가드

`scripts/check-architecture-rules.js`의 `checkThemeColorCaptureBoundary`가 테마 색을 `static let`에 담는 코드를 막는다. `NSColor(<토큰>)`은 동적이라 허용하고, `.cgColor`나 `.withAlphaComponent`를 붙이면 막는다. 이 가드를 처음 돌렸을 때 한 줄짜리 검색이 놓친 여러 줄짜리 캡처 7곳을 찾았고, 6곳을 계산 속성으로 바꿨다.

## 6. 사람 없이 검증하기

테마를 바꾸는 작업은 아래 게이트가 통과하면 끝난 것이다. 전부 실행 중인 Picky를 건드리지 않는다.

```bash
./scripts/verify-ui-theme.sh          # 아래 1~4를 한 번에
```

| 게이트 | 명령 | 증명하는 것 |
| --- | --- | --- |
| 1. 기본 모습 | `PickyThemeTests/standardPaletteIsTheLookRecordedBeforeThemes` | 테마가 없으면 69개 토큰이 두 외관에서 테마 도입 전 값과 같다. 기준은 `contracts/ui-theme/default-palette.json`이고, 도입 전 `DesignSystem.swift`와 `PickyHubTheme.swift`(2c1b13cac)를 컴파일해 뽑았다. 손으로 옮겨 적지 않았다. |
| 2. 테마 규칙 | `PickyThemeTests` 나머지 | 모르는 이름과 잘못된 색은 전부 거절되고 문제마다 경로가 나온다. 글자를 그 표면에서 읽을 수 없게 만드는 색은 거절된다(질문의 선택한 답, Hub 대화상자, 승인 설명, 독). 정수로 담을 수 없는 `schemaVersion`은 앱을 죽이지 않고 거절된다. 따라가는 색은 기준 색을 따른다. 저장된 테마는 읽을 수 있는 만큼 그려진다. |
| 3. 뷰 반영 | `PickyThemeLiveRenderTests`, `PickyThemeImageLibraryTests` | 접근자 69개가 각자의 테마 색을 그린다(토큰마다 다른 색을 준 테마로 엇갈림을 잡는다). 올려 둔 Hub 전체 화면이 다시 만들어지지 않고 새 색으로 바뀌고, 옛 색 픽셀이 0개가 되고, 되돌리면 픽셀이 완전히 같아진다. AppKit 뷰 객체가 그대로이고, 앱 창의 AppKit 뷰 전부가 다시 그리라는 요청을 받는다. 이미지 슬롯 12개가 기본 그림(빈 화면이 아님), 테마 그림, 대체 슬롯, 되돌리기를 같은 뷰에서 그린다. 이미지 파일은 작은 PNG 한 장으로 보관되고, 쓸 수 없는 파일과 밖을 가리키는 SVG는 이름과 함께 거절된다. |
| 4. 적용 경로 | `PickySettingsControlHandlerTests`, `agentd` `ui-theme-cli.test.ts`, `picky-runtime-contract.test.ts` | `ui.theme`을 쓰면 저장되고, 그려지고, 바뀐 색이 답으로 돌아온다. 거절된 테마는 저장도 적용도 되지 않는다. CLI가 파일을 보내고 결과를 사람이 읽는 줄로 찍는다. |
| 5. 가드 | `node scripts/check-architecture-rules.js` | 테마 색의 정적 캡처가 없다. |

3번의 테스트는 공유 저장소를 바꾼다. 메인 액터에서 `apply`와 되돌리는 `apply(nil)` 사이에 `await`와 런 루프 회전이 없어서, 같은 프로세스의 다른 테스트가 테마 색으로 그리는 일이 없다. 이 조건을 깨면 다른 스위트가 흔들린다.

게이트가 실패를 잡는지도 확인했다.

- 가드: `deliveredColor`를 `static let`으로 되돌리자 오류가 8건으로 늘었다.
- 3번: 첫 실행에서 Hub의 옛 색 픽셀 0개 조건은 통과했고, 새 색 픽셀 수가 옛 색 픽셀 수와 정확히 같아야 한다는 조건은 0.003~11% 차이로 실패했다. 안티에일리어싱 경계가 우연히 정확한 색에 떨어지는 픽셀 때문이라 면은 1% 안, 글자는 절반 이상으로 고쳤다.
- 이미지: 처음 만든 테스트는 12개 슬롯 전부 흰 화면을 그렸다. 기능이 아니라 픽스처가 원인이었다. `NSBitmapImageRep.setColor`가 이 OS에서 실패해 투명한 PNG가 만들어졌다. 같은 테스트의 "기본 그림 동일" 비교는 양쪽이 빈 화면이라 통과하고 있었다. 지금은 픽스처를 다시 읽어 확인하고, 기본 그림이 비어 있지 않은지 따로 단정한다.

이미지 검증은 `PickyThemeImageLibraryTests`와 같은 렌더 스위트에 있다. PNG fixture를 다시 읽어 불투명·투명 픽셀을 확인한 뒤 사용한다. 슬롯 12개 모두 기본 그림이 빈 화면이 아님을 확인하고 이전 그리기와 픽셀을 비교한다. 같은 뷰에서 original·template·대체 슬롯·초기화를 확인한다. 상속 foreground와 original 이미지의 실루엣도 별도로 검사한다. SVG 디코드, 복사·정리, 잘못된 파일의 전체 거절, CLI 경로 해석과 이미지 보고도 검증한다.

### 6.1 이 게이트가 증명하지 않는 것

- **화면에 떠 있는 창의 픽셀.** 오프스크린 `cacheDisplay`는 모든 뷰를 강제로 다시 그리므로, 픽셀 테스트는 AppKit 뷰가 다시 그려 달라는 요청을 받았는지 구별하지 못한다. 보이지 않는 창의 레이어 트리를 읽는 방식도 같았고, 보이지 않는 창은 표시 패스 자체가 돌지 않는다(둘 다 스파이크로 확인). 그래서 요청 쪽은 따로 단정한다. `apply` 뒤에 앱 창의 모든 AppKit 뷰에 `needsDisplay`가 서고 `PickyThemeRefreshing` 뷰가 한 번 불린다(`applyingAThemeAsksEveryAppKitViewOfTheAppsWindowsToDrawAgain`). 표시된 창에서 그 요청이 실제 픽셀이 되는 것은 AppKit의 몫이고, 이 게이트로는 보이지 않는다. 실제 앱을 VM에 띄워 화면으로 확인한다(6.3절).
- **입력 상태 보존.** AppKit 뷰 객체가 그대로라는 것까지만 확인했다. 조합 중인 한글, 선택 영역을 직접 비교한 테스트는 없다. VM 화면에서는 Hub 설정의 스크롤 위치가 테마 적용 전후로 같았지만, VNC로 보낸 키가 게스트의 입력란에 들어가지 않아 입력 중인 글은 확인하지 못했다.
- **CLI에서 실제 앱까지의 왕복.** 이 게이트는 데몬 쪽과 앱 쪽을 따로 검증한다. 실제 Host를 거친 왕복은 6.3절의 VM 확인이 맡는다.
- **macOS 14.2.** 배포 대상은 14.2인데 모든 실행은 macOS 27에서 했다.
- **취향.** 테마가 보기 좋은지는 판정하지 않는다. 읽을 수 있는지만 숫자로 본다.

### 6.2 에이전트가 실행 중에 확인할 수 있는 것

`picky ui-theme-apply`의 답은 앱이 테마를 검사하고, 저장하고, 다시 그리기를 시작한 뒤에 만든다. 그 답이 증명하는 것은 거기까지다. 앱은 자기 창의 프레임을 관측하지 않는다. 그래서 문구도 "다시 그렸다"가 아니라 "다시 그리고 있다"다.

```text
Applied "Paper": 6 of 69 colors changed. Picky saved it and is redrawing its open windows; no restart needed.
Hard to read (applied anyway):
  textSecondary on surface1, dark: contrast 3.91 (recommended 4.5)
Look alike: destructive and warning are nearly the same color in dark appearance, so a status is hard to tell from the other.
Changed in part: accent changed while accentHover, accentText, accentSubtle keep Picky's colors.
Undo: picky ui-theme-reset
```

에이전트가 결과 화면을 직접 보는 수단(앱이 자기 창을 그려 PNG로 돌려주는 명령)은 아직 없다. 9절.

### 6.3 실제 화면 확인 (VM)

```bash
scripts/vm-theme-e2e/run.sh     # 필요할 때. pre-push와 릴리즈 게이트에는 들어 있지 않다
```

일회용 VM(골든 이미지의 복제본)에 이 체크아웃의 Debug 앱을 mock 런타임으로 띄우고, 게스트 안에서 `picky ui-theme-*`를 실행하고, 게스트의 화면을 VNC로 받아 픽셀로 판정한 뒤 VM을 지운다. 이 Mac에서 실행 중인 Picky와 데스크톱은 건드리지 않는다. 한 번에 2분 30초쯤 걸린다. 증거(스크린샷 6장, CLI 출력, `measurements.json`)는 `build/vm-theme-e2e/<시각>/`에 남는다.

| 확인 | 판정 방법 | 2026-11-15 측정 (macOS 27.0 게스트, 다크 외관) |
| --- | --- | --- |
| 실행 중 색 변경 | 테마의 캔버스·표면 색이 화면에 없다가 생기고, 앱의 프로세스 ID가 같다 | `#3A0CA3` 0 → 413,567~836,144픽셀, `#560BAD` 0 → 341,170~1,615,130픽셀 |
| 이미지 변경 | 테마 SVG의 배경색이 화면에 생긴다 | Hub 로고 `#00E5CC` 0 → 18,701픽셀 |
| 되돌리기 | 테마 색이 0픽셀이고 화면이 처음과 같다 | 테마 색 0, 잡음을 넘는 차이 0~294픽셀(전체 310만 중) |
| 거절 | 종료 코드가 0이 아니고 이유가 출력되며 화면이 그대로다 | 종료 코드 1, 차이 0~294픽셀 |
| 재시작 뒤 | 새 프로세스가 다시 적용하지 않고 저장된 색과 로고를 그린다 | 캔버스 색 757,197픽셀, 로고 색 18,701픽셀 |

실제 실행 네 번(수동 한 번, 스크립트 세 번, 마지막은 `fd3928e09`)의 화면이 모두 이 판정을 통과한다. 처음에는 고정된 자리의 픽셀을 읽었는데, 그 방식은 창 크기가 달랐던 두 번을 틀리게 실패시켰다.

스크립트가 판정하지 않고 사람이 한 번 확인한 것(같은 날, worker의 수동 실행, 스크린샷은 실행한 Mac의 임시 폴더에만 있다):

- 메뉴 막대 아이콘이 `pawprint.fill`로 바뀌고 되돌아왔다.
- 대화 카드의 사용자 말풍선(AppKit 뷰)이 같은 프로세스에서 새 배경과 글자색으로 바뀌었다.
- Hub 설정 페이지의 스크롤 위치가 적용 전후로 같았다.

한계:

- 새 게스트는 Hub 창을 매번 같은 크기로 열지 않고, Picky 메뉴 막대 항목이 화면에 없던 실행도 있었다. 그래서 판정은 자리를 읽지 않고 화면 전체에서 색을 센다. 메뉴 막대 아이콘은 판정에서 뺐다.
- 첫 실행 화면을 고정 좌표 클릭으로 넘긴다. 골든 VM의 화면 크기(2048×1536)나 첫 화면이 바뀌면 고쳐야 한다.
- 입력 중인 글의 보존, 응답의 Markdown(mock 런타임은 Thinking에 머문다), 라이트 외관, macOS 14는 보지 못했다.

## 7. 안전장치

### 7.1 읽을 수 없는 테마

에이전트가 사람 없이 적용하므로, 글자를 읽을 수 없게 만드는 테마는 앱이 거절한다. 기준은 WCAG 2.2의 대비 비율이다([1.4.3 Contrast (Minimum)](https://www.w3.org/TR/WCAG22/#contrast-minimum): 일반 글자 4.5:1, 큰 글자 3:1). 거절 기준 3은 WCAG 준수선이 아니라 "아예 못 읽는" 것을 막는 선이고, 4.5 미만은 적용하되 보고한다.

특정 화면이 지금 쓰는 조합을 고르지 않고, **글자색 전부를 그 자리의 바탕 전부와** 맞춰 본다. 손으로 고른 쌍의 목록은 리뷰마다 빠진 조합이 나왔고(11절), 글자와 바탕을 손으로 고른 목록도 코드 색과 diff 배경을 빠뜨렸다(12.4절). 그래서 2026-11-16부터 검사는 토큰 표에서 나온다.

- 토큰마다 무엇을 칠하는지 적는다(`PickyColorToken.swift`의 역할). 글자는 읽히는 **자리**를, 바탕은 글자가 올라가는 자리와 그 밑에 깔린 것을 적는다. 테두리와 채움은 검사에 들지 않는다.
- 같은 자리의 글자 전부 × 바탕 전부가 검사 쌍이다(`PickyColorToken.readingPairs`). 글자나 바탕인 토큰을 자리 없이 추가할 수 없고, 테스트가 빈 자리와 검사에 들지 않은 글자·바탕을 잡는다.
- 수준은 둘이다. 본문(`body`)은 3 미만이면 거절하고 4.5 미만이면 보고한다. 조용한 글자와 채움 위 글자(`quiet`)는 2와 3이다.

| 자리 | 글자 | 바탕 |
| --- | --- | --- |
| `hud` 독·대화·팝오버·리뷰 창 | `textPrimary`, `textBody`, `textSecondary`, `accentText`, `destructiveText`, `successText`, `warningText`, `codeText` (본문), `textTertiary`, `info`, `cautionText`, `floatingGradientPurple` (조용) | `surface1`~`surface4`, `accentSubtle`, 독 셸 |
| `code` 리뷰 창의 코드 줄 | `textBody`, `destructiveText`, `successText` (본문), `textTertiary`, `syntax.*` 7개 (조용) | `surface1`, `diffAdditionBackground`, `diffDeletionBackground` |
| `codeEmphasis` diff 줄의 바뀐 단어 | `textBody` (본문), `syntax.*` (조용) | `diffAdditionEmphasis`, `diffDeletionEmphasis` |
| `hub` Hub 창 | `hub.textPrimary`, `hub.textBody`, `hub.textSecondary`, `hub.success`, `hub.danger`, `hub.warning`, `hub.codeText` (본문), `hub.textTertiary`, `hub.action`, `hub.badgeText` (조용) | `hub.canvas`, `hub.surface`, `hub.modal`, `hub.navHighlight`, `hub.actionTint`, `hub.successBackground`, `hub.dangerTint` |
| 채움 위 글자 | `textOnAccent`, `notificationText`, `hub.textOnAction` (조용) | `accent`·`accentHover`, `notification`, `hub.action`·`hub.actionHover` |

쌍은 토큰 표에서 만들어진다(`PickyColorToken.readingPairs`). 2026-12 `hub.textBody`가 Hub 바탕 9개와의 쌍을 더했다. 어느 글자가 어느 바탕과 묶이는지는 `picky ui-theme-tokens --json`의 `readOn`과 `carries`가 알려 준다.

- 반투명 표면은 그 아래 표면 위에 합성한 뒤 잰다. Hub의 표면은 Hub 캔버스 위에 놓인다.
- 맨 아래 표면이 비치면(독 셸, 반투명한 `surface1`이나 Hub 캔버스) 그 밑에는 무엇이든 올 수 있다. `background`는 표면 밑에 깔리지 않으므로(12.5절) 검사에서 뺐다. 검정과 흰색 두 끝만 재면 틀린다. 회색 글자는 두 끝에서 3:1을 넘고 같은 밝기의 회색 바탕에서 1:1이 된다. 그래서 밝기 0부터 1까지 33단계의 바탕 전부에서 재고 가장 나쁜 값을 쓴다. Picky의 기본 글자색이면 독 셸은 불투명도 약 55% 위에서 통과한다.
- 테마가 바꾼 색(직접 준 색과 그 색을 따라가는 색)이 든 쌍만 본다. Picky의 기본값은 테마를 만든 쪽이 고칠 수 없다.
- 다른 토큰을 따라가는 색은 같은 문제를 쌍마다 되풀이한다. 그래서 두 색을 정하는 토큰(직접 준 토큰이나 따라가는 끝의 토큰)이 같은 쌍은 한 번만 알리고, 따라가는 쪽이 먼저 걸리면 `diffDeletionEmphasis (follows destructive)`처럼 무엇을 따라가는지 같이 적는다.
- 채움 위 글자의 기준이 2인 이유: Picky 자신의 Hub 버튼 글자가 다크의 hover 채움 위에서 2.35다. 기본 팔레트는 모든 쌍에서 거절 기준을 넘고, 테스트가 이를 지킨다.
- Hub의 위험·경고 글자는 2026-11-16부터 Hub의 것(`hub.danger`, `hub.warning`)이다. 전에는 독의 `destructiveText`, `warningText`를 빌려 써서 독과 Hub를 따로 어둡게 할 수 없었다.
- 상태색(`destructive`, `warning`, `success`, `info`와 그 글자색) 둘이 거의 같은 색이 되면 적용하되 보고한다.

**시스템이 칠하는 글자.** 토큰이 아닌 색으로 그리는 글자가 남아 있다. 시스템이 통째로 그리는 컨트롤(테두리 있는 버튼, 메뉴, 분할 컨트롤), 입력란의 안내 글자, 색을 주지 않아 기본값으로 남은 라벨이다(12.5절의 표지 테마 렌더로 찾았다). 이 글자는 테마가 아니라 외관을 따른다. 라이트에서는 어둡고 다크에서는 밝다. 그래서 `hud`와 `hub` 자리의 바탕은 그 외관의 시스템 글자색(라이트 검정 85%, 다크 흰색 85%. macOS 27의 `NSColor.labelColor`를 읽은 값이고, Apple 문서는 [용도](https://developer.apple.com/documentation/appkit/nscolor/labelcolor)만 적는다)과 3:1을 넘어야 하고, 못 넘으면 거절한다.

- 뜻은 이렇다. **테마의 `light` 값은 밝은 쪽, `dark` 값은 어두운 쪽이어야 한다.** 색 하나를 문자열로 주면 두 외관에 같이 들어가므로, 어두운 표면을 문자열 하나로 주면 라이트 쪽에서 거절된다. 어두운 모습은 `dark` 값에 넣고 Picky의 화면 모양을 다크로 둔다.
- 거절 문장은 고칠 색과 방향을 말한다. `surface1 is too dark for light appearance: ... Keep the light value light and put dark colors in the dark value.` 경로는 `colors.surface1.light`다.
- 옅은 틴트(`accentSubtle`)는 밑에 깔린 표면만큼 어둡다. 밝기를 정하는 층(불투명도 50% 이상인 첫 층)을 원인으로 적고, 같은 원인은 한 번만 알린다.
- 글자가 전부 토큰인 자리(`code`, `composer`, 채움 위 글자)에는 이 규칙이 없다. 창 전체가 그런지는 아직 증명하지 못했다.


### 7.2 되돌리기

세 가지 길이 있고 모두 같은 일을 한다. 저장된 테마를 지우고, 화면을 Picky의 모습으로 다시 그리고, 보관한 이미지 사본을 지운다(`PickyThemeController`).

- Hub의 **설정 → 일반 → 테마** 행의 "기본 모습으로 되돌리기". 테마가 적용돼 있을 때만 보이고, 테마 이름을 함께 보여 준다. 지운 테마는 복원할 수 없으므로 확인창을 거친다(`PickyHubThemeRow.swift`). 에이전트나 CLI를 쓰지 않는 사람이 되돌리는 길이라 2026-11-15에 추가했다.
- `picky ui-theme-reset`.
- Picky에게 되돌려 달라고 말한다.

Hub는 Hub 색만 쓰고(12.10절 2단계), Hub의 글자는 Hub의 모든 표면과 함께 검사된다. 그래서 설정 화면과 확인창은 검사를 통과한 테마에서 읽을 수 있다. 시스템이 칠하는 글자도 밝기 규칙(7.1절)이 지킨다.

메뉴 막대에서 되돌리는 항목은 아직 없다. 9절.

### 7.3 닫아 둔 길

- **Swift 코드 주입.** hardened runtime은 Apple이나 같은 Team ID가 서명한 라이브러리만 올린다. 끄려면 `com.apple.security.cs.disable-library-validation`이 필요하고, Apple은 이 권한을 켠 앱에 Gatekeeper가 추가 검사를 한다고 적는다([문서](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.cs.disable-library-validation)). 그 앱이 Vault 값과 화면·접근성 권한을 갖고 있다.
- **테마 안의 URL과 스크립트.** 원격 URL 다운로드나 코드 실행은 하지 않는다. 로컬 이미지 파일 경로는 검사한 뒤 한 번 그려 보관하는 입력으로만 받는다(7.5절). 모르는 필드는 거절한다.

### 7.4 승인 화면

색만으로도 승인·질문·대화상자의 내용을 가릴 수 있다. 1.0은 "색만 바뀌므로 가려지지 않는다"고 적었고, 틀렸다. 독립 검토가 반례를 냈다. `accentSubtle`을 `textPrimary`와 같은 색으로 바꾸면 질문의 선택한 답이, `hub.modal`을 `hub.textPrimary`와 같은 색으로 바꾸면 Hub 대화상자 본문이 보이지 않는데, 1.0의 검사는 둘 다 통과시켰다. 지금은 7.1의 검사가 두 테마를 거절한다.

남는 위험은 두 가지다.

- **강조의 뒤바뀜.** 테마는 글자를 바꾸지 못하지만 "허용"을 위험색으로, "거부"를 강조색으로 칠할 수는 있다. 버튼의 글자는 그대로 읽힌다.
- **요청하지 않은 적용.** "사용자가 요청할 때만"은 스킬과 상시 규칙의 문장이고 앱이 강제하지 않는다. 에이전트가 읽은 문서가 테마 적용을 지시하면 따를 수 있다. 적용 전 확인 창이 유일한 기술적 차단인데, 사람 없이 바로 반영한다는 목표와 충돌한다. 9절의 결정 사항이다.

3단계에서 요소를 숨기거나 크기를 바꾸게 되면 승인 화면은 테마 밖에 둬야 한다. 3단계의 선행 조건이다.

### 7.5 이미지 파일

테마의 이미지는 에이전트가 준 경로의 파일이다. 앱이 그 파일로 할 수 있는 일을 좁혔다.

- **한 번만 읽는다.** 적용할 때 원본을 한 번 디코딩해 긴 변 512픽셀 이하의 PNG로 다시 그리고, 그 PNG만 보관한다. 실행할 때와 매 프레임 그릴 때는 앱이 직접 쓴 작은 PNG만 읽는다. 저장된 테마가 다른 파일을 가리키면(손으로 고친 설정) 그 슬롯은 번들 그림을 쓴다.
- **픽셀 수를 먼저 본다.** 4 MB는 압축된 크기다. 단색 5,000×5,000 PNG는 110 KB이고 디코딩하면 100 MB다(실측). 래스터 파일은 ImageIO가 알려 주는 가로·세로가 4096을 넘으면 그림을 디코딩하지 않고 거절한다.
- **SVG는 자기 안의 것만 쓴다.** 디코더에 넘기기 전에 XML로 읽어 검사한다(`PickyThemeSVGInspector.swift`). DOCTYPE, XML 선언 외의 처리 지시문, `script`·`foreignObject` 요소(네임스페이스 접두사와 무관), `on…` 이벤트 속성, `xml:base`, `#id`가 아닌 `href`·`src`·`url()`, CSS의 `@import`와 백슬래시 이스케이프가 있으면 거절하고, 잘 짜인 XML이 아니어도 거절한다. 글자 검색이 아니라 파싱한 결과를 보므로 접두사(`<s:script>`)나 문자 참조(`&#104;ttp…`)로 이름을 숨길 수 없다. Apple은 SVG 디코더가 외부 참조를 어떻게 다루는지 문서로 밝히지 않는다. macOS 27.0.1에서 로컬 서버를 띄워 실험했을 때 `<image href>`, `<use>`, CSS `@import`·`url()`, 폰트, 스크립트, `foreignObject`, 외부 DTD, 외부 엔티티, 스타일시트 지시문 어느 것도 요청을 보내지 않았다. 문서가 없으니 거절 규칙을 따로 둔 것이다. 이 검사가 보는 것은 위에 적은 구문이고, Apple의 디코더와 이 파서가 같은 파일을 다르게 읽을 가능성까지 없애지는 못한다.
- **PDF는 받지 않는다.** 아이콘에 꼭 필요한 형식이 아니고, 내용을 검사할 방법이 없다.
- **심볼릭 링크는 받지 않는다.** 경로 자체가 일반 파일이어야 한다. `picky ui-theme-show`가 출력한 보관소 경로는 그대로 다시 적용할 수 있지만, 보관소 안의 파일을 가리키는 바깥의 링크는 보관본으로 치지 않는다.
- **지우는 것은 보관소의 파일뿐이다.** 원본은 건드리지 않는다.

남은 한계: 일부러 무겁게 만든 SVG는 적용하는 동안 앱을 멈출 수 있다. 가져오기는 메인 스레드에서 돈다. 멈춘 채 종료해도 저장 전이라 다음 실행은 영향을 받지 않는다. 시간 제한을 두려면 그리기를 메인 스레드 밖으로 옮겨야 하는데, 정상 파일에서 느리다는 측정이 없어 하지 않았다(`docs/swift-concurrency.md`의 "증명된 병목만 옮긴다").

## 8. 단계

| 단계 | 여는 것 | 상태 | 어려운 점 |
| --- | --- | --- | --- |
| 1 | 색 69개, 이미지 슬롯 12개 | 구현 | 이미지 파일은 앱 보관소로 복사 |
| 2 | 글꼴(패밀리, 굵기 단계), 모서리 반경 | 미착수 | `PickyHUDTypography` 638곳과 Hub 타이포그래피는 한곳에 모여 있다. 반경은 클립과 히트 영역에 쓰인다. |
| 3 | 컴포넌트 슬롯: 말풍선, 독 행, 카드 같은 이름 붙은 요소의 배경, 테두리, 패딩, 숨김 | 미착수 | t3code의 `data-slot`에 해당한다. 컴포넌트마다 손이 간다. 승인 화면 보호가 먼저다. 이 중 색만 먼저 여는 안을 12절에서 검토했다. |
| 4 | 간격과 밀도 | 미착수 | `DS.Spacing` 996곳이 패널 배치, 독 길이 계산, 잉크 통과 영역 같은 뷰 밖 기하 계산에 쓰인다. 실행 중에 바꾸면 그 계약이 깨진다. 프리셋 몇 개로 여는 편이 맞다. |
| 5 | 임의 화면 | 보류 | 네이티브로는 안 한다. 필요하면 Hub 안의 격리된 WebView 표면으로 한다. Hub 웹 전환 기획과 같이 본다. |

각 단계는 6절과 같은 꼴의 게이트를 먼저 만들고 시작한다. 새 토큰 종류마다 "테마가 없으면 이전과 같다"는 기록과 "바꾸면 화면에 닿는다"는 픽셀 검사가 있어야 한다.

## 9. 알려진 한계와 결정이 필요한 것

한계:

- 색과 이미지 슬롯만 바뀐다. 글꼴, 크기, 간격, 반경, 배치는 그대로다.
- 테마 밖의 색: 터미널(SwiftTerm 자체 팔레트), 화면 위 커서와 그 안내 라벨, 가이드 pill(답 카드, 활동 카드, 취소 pill은 2026-12부터 `surface1`과 글자 토큰을 쓴다. `design/COMPONENTS.md` "Floating chrome surface"), 리포트·터미널 패널 배경(`PickyAppearancePanelChrome`), 그림자, 외부 브랜드 색. 색 참조로는 149곳(4.3%)이다.
- 이 149곳에 잡히지 않은 테마 밖 색이 있다. 시스템이 칠하는 글자(7.1절)와 독의 진행 중 색(고정 파랑)이다. 시스템이 칠하는 글자는 테마로 바꿀 수 없고, 읽을 수 없게 만드는 테마는 거절된다. 그래서 라이트 외관에서 독이나 Hub를 어둡게 하는 테마는 만들 수 없다. 어두운 모습은 `dark` 값과 다크 화면 모양으로 낸다.
- `background`는 한 곳, `hub.brand`는 쓰이는 곳이 없는데 토큰 목록의 설명은 그렇게 말하지 않는다(12.5절).
- 테마 밖의 그림: 앱 아이콘, 연동 서비스 로고, SF Symbol로 그리는 일반 아이콘.
- 이미지는 512픽셀 PNG로 보관하므로 벡터의 선명함은 그 크기까지다. 움직이는 GIF는 첫 장만 쓴다.
- SVG는 Apple의 디코더가 그리는 대로 보관된다. 단색 채움은 sRGB 값 그대로 나오지만, 순수한 빨강(`#FF0000`)을 정지점으로 쓴 그라디언트는 `#FF2600`으로 그려졌다(macOS 27.0.1 실측).
- 일부러 무겁게 만든 SVG는 적용하는 동안 앱을 멈출 수 있다(7.5절).
- 폰 웹 앱은 따라오지 않는다. `agentd/web`의 `tokens.css`는 개발 때 생성한 정적 파일이다.
- 테마는 하나만 저장된다. 되돌리면 Picky의 모습으로 가고, 직전 테마로 가는 길은 없다.
- Hub에 테마를 만들거나 고르는 화면이 없다. 에이전트와 CLI로만 바꾼다. Hub에서 할 수 있는 것은 되돌리기뿐이다(7.2절).
- 테마가 바뀌면 토큰을 읽은 뷰 전부가 다시 그려진다. 같은 테마를 다시 적용하면 건너뛴다. 창이 많고 리뷰가 길 때의 비용은 재지 않았다.
- 활동 칩의 대기 상태는 `surface1` 위에 고정 호박색 글자를 쓴다. 밝은 `surface1`에서는 읽기 어려울 수 있다.
- 정적 캡처 가드는 토큰을 직접 참조하는 `static let`만 찾는다. 별칭을 거친 캡처는 놓친다.

사용자가 정할 것:

1. **실제 화면 확인을 릴리즈 게이트에 넣을지.** 지금은 필요할 때 돌리는 `scripts/vm-theme-e2e/run.sh`다(6.3절). stable 릴리즈마다 돌리려면 고정 좌표 클릭을 없애야 하고(딥 링크나 CLI로 화면을 여는 방식), 입력 중인 글의 보존은 VM UI 게이트의 계약으로 따로 만들어야 한다.
2. **요청하지 않은 적용을 막을지, 드러낼지.** 적용 전 확인 창(막음), 적용 뒤 독에 "되돌리기"가 달린 알림(드러냄), 지금처럼 규칙만(둘 다 안 함) 중 하나.
3. **메뉴 막대의 되돌리기 항목과 Hub의 테마 화면.** 설정의 되돌리기 행은 만들었다(7.2절). Hub 창을 열 수 없을 만큼 화면이 망가진 경우를 위한 메뉴 막대 항목과, 테마를 만들고 고르는 화면은 만들지 않았다.
4. **에이전트가 결과를 직접 보게 할지.** 앱이 자기 창을 그려 PNG로 돌려주는 `picky ui-theme-snapshot`이 있으면 에이전트가 보기 좋은지까지 스스로 판단할 수 있다. 창에는 사용자의 대화가 보인다.
5. **다음 단계.** 2단계(글꼴, 반경)로 갈지, 3단계(슬롯)를 먼저 할지. 색 토큰을 부품 단위로 쪼개는 안과 그 전에 고칠 결함은 12.9절에 있다.
6. **HUD 성능 실측**을 지금 할지. 3.3의 수치는 스파이크 값이다.

## 10. 구현 기록 (1단계)

- 이미지 슬롯은 `PickyThemeStore`의 Observation으로 갱신한다. 메뉴 막대는 테마 변경 알림에서 이미지를 다시 설정한다. 기본 번들 그림과 크기는 유지한다.
- 파일 검사는 설정 저장 전에 끝낸다. 저장 mutation 안에서는 파일을 복사하지 않는다. 앱 재실행 없이 적용하며, 저장한 문서는 원본 파일 삭제 뒤에도 유효하다.

- 토큰 표는 기록한 팔레트에서 생성했다. 따라가는 토큰(`diff*`, `dockShellScrim`)은 기록값이 기준 색에 불투명도를 곱한 값과 같은지 생성할 때 확인했다.
- `PickyHubWindowChrome.backgroundColor()`는 `hub.canvas`의 복사본이었다. 토큰을 읽게 하고, 창이 배경색을 다시 받도록 테마 변경 알림에 다시 넣는다.
- `docs/prototypes/picky-remote-pwa/tools/extract-tokens.py`는 `DesignSystem.swift`의 색 리터럴을 읽었다. `.themed(.token)`을 만나면 `PickyColorToken.swift`의 표에서 값을 찾게 했고, 생성 결과가 변경 전과 한 글자도 다르지 않은 것을 확인했다.
- 앱은 시작할 때 저장된 테마를 첫 창이 뜨기 전에 적용한다. 테스트 호스트는 적용하지 않는다. 이 Mac에 저장된 테마가 테스트의 기본 모습 판정을 흔들지 않게 하려는 것이다.

## 11. 독립 검토와 반영 (2026-11-15)

구현한 쪽이 아닌 에이전트 둘이 색 테마 커밋(`c48bb3384`, `c4d24e91c`)을 읽기 전용으로 검토했다. 리뷰어는 코드 결함을, 반론자는 계획의 가정을 봤다.

| 지적 | 판정 | 반영 |
| --- | --- | --- |
| `schemaVersion`에 `1e20`을 주면 `Int(number)`가 트랩을 내 앱이 죽는다 | 맞음 | `Int(exactly:)`로 바꾸고 거절 테스트 추가 |
| `hub.textPrimary` on `hub.modal`, `textPrimary` on `accentSubtle` 검사가 없어 색만으로 대화상자와 선택한 답을 가릴 수 있다 | 맞음 | 글자가 놓이는 표면 전부를 검사(7.1). 반례 테마 다섯 개를 테스트로 고정 |
| 승인 설명에 쓰는 보조 글자는 대비 1이어도 경고만 한다 | 맞음 | `textSecondary`를 거절 기준 3으로 |
| Hub의 반투명 표면을 Hub 캔버스가 아니라 독 배경 위에 합성한다 | 맞음 | 검사마다 아래 표면을 명시. 독 셸은 바탕화면 위 최악값 |
| 저장된 색 하나의 형태가 달라도 테마 전체가 `nil`이 된다 | 맞음 | 색을 항목 단위로 읽음 |
| CLI가 프레임을 보지 않고 "Open windows repainted"라고 한다 | 맞음 | "saved it and is redrawing"으로 수정. 스킬도 같이(6.2) |
| 같은 테마를 다시 적용해도 전부 다시 그린다 | 맞음 | 같은 문서면 건너뜀 |
| 상태색을 서로 같게 만들어도 통과한다 | 맞음 | 거의 같은 상태색 쌍을 보고 |
| 사용자 요청 여부는 강제되지 않는다 | 맞음 | 반영하지 않음. 9절 2번 |
| 되돌리기가 CLI와 에이전트에 의존한다 | 맞음 | 반영하지 않음. 9절 3번 |
| "data-slot 권장"을 "이름 보장"으로 읽었다 | 표현이 그렇게 읽힘 | 2절 수정 |
| 글꼴·반경·간격은 색처럼 토큰 추가만으로 되지 않는다 | 맞음 | 8절이 이미 단계별 난점으로 적음. 단계마다 대표 컴포넌트로 경계를 먼저 검증 |

리뷰어가 확인하고 결함을 찾지 못한 곳: 저장소의 잠금과 Observation 등록, 동적 색 provider의 참조 관계, 시작 시 적용, 설정 저장과 초기화, Hub 창 배경, 세 `PickyThemeRefreshing` 구현, 정적 속성 전환, 테마가 경로·URL을 열거나 코드를 실행하는 경로.

### 11.1 두 번째 검토 (이미지 슬롯과 위 수정)

같은 방식으로 `46e035e69`, `a8ab35c42`를 다시 검토했다. 검증 담당은 게이트를 전부 돌린 뒤 코드를 일부러 망가뜨려 게이트가 잡는지 확인했다.

| 변이 | 잡은 게이트 |
| --- | --- |
| `apply`가 Observation에 알리지 않음 | 렌더 테스트 168건 실패(토큰 보드, Hub 다시 그리기, 이미지 슬롯) |
| `surface2`가 `surface1`의 값을 읽음 | 토큰 보드: `#682020`을 그렸고 기대는 `#B02020` |
| `surface1` 기본값을 한 단계 바꿈 | 기본 팔레트 대조(`surface1`과 이를 따라가는 `dockShellScrim`) |
| `accentSubtle` 대비 검사 삭제 | 글자를 가리는 테마의 거절 테스트 |
| `Int(exactly:)`를 `Int(_:)`로 | 테스트 프로세스가 변환 트랩으로 종료 |
| 테마 색을 `static let`에 담음 | 아키텍처 가드 |
| 글리프가 저장소를 읽지 않음 | 이미지 슬롯 12개와 실루엣 테스트 |

전체 Swift 스위트는 5016개가 통과했다.

리뷰어의 지적과 반영:

| 지적 | 판정 | 반영 |
| --- | --- | --- |
| 4 MB는 압축 크기라서 작은 파일이 디코딩하면 수 GB가 될 수 있다 | 맞음 | 헤더의 픽셀 크기로 먼저 거절하고, 적용할 때 한 번 그려 512픽셀 PNG만 보관(7.5) |
| 선택한 답의 설명(`textSecondary` on `accentSubtle`)과 Hub 보조 글자·선택 배경 조합이 검사에 없다 | 맞음 | 손으로 고른 쌍 대신 글자색 전부 × 표면 전부(7.1) |
| 검정·흰색 두 끝의 대비가 모든 바탕의 최솟값은 아니다 | 맞음 | 밝기 전 범위의 바탕에서 최악값(7.1) |
| SVG·PDF가 외부 자원을 읽지 않는다는 보장이 문서에 없다 | 맞음 | SVG는 외부 참조를 거절하고 실험 결과를 기록, PDF는 받지 않음(7.5) |

리뷰어가 확인하고 결함을 찾지 못한 곳: 테마가 없을 때의 글리프·색 상속·실루엣·메뉴 막대 아이콘 갱신, 정상 경로의 복사와 정리, 저장 실패 시 기존 테마 보존, 같은 문서 건너뛰기, 저장된 테마의 부분 읽기.

### 11.2 세 번째 검토 (`8cf6f9716`)

| 지적 | 판정 | 반영 |
| --- | --- | --- |
| 보관소의 PNG를 가리키는 바깥의 심볼릭 링크를 적용하면 링크 경로가 그대로 저장돼, 링크가 사라질 때 테마 이미지도 사라진다 | 맞음 | 보관본으로 치는 것은 이름으로 보관소 안에 있는 일반 파일뿐. 바깥의 링크는 다른 원본처럼 거절 |
| SVG 정규식은 `<s:script>`, `xml:base`와 `href="#id"`의 조합, 외부 DTD를 놓친다 | 맞음 | 글자 검색을 버리고 XML로 읽어 검사. DOCTYPE과 `xml:base`, 이벤트 속성, 처리 지시문을 거절(7.5) |

리뷰어가 확인하고 결함을 찾지 못한 곳: 래스터 축소와 PNG 저장, 보관본 재적용과 정리, 대비 합성 순서와 전체 조합 검사, 메뉴 막대 아이콘의 비율과 template 처리.

## 12. 토큰 세분화 검토 (2026-11-16)

계기: "묶여서 같이 바뀌는 토큰이 생각보다 많다. 사용처에 따라 토큰을 더 쪼개 색 커스터마이징 여지를 넓힐 수 있는지 검토해 달라"는 요청. 조사 기준은 `2eda4ee3d`다. 12.1~12.9절은 검토 당시의 기록이고, 사용자가 B안과 기본 모습의 작은 변화를 승인해 구현한 내용은 12.10절에 있다.

### 12.1 결론

쪼갤 수 있고, 기존 테마와 기본 모습을 깨지 않는 길이 있다.

- **장치가 이미 있다.** 토큰 표의 기본값에는 "따로 주지 않으면 다른 토큰을 따라간다"가 있다(`PickyColorTokenDefault.derived`). `dockShellScrim`과 `diff*` 네 개가 이렇게 동작하고 `colorsThatFollowAnotherFollowItsThemeValueUnlessSet` 테스트가 지킨다. 새 토큰을 전부 이 방식으로 넣으면, 새 키를 모르는 기존 테마는 지금과 똑같이 그려지고 키는 늘기만 한다.
- **널리 쓰이는 구조다.** VS Code는 기본 색을 "부품이 따로 정하지 않았을 때만 쓰는 색"으로 정의하고(`foreground`, `focusBorder`의 설명), 입력란에 `input.background`, `input.foreground`, `input.border`, `input.placeholderForeground`를 따로 둔다([Theme Color](https://code.visualstudio.com/api/references/theme-color)). Material은 부품 토큰이 시스템 토큰을 가리키고, 채움색과 그 위 글자색을 한 쌍으로 둔다([Material theming](https://material-web.dev/theming/material-theming/)). AppKit도 강조색, 링크색, 선택 배경색, 포커스 링 색을 따로 둔다([UI element colors](https://developer.apple.com/documentation/appkit/ui-element-colors)).
- **이름을 고칠 수 있는 것은 지금까지다.** 테마 커밋은 `origin/main`보다 앞선 로컬 커밋이고 최신 태그 `0.22.0`에 없다. 키는 배포되는 순간 계약이 된다.

쪼개기만으로 풀리지 않는 한계가 넷 있다(12.4). 조사하다가 1단계의 결함도 찾았다(12.5). 그중 둘은 쪼개기를 하든 안 하든 고쳐야 한다.

### 12.2 측정

`Picky/` 아래 Swift 파일에서 `DS.Colors`, `DS.GroupAccent`, `DS.Syntax`, `PickyHubTheme.Colors`의 속성 참조를 줄 단위로 셌다. 주석 줄과 두 정의 파일은 뺐고, 별칭(`PickyHubTheme.Colors.danger` 등)은 가리키는 토큰으로 합쳤다. 1절의 3,293곳은 `71a73ba9c`에서 다른 방법으로 센 값이라 조금 다르다.

- 테마 토큰 참조는 3,284곳이다.
- 상위 10개 토큰이 66.7%를 차지한다. 일반 글자색 7개(`textPrimary`, `textBody`, `textSecondary`, `textTertiary`, `hub.text*` 셋)가 49%다.
- 참조가 100곳 이상인 토큰은 11개, 5곳 이하인 토큰은 30개다(독 그룹색 7, 코드 색 7, `diff*` 4 등). 뒤쪽은 이미 한 가지 일만 한다.

| 토큰 | 참조 | 파일 | 같이 바뀌는 것 |
| --- | --- | --- | --- |
| `hub.textTertiary` | 346 | 73 | Hub의 조용한 글자 전부 |
| `textSecondary` | 283 | 95 | 독·대화의 보조 글자, 아이콘 색, Hub 설정의 설명 |
| `textTertiary` | 266 | 82 | 시각, 구역 이름, 꺼진 아이콘 |
| `hub.textPrimary`, `hub.textSecondary` | 262, 260 | 79, 82 | Hub 제목과 설명 |
| `textPrimary` | 177 | 76 | 제목, 본문, 독의 손잡이 채움 |
| `destructiveText` | 176 | 81 | 독의 오류 글자와 Hub의 위험 글자(별칭 48곳) |
| `hub.action` | 171 | 60 | Hub 버튼 채움, 링크, 선택 테두리, 차트, 캘린더 일정, 입력 커서 |
| `accentText` | 138 | 62 | 링크, 켜진 아이콘과 탭, 끌어 놓기 테두리, 독의 `queued` 상태, 마스코트 색 |
| `borderSubtle` | 110 | 61 | 카드 테두리, 구분선, 입력란 테두리, 말풍선 테두리 |
| `surface2` | 87 | 59 | 쉬는 입력창, 코드 블록, 질문 카드, 드롭다운, 독 행의 hover, 리뷰 창 |
| `accentSubtle` | 40 | 27 | 내 말풍선, 독의 선택한 행, 질문의 선택한 답, 끌어 놓기 대상 |

`DS.Colors`의 표면, 테두리, 강조, 상태, 글자 토큰 참조 1,728곳을 부품(파일 묶음)별로 나눈 것이다. 쪼갤 때 고칠 호출부의 크기를 가늠하는 데 쓴다.

| 부품 | 표면 | 테두리 | 강조 | 상태 | 글자 | 합계 |
| --- | --- | --- | --- | --- | --- | --- |
| 팝오버(되감기, 예약 시각, PR, 자동완성) | 21 | 14 | 27 | 34 | 102 | 198 |
| 독 | 27 | 11 | 32 | 39 | 69 | 178 |
| 리뷰 창 | 33 | 11 | 26 | 17 | 75 | 162 |
| Hub 설정(독 토큰으로 그리는 부분) | 7 | 7 | 30 | 34 | 56 | 134 |
| 도구·상태 말풍선 | 13 | 9 | 7 | 36 | 57 | 122 |
| 대화 카드 머리와 맥락 줄 | 13 | 1 | 17 | 29 | 31 | 91 |
| 회의 카드 | 8 | 5 | 15 | 13 | 38 | 79 |
| 도구 기록 | 9 | 1 | 8 | 14 | 45 | 77 |
| 질문·승인 카드 | 11 | 10 | 19 | 4 | 26 | 70 |
| 보고서 | 13 | 11 | 7 | 2 | 36 | 69 |
| 입력창 | 10 | 7 | 16 | 9 | 26 | 68 |
| 빠른 입력 | 15 | 6 | 12 | 8 | 22 | 63 |
| 마크다운·코드 블록 | 9 | 8 | 1 | 0 | 12 | 30 |
| 에이전트 말풍선, 내 말풍선 | 5 | 3 | 4 | 6 | 12 | 30 |
| 그 밖 | 50 | 28 | 40 | 106 | 133 | 357 |
| 합계 | 244 | 132 | 261 | 351 | 740 | 1,728 |

### 12.3 묶임의 종류

1. **한 토큰이 여러 부품의 바탕이다.** `surface2`와 `accentSubtle`이 그렇다(위 표). 내 말풍선 색만 바꾸려 하면 독의 선택한 행과 질문의 선택한 답이 같이 바뀐다.
2. **한 토큰이 여러 역할을 한다.** `accentText`는 링크이면서 켜진 아이콘이고 끌어 놓기 테두리다. `hub.action`은 같은 줄의 수식어로 나누면 글자·아이콘 77곳, 채움 25곳, 테두리 21곳, 그 밖 48곳(차트 계열, 캘린더 일정, 진행 중 상태)이다. Hub의 버튼 색을 바꾸면 링크와 차트가 같이 바뀐다.
3. **창을 넘어 묶여 있다.** Hub 화면 안에 독 토큰 직접 참조가 157곳 있고 그중 136곳이 설정이다. Hub의 드롭다운(`PickyNativeMenuPicker`)은 독의 `surface2`~`surface4`로 그린다. Hub의 위험·경고 글자는 독의 `destructiveText`, `warningText` 별칭이다(90곳). 반대로 Hub 토큰이 Hub 밖에서 64곳 쓰인다(사용량 화면 40곳). 그래서 독만 바꾸는 테마가 Hub 설정을 바꾸고, 두 창이 같이 쓰는 빨강·주황 글자 때문에 독과 Hub의 밝기를 다르게 잡기 어렵다. 라이트 외관에서 독을 남색(`surface4` `#33415C`)으로 바꾼 테마는 9건으로 거절됐다. `destructiveText`가 남색 독과 흰 Hub 양쪽에서 3:1을 넘으려면 상대 휘도가 0.258에서 0.264 사이여야 한다(직접 계산). 사실상 색 하나다.
4. **호출부가 색을 다시 만든다.** 토큰에 `.opacity()`나 `withAlphaComponent`를 곱해 쓰는 참조가 215곳이다(`borderSubtle` 41, `surface2` 34, `surface1` 20, `accentText` 17, `hub.action` 17, `accentSubtle` 14). 입력창은 입력 중일 때 라이트에서 `surface1`, 다크에서 `surface3`을 고른다. 테마가 준 색과 화면에 그려지는 색이 다르고, 어느 토큰이 어느 외관에서 쓰이는지는 코드를 봐야 안다.
5. **상태 색이 흩어져 있다.** "진행 중"을 색으로 바꾸는 switch가 10곳이 넘는다(독, 대화 카드, 도구 기록, PR, 서브에이전트, Hub 카드 등). 피클의 상태 색은 독, 대화 카드, Hub 카드가 각자 정한다. `running`은 독에서 고정 파랑(`overlayCursorBlue`, 테마 밖), 카드 테두리에서 `info`, Hub 카드에서 `hub.action`이다. `queued`는 독에서 `accentText`, 카드에서 `textTertiary`다.

### 12.4 한계

1. **바탕만 쪼개면 같은 밝기 계열 안에서만 자유롭다.** 글자색을 여러 부품이 같이 쓰므로, 새 바탕은 그 위에 올 수 있는 글자색 전부와 대비를 통과해야 한다. 내 말풍선을 진한 파랑에 흰 글자로 하려면 그 말풍선의 글자색도 같이 쪼개야 한다. 글자까지 쪼개는 비용은 부품마다 다르다. 입력창은 싸다(글자 뷰 하나). 말풍선은 내 말풍선과 에이전트 말풍선이 마크다운 렌더러를 같이 쓰므로(`PickyMarkdownInlineTextView`의 색 네 개) 렌더러가 색 묶음을 인자로 받아야 한다.
2. **키는 배포 뒤에 지울 수 없다.** 화면 개편으로 부품이 사라지면 죽은 키가 남는다. 지금도 둘 있다(12.5). 호출부마다 키를 만들지 않고 이름이 있는 부품에만 만든다.
3. **검사가 곱으로 늘고, 지금 검사는 이미 손으로 고른 목록이다.** 7.1절은 "글자색 전부 × 표면 전부"라고 적었지만 실제로는 어느 토큰이 글자이고 어느 토큰이 표면인지를 손으로 골랐다. 코드 색 7개(`syntax.*`)는 리뷰 창의 글자인데 목록에 없다. 글자가 올라가는 `diff*` 배경 4개, `hub.dangerTint`(위험 버튼의 hover), `hub.successBackground`(성공 배지)는 표면 목록에 없다. 토큰이 늘수록 이런 누락이 늘어난다. 토큰마다 종류를 표에 적고 검사가 그 표에서 나와야 한다.
4. **토큰이 아닌 색은 쪼개도 그대로다.** 입력창에 치는 글자, 말풍선의 링크, 독의 진행 중 색, 9절의 149곳이 그렇다. 먼저 토큰이 돼야 한다.

### 12.5 조사하다 찾은 1단계의 결함

> 아래 결함은 12.10에서 고쳤다. 입력 글자, 말풍선 링크, 시스템 색 글자, 설명과 다른 토큰은 1단계(`26d7009b1`), Hub가 독 토큰으로 그리던 것은 2단계다. 표의 줄 번호는 조사 당시 기록이라 그대로 둔다.

임시 테스트 하나로 실제 `PickyThemeValidator`와 생산 뷰를 돌려 확인했다(커밋하지 않음). 쓴 테마는 라이트 외관에서 독을 거의 검게(`surface1` `#0B0D10`) 하고 글자를 밝게 바꾸며 Hub는 건드리지 않는다. 검증기는 이 테마를 통과시켰다(낮은 대비 경고 14건).

| 결함 | 근거 |
| --- | --- |
| **입력창에 치는 글자가 테마 밖이다.** 두 입력창이 시스템 색 `labelColor`로 그린다(`PickyConversationComposerView.swift:551`, `PickyHubConversationComposer.swift:40`). 테마로 바꿀 수 없고 검사도 보지 못한다. | 실측 값은 라이트 `#000000D8`, 다크 `#FFFFFFD8`. 글자 토큰을 전부 자홍색으로 바꾼 테마에서 입력창 렌더가 기본 모습과 바이트까지 같았다. 위 테마에서 입력 글자의 대비는 1.07이고 렌더에서 글자가 보이지 않았다. 색 문자열 하나로 두 외관을 같이 칠하는 테마도 한쪽 외관에서 같은 일이 생긴다(바탕은 테마 색, 글자는 그 외관의 시스템 색). 이 경우는 실행해 보지 않았다. |
| **Hub 설정이 독 토큰으로 그린다.** 검사는 Hub 표면 위의 독 토큰 중 `destructiveText`, `warningText`만 본다. | 위 테마에서 Hub 표면 위 대비: `textPrimary` 1.06, `textSecondary` 1.42, `successText` 1.46, `accentText` 1.73. 생산 설정 화면 렌더에서 음성 인식 안내 상자가 검은 판이 되고 제목이 사라졌고, 꺼진 드롭다운의 글자가 사라졌고, 드롭다운이 전부 검은 상자가 됐다. |
| **말풍선의 링크가 테마 밖이다.** `PickyMarkdownInlineTextView`는 링크에 `accentText`를 주지만 `linkTextAttributes`를 정하지 않는다. 링크 속성은 임시 속성으로 덧씌워진다([NSTextView.linkTextAttributes](https://developer.apple.com/documentation/appkit/nstextview/linktextattributes)). 기본값은 문서에 적혀 있지 않다. | 기본 모습, 위 테마, 자홍색 테마에서 링크 글자의 픽셀이 같은 색(`#094FD1`)이었다. 보고서 쪽(`PickyReadingText.swift:92`)은 속성을 정해서 `accentText`를 따른다. |
| **시스템 색으로 그리는 글자가 더 있다(구현 중에 찾음).** 글자 토큰을 전부 자홍색으로 바꾼 테마로 갤러리 1,066장을 렌더하고 자홍색이 아닌 글자를 찾았다. | 모델 범위 팝오버의 글자 전부, Hub 캘린더의 날짜 머리글, 회의 카드와 보관함 검색란의 안내 글자, PR 팝오버와 도구 기록의 메뉴 라벨·화살표, 예약 시각 팝오버의 시스템 버튼. 색을 주지 않은 SwiftUI 글자와 시스템이 그리는 컨트롤이다. 7.1절의 "시스템이 칠하는 글자" 규칙으로 읽을 수 없게 되는 테마를 거절한다. |
| **설명과 다른 토큰이 둘 있다.** `background`는 독의 안 읽음 배지 테두리 한 곳에만 쓰이고, `hub.brand`는 쓰이는 곳이 없다. | `picky ui-theme-tokens`는 각각 "Deepest background: card canvas and window fills", "Brand mark color in the Hub"라고 알려 준다. Hub 로고는 이미지 슬롯(`logo.hub`)이다. |

7.2절에 적었던 "설정 화면은 어떤 테마에서도 읽을 수 있다"는 틀렸고, 고쳤다. 되돌리기 행과 확인창은 Hub 토큰과 `destructiveText`만 쓴다. 위 테마의 설정 화면 렌더에서 되돌리기 행은 읽혔다. 확인창은 렌더하지 않았다.

### 12.6 안 비교

| | A. 많이 묶인 곳에만 토큰 추가 | B. 부품 표를 두고 부품 단위로 이전 | C. 팔레트를 환경으로 넘김 |
| --- | --- | --- | --- |
| 내용 | 지금 표에 따라가는 토큰 20~25개를 더하고 해당 호출부만 바꾼다 | 토큰마다 종류(표면, 글자, 테두리, 채움)와 부품을 표에 적고, 부품마다 "이 표면 위에 오는 글자"를 선언한다. 접근자, 대비 검사, CLI 목록, 테스트가 같은 표에서 나온다. 부품 하나씩 옮긴다 | `DS.Colors.x` 정적 접근을 버리고 뷰가 환경에서 팔레트를 읽는다. 영역마다 팔레트를 덮어쓴다 |
| 호출부 | 150~250곳(추정) | 처음 묶음은 A와 비슷하고, 끝까지 가면 1,000곳 이상(추정) | 3,284곳 전부와 AppKit 뷰 |
| 얻는 것 | 눈에 띄는 묶임이 풀린다 | A에 더해 바탕과 글자를 한 쌍으로 쪼갤 수 있고, 창 간 묶임이 풀리고, 검사 누락이 구조로 줄어든다 | 공유 부품이 놓인 자리의 색을 저절로 따른다 |
| 약점 | 키가 기준 없이 늘고 검사 목록을 계속 손으로 맞춘다. 12.4의 3번과 같은 누락이 다시 생긴다 | 표 설계가 먼저다. 옮기는 동안 쪼갠 부품과 아닌 부품이 섞인다(따라가기 덕에 겉모습은 같다) | 범위가 너무 크다. 모든 화면과 타이핑 성능 계약을 다시 검증해야 한다 |

유지보수 기준으로는 B가 낫다. A는 가장 적게 고치는 안이다. C는 하지 않는다.

B가 표에 더할 것:

- 따라가기의 연쇄(부품 → 역할 → 기본)와 순환 금지. Design Tokens 형식도 같은 규칙이다(별칭은 다른 별칭을 가리킬 수 있고 끝까지 따라가야 하며, 순환은 오류다. [Format Module 2025.10](https://www.designtokens.org/tr/drafts/format/) 7.2절). 지금 해석기는 한 단계만 따라간다.
- 외관별로 다른 기준(입력창: 라이트 `surface1`, 다크 `surface3`).
- 호출부의 불투명도를 표로 옮김. 테마가 준 색이 그대로 그려지고, AppKit 쪽에서 불투명도를 곱하며 굳던 색이 줄어든다.
- 공유 렌더러(마크다운, 드롭다운)는 색 묶음을 인자나 환경 값으로 받는다. 이 둘만 그렇게 하고 나머지는 정적 접근을 유지한다.

처음 묶음의 후보다. 이름은 제안이다.

| 부품 | 토큰 | 지금 그리는 값 |
| --- | --- | --- |
| 입력창 | `composer.background`, `composer.backgroundIdle` | 입력 중: 라이트 `surface1`, 다크 `surface3`. 쉴 때: `surface2` 55% |
| | `composer.border`, `composer.borderFocused` | `borderSubtle`, `borderStrong` |
| | `composer.text`, `composer.placeholder` | 시스템 색(테마 밖), `textTertiary` |
| 내 말풍선 | `bubble.user.background`, `bubble.user.text` | `accentSubtle` 95%, 공유 렌더러의 `textPrimary` |
| 에이전트 말풍선 | `bubble.agent.background`, `bubble.agent.border` | `surface3` 84%, `borderSubtle` 72% |
| 코드 블록 | `codeBlock.background`, `codeBlock.border`, `codeBlock.header` | `surface2`, `borderSubtle`, `surface3` 55% |
| 링크 | `link` | 말풍선: 시스템 색(테마 밖). 보고서: `accentText` |
| 독 행 | `dock.row.hover`, `dock.row.selected`, `dock.row.dragging` | `surface2`, `accentSubtle`, `surface3` |
| 대화 카드 | `card.background` | `surface1` 95% |
| 피클 상태 | `status.running` 등 | 독: 고정 파랑(테마 밖). 카드: `info`. Hub: `hub.action` |
| Hub | `hub.sidebar.background`, `hub.card.background` | 둘 다 `hub.surface` |
| | `hub.link`, `hub.button.background` | 둘 다 `hub.action` |
| | `hub.danger`, `hub.warning` | 독의 `destructiveText`, `warningText` |

질문·승인 카드는 쪼개지 않는다. 가려지면 안 되는 자리이고(7.4절), 쪼갤수록 검사에서 빠지는 조합이 생긴다.

### 12.7 추천 순서

1. 표를 넓히고(연쇄, 외관별 기준, 종류, 부품 선언, 검사 생성, `ui-theme-tokens`에 따라가는 기준 표시) 입력창을 옮긴다. 입력 글자와 링크를 토큰으로 만들고 죽은 키 둘을 정리한다. 12.5의 첫째, 셋째, 넷째가 여기서 닫힌다.
2. Hub 설정에서 독 토큰을 걷어내고 `hub.danger`, `hub.warning`을 나눈다. 독과 Hub가 서로 독립이 되고 12.5의 둘째가 닫힌다.
3. 내 말풍선, 에이전트 말풍선, 코드 블록.
4. 독 행과 배지, 대화 카드, 피클 상태 색(독·카드·Hub가 한 곳에서 읽게).
5. Hub의 사이드바와 카드, 버튼과 링크.
6. 나머지(팝오버, 알림, 빠른 입력, 리뷰 창, 도구 기록, 회의 카드). 필요가 생길 때 한다.

2번을 미룬다면 그때까지는 Hub 표면 위의 독 글자 토큰과 독 표면 위의 Hub 글자 토큰을 검사에 넣어 거절해야 한다. 그러면 독과 Hub의 밝기가 다른 테마는 전부 거절된다.

### 12.8 사람 없이 검증하기

6절의 게이트에 더한다. 렌더 비교는 `scripts/theme-gallery/`가 한다.

```bash
scripts/theme-gallery/distinct-theme.py /private/tmp/probe.json   # 색마다 다른 색을 주는 탐침 테마 (바꾸기 전에 만든다)
scripts/theme-gallery/run.sh /private/tmp/before                   # 생산 갤러리 17개 스위트, PNG 1,066장, 4분 30초쯤
scripts/theme-gallery/run.sh /private/tmp/before-probe --theme /private/tmp/probe.json
# 토큰을 바꾼 뒤 같은 두 번을 after, after-probe로
scripts/theme-gallery/compare.py /private/tmp/before /private/tmp/after --diff /private/tmp/diff
```

- 테마 없는 두 렌더가 같으면 기본 모습이 그대로다. 탐침 테마의 두 렌더가 같으면, 바꾸기 전에 쓴 테마가 그대로 그려진다. 탐침 테마에서는 픽셀 색이 그 픽셀을 그린 토큰을 말해 주므로, 다른 토큰이나 다른 불투명도로 옮겨진 호출부가 색 변화로 드러난다.
- 테마는 갤러리가 쓰는 래스터라이저(`PickyRenderGalleryRasterizer`)가 환경 변수로 받아 검사 없이 적용한다. 테스트 타깃 안의 훅이라 앱에는 검사를 건너뛰는 길이 생기지 않는다.
- 같은 코드를 두 번 렌더해도 달라지는 장면이 있다(2026-11-16에 916장 중 53장: 경과 시간 표시, 일회용 코드, 입력란 높이가 2pt 다르게 자리 잡는 설정 전체 장면 하나). 비교할 때 `--ignore`로 빼고, 남은 차이는 색 변화 목록으로 판단한다.
- 갤러리에 없는 화면은 이 방법으로 보이지 않는다. 그런 호출부는 diff로 읽는다.

| 확인할 것 | 방법 |
| --- | --- |
| 옮긴 뒤에도 기본 모습이 같다 | 옮기기 전과 후에 테마 없이 같은 갤러리를 렌더해 픽셀을 비교한다. 호출부의 불투명도가 표로 옮겨지므로 토큰 값 기록(`default-palette.json`)만으로는 부족하다 |
| 쪼갠 토큰이 따로 움직인다 | 새 토큰 하나만 준 테마에서 그 부품의 픽셀은 바뀌고 형제 부품의 렌더는 기본 모습과 같다 |
| 기존 테마가 그대로다 | 기준 토큰만 준 테마에서 쪼갠 부품이 따라 바뀐다 |
| 표가 닫혀 있다 | 모든 연쇄가 고정값에서 끝나고 순환이 없다 |
| 토큰이 아닌 글자가 없다 | 글자 토큰을 전부 한 색으로 바꾼 테마로 생산 화면을 렌더했을 때 다른 색 글자가 남지 않는다. 이번에 말풍선의 링크를 이 방법으로 찾았고 입력 글자를 확인했다 |
| 읽을 수 있다 | 부품 선언에서 나온 쌍으로 대비를 잰다 |

### 12.9 정할 것 (2026-11-16 결정: B안, 작은 변화 수용)

1. **B로 갈지, A로 갈지.** 추천은 B이고 12.7의 순서대로 부품 하나씩 한다. 쪼개기를 미루더라도 12.5의 첫째와 둘째는 고쳐야 한다.
2. **기본 모습의 작은 변화를 받아들일지.** 입력 글자를 `textPrimary`에 맞추면 라이트에서 `#272727`이 `#1A1C1B`가 된다. Hub 설정의 독 토큰을 Hub 토큰으로 바꾸면 설명 글자가 `#525956`에서 `#404040`이 되는 식으로 회색이 조금 달라진다. 받아들이면 키와 장치가 적고 Hub 설정이 Hub의 다른 화면과 같은 색이 된다(추천). 한 톤도 바꾸지 않으려면 지금 값을 기본값으로 가진 토큰을 따로 둬야 하고, 입력 글자는 "테마가 `textPrimary`를 정하면 따라가고 아니면 지금 색"이라는 기본값 종류가 하나 더 필요하다.

### 12.10 구현 기록

B안으로 진행한다(2026-11-16 결정). 기본 모습의 작은 변화도 받아들이기로 했다. 단계마다 바꾸기 전과 후를 12.8절의 방법으로 비교한다. 기준 렌더는 `10f505063`에서 만들었다.

| 단계 | 한 일 | 새 토큰 | 기본 모습에서 달라진 것 | 렌더 비교 (1,013장, 흔들리는 53장 제외) |
| --- | --- | --- | --- | --- |
| 표 | 역할과 자리, 연쇄, 외관별 기준, 검사 생성(7.1절, `37bb79c31`) | 없음 | 없음. 호출부를 바꾸지 않았다 | 하지 않음. 팔레트 기록 테스트가 값을 지킨다 |
| 1 | 입력창, 입력 글자, 링크, 죽은 키 (`26d7009b1`) | `composer.background`, `composer.backgroundIdle`, `composer.border`, `composer.borderFocused`, `composer.text`, `composer.placeholder`, `link` | 피클 입력창과 Hub 대화 입력창에 치는 글자가 시스템 색에서 `textPrimary`·`hub.textPrimary`로(라이트 `#272727` → `#1A1C1B`). 말풍선의 링크가 시스템 링크색에서 `accentText`로(밑줄은 그대로). 피드백 입력란의 전송 중 글자가 `textSecondary`로 | 테마 없음: 글자를 친 입력창 장면 5장만, 글자 픽셀만 다르다. 탐침 테마: 같은 5장만 다르다 |
| 2 | Hub를 독 색에서 분리: Hub 화면의 독 토큰 188곳, 드롭다운 색 묶음, 읽기 문서 색 묶음, 넘기기 시트, 사용량 화면 | `hub.danger`, `hub.warning`, `hub.codeText` (전에 그리던 `destructiveText`, `warningText`, `codeText`의 값) | Hub 화면만. 설정의 설명·상태 글자가 Hub 회색으로(`#525956` → `#404040` 등), 드롭다운이 회색 채움에서 캔버스색에 Hub 테두리로, 권한·로그인 버튼이 `accent`(`#2563EB`)에서 Hub 버튼색(`#5284FF`)으로, 음성 인식 안내 상자와 전달 방식 선택 카드가 Hub 표면으로 | 테마 없음: Hub 장면만 달라졌다(226장, 독·대화 장면 0장). 독 색만 바꾼 두 테마(자홍, 초록)로 렌더해 비교하면 Hub 쪽 장면에서 남는 차이는 Hub 안에 뜨는 독 컴포넌트(승인 카드, 알림 카드)와 독 스타일로 일부러 그린 장면 셋뿐이다 |
| 3 | 내 말풍선, 에이전트 말풍선, 코드 블록 | `bubble.user.background`, `bubble.user.text`, `bubble.user.textStrong`, `bubble.user.textQuiet`, `bubble.user.link`, `bubble.user.code`, `bubble.agent.background`, `bubble.agent.border`, `codeBlock.background`, `codeBlock.border`, `codeBlock.text`, `codeBlock.footer` | 내 말풍선의 글머리표와 펼치기 버튼이 `textSecondary`에서 말풍선 글자색(`textBody`)으로. 갤러리에는 해당 장면이 없다 | 테마 없음: 차이 0장(흔들리는 장면 3장 제외). 탐침 테마: 대화 장면 차이 0장 |
| 4 | 독 행, 대화 카드, 피클 상태 색 | `dock.row.hover`, `dock.row.selected`, `dock.row.dragging`, `card.background`, `status.running`, `status.waiting`, `status.blocked`, `status.completed`, `status.failed` | 독에서 실행 중인 피클의 색이 테마 밖 고정 파랑(`#3380FF`)에서 `status.running`(`info`: 라이트 `#2563EB`, 다크 `#70B8FF`)으로. 카드와 대화 머리는 원래 `info`였다 | 테마 없음: 독 장면 136장과 회의 독 줄 12장, 모두 실행 중 표시의 파랑만. 탐침 테마: 같은 장면, 같은 자리 |
| 5 | Hub 사이드바, 카드, 링크, 주 버튼 | `hub.sidebar.background`, `hub.card.background`, `hub.link`, `hub.button.background` | 없음 | 테마 없음: 차이 0장. 탐침 테마: 실행마다 달라지는 장면 4장(경과 시간, 시계를 읽는 인사말)만 |
| 6 | Hub 읽기 문서의 본문 글자 (2026-12, 장문 마크다운을 피클 말풍선 리듬에 맞춤) | `hub.textBody` | Hub 대화·수신함·회의 노트의 본문 글자가 `hub.textPrimary`(`#131419`/`#F1F2F4`)에서 한 단계 부드러운 `hub.textBody`로. `hub.textBody`는 `hub.textPrimary`를 89% 불투명도로 따라가므로(기본값 `#131419E3`/`#F1F2F4E3`, `hub.canvas` 위에서 `#2C2E33`/`#D9DBDF` 근처), 이 토큰이 생기기 전에 저장된 테마도 Hub 글자색을 그대로 지킨다. 굵은 글씨와 제목은 `hub.textPrimary` 그대로. 인라인 코드가 `hub.codeText`로 칠해진다 | 하지 않음. 팔레트 기록 테스트와 실시간 다시 그리기 테스트가 새 토큰을 지킨다. 바뀐 장면은 `./scripts/render-ui-gallery.sh markdown-reading` |

2단계에서 정한 것:

- **Hub는 Hub 색만 쓴다.** `Picky/Hub` 안의 뷰가 `DS.Colors`(독의 색)를 쓰면 아키텍처 가드가 막는다. Hub 밖에서 쓰이는 두 파일(빠른 입력의 대화 행, 독립 패널의 입력란 테두리)은 이유를 적은 예외 목록에 있다.
- **두 창에 같이 놓이는 컴포넌트는 놓인 창의 색을 쓴다.** 드롭다운은 환경 값(`pickySubtleMenuPalette`)으로, 읽기 문서는 스타일의 색 묶음(`PickyReadingStyle.Chrome`)으로, 회의 넘기기 시트는 이미 있던 표시 방식(`hosting`)으로 고른다. Hub 루트와 Hub의 드롭다운 래퍼가 Hub 색을 고른다.
- `destructiveText`와 `warningText`는 이제 독의 글자색이다. Hub 자리 검사에서 빠졌고, Hub의 위험·경고 글자는 `hub.danger`, `hub.warning`이 맡는다. 그래서 독과 Hub의 밝기를 따로 정할 수 있다.
- 검증: Hub 페이지 14개를 Hub 루트로 그려, 독 색만 다른 두 테마에서 픽셀이 하나도 다르지 않은지 본다(`hubPageIsDrawnWithHubColorsOnly`). Hub 설정의 한 뷰를 독 토큰으로 되돌리는 변이를 넣으면 이 테스트가 설정 페이지에서 실패한다.

3단계에서 정한 것:

- 말풍선 글자는 공유 렌더러(`PickyMarkdownInlineTextView`)가 그린다. 렌더러가 글자색 묶음(`Voice`: 일반, 사용자)을 받고 캐시 키에 넣는다. 내 말풍선만 사용자 묶음을 쓴다. 그래서 내 말풍선을 진한 바탕에 밝은 글자로 하고 에이전트 말풍선은 그대로 둘 수 있다. 내 말풍선의 글자와 바탕은 자기 자리(`userBubble`)에서 검사된다.
- 에이전트 말풍선의 글자는 일반 글자색 그대로다. 바탕과 테두리만 쪼갰다.
- 코드 블록은 말풍선(AppKit, SwiftUI)과 보고서(독 쪽 읽기 문서)가 같은 네 색을 쓴다. Hub의 읽기 문서는 2단계의 Hub 색을 쓴다.
- 질문·승인 카드는 계획대로 쪼개지 않았다.

4단계에서 정한 것:

- 피클 상태 색은 독(`PickyDockPickleStatusVisual`), 대화 카드 테두리, 대화 머리 배지가 같은 다섯 색을 읽는다. 대기열과 취소의 회색은 자리마다 다르던 대로 둔다. Hub의 피클 카드는 Hub 색을 쓴다(2단계).
- 상태 다섯 색은 서로 비슷해지면 보고하는 묶음에 넣었다.

1단계에서 같이 한 일:

- `hub.brand`는 쓰이는 곳이 없었다. 테마가 template 이미지로 Hub 워드마크나 대시보드 심볼을 바꾸면 그 이미지를 이 색으로 칠한다(전에는 시스템 글자색으로 칠해졌다). Picky의 기본 로고는 자기 색을 유지하므로 기본 모습은 같다.
- `background`는 키를 두고 설명을 사실대로 고쳤다. 디자인 문서의 캔버스 색이지만 지금은 독의 안 읽음 배지 테두리만 그린다.
- 말풍선의 글자 뷰는 링크에 색을 덧씌우지 않는다. 밑줄과 커서만 더하고 색은 글자에 준 값을 쓴다. 보고서 쪽도 같은 방식으로 맞췄다.
- 리뷰 창의 "보내기" 버튼과 빠른 입력의 개수 배지는 강조 채움 위에 흰색을 고정으로 썼다. `textOnAccent`로 바꿨다(기본값이 흰색이라 모습은 같다).
- 가드: `Picky/` 안에서 시스템 글자색(`.labelColor`, `.secondaryLabelColor`, `NSColor.textColor` 등)을 쓰면 아키텍처 가드가 막는다. 입력 글자가 테마 밖에 있던 원인이다.
- 테스트: 입력 글자와 말풍선 링크가 자기 토큰을 그리고, 키를 주지 않으면 `textPrimary`와 `accentText`를 따라가는지를 올려 둔 뷰의 픽셀로 본다. 링크 속성을 되돌리는 변이를 넣으면 링크 테스트가 실패한다.

