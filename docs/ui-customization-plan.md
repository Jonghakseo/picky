# Picky UI 커스터마이징 기획서

- 버전: 1.0
- 작성일: 2026-11-15 (KST)
- 상태: 1단계(색 테마)와 이미지 슬롯 구현. 2단계 이후는 사용자가 요청할 때 시작한다.
- 코드 조사 기준: Picky `71a73ba9c`
- 계기: "t3code처럼 Picky 구성요소 전체를 커스터마이징하게 하고, `picky-ui-customise` 스킬로 Picky가 스스로 UI를 바꿔 앱 재실행 없이 바로 반영하고 싶다. 이 계획을 검토하고, 사용자 개입 없이 동작 검증까지 할 수 있게 해 달라"는 요청(2026-11-15).

이 문서는 검토 결론, 1단계 구현, 사람이 보지 않아도 되는 검증 방법, 남은 단계를 기록한다. 앱 재실행, 배포, push는 범위가 아니다.

## 1. 검토 결론

계획은 성립한다. 다만 "t3code처럼"과 "전체"는 그대로 옮겨지지 않는다.

- **t3code가 실제로 여는 것은 색 역할과 CSS 한 덩어리다.** 컴포넌트를 갈아 끼우는 기능이 아니다(2절). 웹 앱이라 CSS를 실행 중에 끼워 넣으면 레이아웃까지 바뀐다.
- **Picky는 SwiftUI/AppKit 네이티브 앱이라 CSS에 해당하는 실행 중 스타일 언어가 없다.** 바꿀 수 있는 값은 Picky가 이름을 붙여 내놓은 것뿐이다. 그래서 "전체 커스터마이징"은 한 번에 되는 일이 아니고, 내놓는 값의 종류를 단계로 넓혀 가는 일이다(8절).
- **재실행 없는 반영은 된다.** 색 토큰을 `@Observable` 저장소에서 읽게 하면 SwiftUI가 그 값을 읽은 뷰만 다시 그린다. 뷰를 다시 만들지 않으므로 입력 중이던 글과 스크롤 위치가 남는다(3절, 실측).
- **임의 코드로 UI를 바꾸는 길은 닫는다.** 에이전트가 컴파일한 Swift를 실행 중인 앱에 넣으려면 library validation을 꺼야 하고, 그 앱은 Keychain과 화면 기록 권한을 쥐고 있다(7.3절).
- **사람 없이 검증할 수 있다.** 테마가 화면에 닿았는지는 픽셀로, 기본 모습이 그대로인지는 테마 도입 전 코드에서 기록한 팔레트로 판정한다(6절).

1단계는 색이며, 후속 요청으로 이미지 슬롯 12개를 추가했다. 색 참조 3,442곳 중 3,293곳(95.7%)이 이미 `DS.Colors`와 `PickyHubTheme.Colors` 토큰을 거치고 있어서, 토큰 69개를 열면 독, 대화, 리뷰 창, Hub의 색 대부분이 따라온다.

## 2. t3code가 실제로 하는 것

1차 자료는 t3code 저장소의 [`docs/user/appearance.md`](https://github.com/pingdotgg/t3code/blob/main/docs/user/appearance.md)와 [PR #35247](https://github.com/pingdotgg/t3code/pull/35247)이다. 2026-11-14 nightly(`v0.1.10-nightly.20261114.4669`)에만 들어 있다.

| 항목 | t3code |
| --- | --- |
| 테마 | 색 역할 팔레트(JSON). `canvas`와 `accent`만 주면 나머지는 만들어 준다. |
| 색으로 안 되는 변경 | 테마에 붙는 Custom CSS 문자열. 앱 스타일 뒤에 적용된다. |
| 에이전트 | 도구 두 개. 하나는 기존 테마와 스타일 가이드를 읽고, 하나는 테마(색과 CSS)를 게시해 연결된 클라이언트를 그 테마로 바꾼다. |
| 안정적인 선택자 | 클래스 이름은 릴리즈마다 바뀌므로 `data-slot` 같은 `data-` 속성을 겨냥하라고 안내한다. |
| 유출 방지 | CSS의 `@import`, `image-set()`, `url()`(data 주소 제외)은 무시한다. |
| 되돌리기 | `t3 theme set <내장 테마>` 또는 단축키. |
| 업데이트로 깨질 때 | 공식 답은 "에이전트에게 고쳐 달라고 하라"다. |

Picky가 가져올 것은 다섯 가지다. 색 역할을 이름으로 내놓는다, 에이전트는 읽기와 적용 두 동작으로 일한다, 이름은 릴리즈 사이에 바뀌지 않는 계약이다, 테마는 코드가 아니라 데이터다, 언제든 한 번에 되돌릴 수 있다.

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

커서 표정 4개는 `cursor.normal`, 피클 상태 3개는 `pickle`로 대체된다. 테마에 둘 다 없으면 번들 그림을 쓴다. Hub는 `logo.hub`, `logo.hubSymbol`이다. 파일은 PNG/JPEG/HEIC/TIFF/GIF/PDF/SVG, 최대 4 MB이며 NSImage로 읽혀야 한다. 상대 경로는 CLI가 테마 파일의 폴더 기준으로 풀고, 표준 입력이면 cwd를 쓴다. `~/`도 지원한다.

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
- `Picky/Theme/PickyThemeImageLibrary.swift`: 적용 전 검사와 `<app support>/ThemeImages/<sha256>.<ext>` 복사. 저장 문서는 복사본의 절대 경로를 쓴다. 적용·초기화 뒤 미참조 파일을 지운다.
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
| 2. 테마 규칙 | `PickyThemeTests` 나머지 | 모르는 이름과 잘못된 색은 전부 거절되고 문제마다 경로가 나온다. 읽을 수 없는 본문 글자는 거절된다. 따라가는 색은 기준 색을 따른다. 저장된 테마는 읽을 수 있는 만큼 그려진다. |
| 3. 화면 반영 | `PickyThemeLiveRenderTests` | 접근자 69개가 각자의 테마 색을 그린다(토큰마다 다른 색을 준 테마로 엇갈림을 잡는다). 올려 둔 Hub 전체 화면이 다시 만들어지지 않고 새 색으로 바뀌고, 옛 색 픽셀이 0개가 되고, 되돌리면 픽셀이 완전히 같아진다. AppKit 뷰 객체가 그대로다. |
| 4. 적용 경로 | `PickySettingsControlHandlerTests`, `agentd` `ui-theme-cli.test.ts`, `picky-runtime-contract.test.ts` | `ui.theme`을 쓰면 저장되고, 그려지고, 바뀐 색이 답으로 돌아온다. 거절된 테마는 저장도 적용도 되지 않는다. CLI가 파일을 보내고 결과를 사람이 읽는 줄로 찍는다. |
| 5. 가드 | `node scripts/check-architecture-rules.js` | 테마 색의 정적 캡처가 없다. |

3번의 테스트는 공유 저장소를 바꾼다. 메인 액터에서 `apply`와 되돌리는 `apply(nil)` 사이에 `await`와 런 루프 회전이 없어서, 같은 프로세스의 다른 테스트가 테마 색으로 그리는 일이 없다. 이 조건을 깨면 다른 스위트가 흔들린다.

게이트가 실패를 잡는지도 확인했다.

- 가드: `deliveredColor`를 `static let`으로 되돌리자 오류가 8건으로 늘었다.
- 3번: 첫 실행에서 Hub의 옛 색 픽셀 0개 조건은 통과했고, 새 색 픽셀 수가 옛 색 픽셀 수와 정확히 같아야 한다는 조건은 0.003~11% 차이로 실패했다. 안티에일리어싱 경계가 우연히 정확한 색에 떨어지는 픽셀 때문이라 면은 1% 안, 글자는 절반 이상으로 고쳤다.

이미지 검증은 `PickyThemeImageLibraryTests`와 같은 렌더 스위트에 있다. PNG fixture를 다시 읽어 불투명·투명 픽셀을 확인한 뒤 사용한다. 슬롯 12개 모두 기본 그림이 빈 화면이 아님을 확인하고 이전 그리기와 픽셀을 비교한다. 같은 뷰에서 original·template·대체 슬롯·초기화를 확인한다. 상속 foreground와 original 이미지의 실루엣도 별도로 검사한다. SVG 디코드, 복사·정리, 잘못된 파일의 전체 거절, CLI 경로 해석과 이미지 보고도 검증한다.

### 6.1 이 게이트가 증명하지 않는 것

- **화면에 떠 있는 창의 AppKit 무효화.** 오프스크린 `cacheDisplay`는 모든 뷰를 강제로 다시 그린다. `needsDisplay`를 빠뜨려도 통과한다. 보이지 않는 창의 레이어 트리를 읽는 방식도 같았다(스파이크로 확인). 떠 있는 창에서 확인하려면 격리 VM의 UI 게이트에 계약을 하나 더해야 한다. 릴리즈 게이트에 항목이 늘어나는 일이라 사용자 결정을 기다린다(9절).
- **CLI에서 실제 앱까지의 왕복.** 데몬 쪽과 앱 쪽을 따로 검증했다. 실제 Host를 띄운 한 번의 왕복은 없다.
- **취향.** 테마가 보기 좋은지는 판정하지 않는다. 읽을 수 있는지만 숫자로 본다.

### 6.2 에이전트가 실행 중에 스스로 확인하는 것

`picky ui-theme-apply`의 답이 검증이다. 앱이 저장과 적용을 끝낸 뒤 직접 만든다.

```text
Applied "Paper": 6 of 69 colors changed. Open windows repainted; no restart needed.
Hard to read (applied anyway):
  textSecondary on surface1, dark: contrast 3.91 (recommended 4.5)
Changed in part: accent changed while accentHover, accentText, accentSubtle keep Picky's colors.
Undo: picky ui-theme-reset
```

## 7. 안전장치

### 7.1 읽을 수 없는 테마

에이전트가 사람 없이 적용하므로, 화면을 못 쓰게 만드는 테마는 앱이 거절한다. 기준은 WCAG 2.2의 대비 비율이다([1.4.3 Contrast (Minimum)](https://www.w3.org/TR/WCAG22/#contrast-minimum): 일반 글자 4.5:1, 큰 글자 3:1).

- **3 미만이면 거절**: `textPrimary`, `textBody`가 `background`, `surface1`, `surface2` 위에 놓일 때, `hub.textPrimary`가 `hub.canvas`, `hub.surface` 위에 놓일 때.
- **권장값 미만이면 적용하고 보고**: 보조 글자, 링크, 상태 글자, 채움 위의 글자 등 13쌍.

채움 위의 글자에는 거절 기준을 두지 않았다. Picky 자신의 Hub 버튼 글자가 다크에서 2.78이라, 기준을 두면 기본값이 거절된다.

테마가 건드린 쌍만 본다. Picky의 기본값은 테마를 만든 쪽이 고칠 수 없다.

### 7.2 되돌리기

`picky ui-theme-reset`, 또는 Picky에게 되돌려 달라고 말한다. 본문 글자의 최소 대비가 보장되므로 입력창과 Hub는 읽을 수 있는 상태로 남는다.

메뉴 막대에서 되돌리는 항목은 아직 없다. 9절.

### 7.3 닫아 둔 길

- **Swift 코드 주입.** hardened runtime은 Apple이나 같은 Team ID가 서명한 라이브러리만 올린다. 끄려면 `com.apple.security.cs.disable-library-validation`이 필요하고, Apple은 이 권한을 켠 앱에 Gatekeeper가 추가 검사를 한다고 적는다([문서](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.cs.disable-library-validation)). 그 앱이 Vault 값과 화면·접근성 권한을 갖고 있다.
- **테마 안의 URL과 스크립트.** 원격 URL 다운로드나 코드 실행은 하지 않는다. 로컬 이미지 파일 경로는 검사 후 복사하는 입력으로만 받는다. 모르는 필드는 거절한다.

### 7.4 아직 없는 보호

승인 카드(Vault, 질문)의 색도 테마를 따른다. 지금은 색만 바뀌므로 내용이 가려지지 않지만, 3단계에서 요소를 숨기거나 크기를 바꾸게 되면 승인 화면은 테마 밖에 둬야 한다. 3단계의 선행 조건이다.

## 8. 단계

| 단계 | 여는 것 | 상태 | 어려운 점 |
| --- | --- | --- | --- |
| 1 | 색 69개, 이미지 슬롯 12개 | 구현 | 이미지 파일은 앱 보관소로 복사 |
| 2 | 글꼴(패밀리, 굵기 단계), 모서리 반경 | 미착수 | `PickyHUDTypography` 638곳과 Hub 타이포그래피는 한곳에 모여 있다. 반경은 클립과 히트 영역에 쓰인다. |
| 3 | 컴포넌트 슬롯: 말풍선, 독 행, 카드 같은 이름 붙은 요소의 배경, 테두리, 패딩, 숨김 | 미착수 | t3code의 `data-slot`에 해당한다. 컴포넌트마다 손이 간다. 승인 화면 보호가 먼저다. |
| 4 | 간격과 밀도 | 미착수 | `DS.Spacing` 996곳이 패널 배치, 독 길이 계산, 잉크 통과 영역 같은 뷰 밖 기하 계산에 쓰인다. 실행 중에 바꾸면 그 계약이 깨진다. 프리셋 몇 개로 여는 편이 맞다. |
| 5 | 임의 화면 | 보류 | 네이티브로는 안 한다. 필요하면 Hub 안의 격리된 WebView 표면으로 한다. Hub 웹 전환 기획과 같이 본다. |

각 단계는 6절과 같은 꼴의 게이트를 먼저 만들고 시작한다. 새 토큰 종류마다 "테마가 없으면 이전과 같다"는 기록과 "바꾸면 화면에 닿는다"는 픽셀 검사가 있어야 한다.

## 9. 알려진 한계와 결정이 필요한 것

한계:

- 색과 이미지 슬롯만 바뀐다. 글꼴, 크기, 간격, 반경, 배치는 그대로다.
- 테마 밖의 색: 터미널(SwiftTerm 자체 팔레트), 화면 위 커서와 활동 칩, 취소 pill, 가이드 pill, 리포트·터미널 패널 배경(`PickyAppearancePanelChrome`), 그림자, 외부 브랜드 색. 색 참조로는 149곳(4.3%)이다.
- 폰 웹 앱은 따라오지 않는다. `agentd/web`의 `tokens.css`는 개발 때 생성한 정적 파일이다.
- 테마는 하나만 저장된다. 이름 붙여 여러 개 두고 고르는 기능은 없다.
- Hub에 테마 화면이 없다. 에이전트와 CLI로만 바꾼다.
- 활동 칩의 대기 상태는 `surface1` 위에 고정 호박색 글자를 쓴다. 밝은 `surface1`에서는 읽기 어려울 수 있다.

사용자가 정할 것:

1. **떠 있는 창 검증을 릴리즈 게이트에 넣을지.** `scripts/vm-ui-gate`에 "보이는 Hub 창이 테마 변경 뒤 다시 그려진다" 계약을 추가하면 6.1의 첫 번째 구멍이 닫힌다. stable 릴리즈마다 계약이 하나 늘어난다.
2. **다음 단계.** 2단계(글꼴, 반경)로 갈지, 3단계(슬롯)를 먼저 할지.
3. **Hub의 테마 화면과 메뉴 막대의 되돌리기 항목**을 만들지.
4. **HUD 성능 실측**을 지금 할지. 3.3의 수치는 스파이크 값이다.

## 10. 구현 기록 (1단계)

- 이미지 슬롯은 `PickyThemeStore`의 Observation으로 갱신한다. 메뉴 막대는 테마 변경 알림에서 이미지를 다시 설정한다. 기본 번들 그림과 크기는 유지한다.
- 파일 검사는 설정 저장 전에 끝낸다. 저장 mutation 안에서는 파일을 복사하지 않는다. 앱 재실행 없이 적용하며, 저장한 문서는 원본 파일 삭제 뒤에도 유효하다.

- 토큰 표는 기록한 팔레트에서 생성했다. 따라가는 토큰(`diff*`, `dockShellScrim`)은 기록값이 기준 색에 불투명도를 곱한 값과 같은지 생성할 때 확인했다.
- `PickyHubWindowChrome.backgroundColor()`는 `hub.canvas`의 복사본이었다. 토큰을 읽게 하고, 창이 배경색을 다시 받도록 테마 변경 알림에 다시 넣는다.
- `docs/prototypes/picky-remote-pwa/tools/extract-tokens.py`는 `DesignSystem.swift`의 색 리터럴을 읽었다. `.themed(.token)`을 만나면 `PickyColorToken.swift`의 표에서 값을 찾게 했고, 생성 결과가 변경 전과 한 글자도 다르지 않은 것을 확인했다.
- 앱은 시작할 때 저장된 테마를 첫 창이 뜨기 전에 적용한다. 테스트 호스트는 적용하지 않는다. 이 Mac에 저장된 테마가 테스트의 기본 모습 판정을 흔들지 않게 하려는 것이다.
