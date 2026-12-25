# Picky Design Tokens

이 문서는 Picky의 foundation token과 semantic token의 목표 구조를 정의한다. 현재 Swift 구현과의 매핑은 점진적으로 진행하며, 이 문서만으로 기존 API를 즉시 삭제하거나 이름을 바꾸지 않는다.

## Token model

```text
Primitive → Semantic → Component
```

- **Primitive:** 원시 색상이나 수치. 제품 코드에서 직접 사용하지 않는다.
- **Semantic:** 역할 중심 토큰. 대부분의 화면이 사용한다.
- **Component:** 특정 컴포넌트의 구조적 예외. 꼭 필요한 경우만 추가한다.

예:

```text
blue.600 → action.fill → button.primary.background
neutral.dark.1 → surface.panel → conversation.card.background
```

## Color

### Semantic roles

| 목표 토큰 | 역할 | 현재 구현 후보 |
|---|---|---|
| `color.canvas` | 가장 깊은 앱/HUD 배경 | `DS.Colors.background` |
| `color.surface.panel` | 카드, sidebar, panel | `DS.Colors.surface1` |
| `color.surface.control` | input, bubble, control fill | `DS.Colors.surface2` |
| `color.surface.hover` | hover 및 선택적 keyboard-focus state layer | `DS.Colors.surface3` |
| `color.surface.pressed` | pressed/active state | `DS.Colors.surface4` |
| `color.separator.subtle` | card outline, divider | `DS.Colors.borderSubtle` |
| `color.separator.strong` | emphasized boundary | `DS.Colors.borderStrong` |
| `color.text.primary` | 제목과 본문 | `DS.Colors.textPrimary` |
| `color.text.secondary` | 설명과 보조 정보 | `DS.Colors.textSecondary` |
| `color.text.tertiary` | timestamp, disabled-adjacent metadata | `DS.Colors.textTertiary` |
| `color.action.fill` | primary action fill | `DS.Colors.accent` |
| `color.action.hover` | primary action hover/pressed | `DS.Colors.accentHover` |
| `color.action.text` | link, icon, selection signal | `DS.Colors.accentText` |
| `color.action.subtle` | selected background | `DS.Colors.accentSubtle` |
| `color.status.running` | 실행·정보 상태 | `DS.Colors.info` |
| `color.status.success` | 완료 상태 | `DS.Colors.success` |
| `color.status.warning` | 입력 대기·주의 | `DS.Colors.warningText` |
| `color.status.blocked` | 사용자 개입·외부 대기로 막힘(실패 아님) | `DS.Colors.warningText` |
| `color.status.danger` | 실패·파괴적 행동 | `DS.Colors.destructiveText` |

Keyboard focus에 전용 시각 token을 강제하지 않는다. 별도 표시가 필요한 컴포넌트는 `color.surface.hover` 계열의 subtle state layer를 우선 재사용하며, border/ring은 배경 전환만으로 상태가 충분히 전달되지 않는 경우에만 사용한다. focus 처리로 component의 frame, padding, radius가 달라져서는 안 된다.

### Draft palette

현재 제품 정체성과 마이그레이션 비용을 고려해 Picky Action Blue는 기존 `#2563EB`를 기준으로 유지한다. Apple의 `#0066CC`를 그대로 복제하지 않는다.

| 역할 | Light | Dark | 비고 |
|---|---:|---:|---|
| Canvas | `#F7F8F8` | `#101211` | 가장 깊은 배경 |
| Panel | `#FFFFFF` | `#171918` | 주요 카드와 panel |
| Control | `#F0F1F1` | `#202221` | input과 bubble |
| Hover | `#E5E7E6` | `#272A29` | interactive hover |
| Pressed | `#D9DBDA` | `#2E3130` | active/pressed |
| Primary text | `#1A1C1B` | `#ECEEED` | 본문과 제목 |
| Secondary text | `#525956` | `#ADB5B2` | 설명 |
| Tertiary text | `#8B928F` | `#6B736F` | metadata |
| Action fill | `#2563EB` | `#2563EB` | 주요 CTA |
| Action text | `#1D4ED8` | `#60A5FA` | 링크와 아이콘 |

정확한 색상값보다 semantic role과 appearance 적응이 우선한다. 시스템 semantic color가 같은 역할을 안정적으로 제공한다면 AppKit/SwiftUI 시스템 색상을 우선 검토한다.

### Runtime themes

이미지 슬롯 12개도 같은 테마의 `images`로 바꾼다. 공개 이름과 대체 규칙은 `Picky/Theme/PickyImageSlot.swift`, 그리기는 `PickyThemeGlyph`가 맡는다. template은 기존 색을 따르고 original은 이미지 색을 유지한다. 메뉴 막대와 글로우·펄스 실루엣은 항상 template이다. 프레임과 레이아웃은 바뀌지 않는다.

`DS.Colors`, `DS.GroupAccent`, `DS.Syntax`, `PickyHubTheme.Colors`의 semantic 색은 실행 중에 테마로 바뀐다(`docs/ui-customization-plan.md`). 테마가 없을 때의 값은 `Picky/Theme/PickyColorToken.swift`의 표에 있고, `DesignSystem.swift`는 그 표를 읽는 접근자만 둔다. 위 팔레트 표의 값은 테마가 없을 때의 값이다.

- 토큰을 추가하면 `PickyColorToken`에 case와 표의 행을 같이 추가하고, `contracts/ui-theme/default-palette.json`과 `PickyThemeLiveRenderTests`의 접근자 목록에 넣는다. 토큰 key는 사용자의 테마가 쓰는 공개 이름이라 바꾸지 않는다.
- 행에는 무엇을 칠하는지(글자, 바탕, 테두리, 채움)와 글자가 읽히는 자리를 적는다. 읽기 쉬운지 검사하는 쌍은 이 표에서 나온다.
- 한 부품의 색을 따로 열 때는 그 부품이 그리던 일반 색을 따라가는 토큰(`following`)으로 만든다. 새 키를 모르는 테마는 전과 똑같이 그려진다(`composer.*`, `bubble.*`, `codeBlock.*`, `dock.row.*`, `status.*`, `hub.link` 등).
- Hub(`Picky/Hub`)는 `PickyHubTheme.Colors`만 쓴다(가드). 두 창에 함께 놓이는 컴포넌트는 놓인 창의 색을 고른다.
- primitive(`blue50`…`blue950`), `DS.Integration`, 커서 색(`overlayCursor*`)은 테마 대상이 아니다.
- 토큰은 그리는 자리에서 읽는다. `static let`에 담으면 이후 테마를 따라가지 않는다(guard).

### Color rules

- Action Blue는 행동 가능성을 표현한다.
- status color는 상태를 표현하며, CTA fill로 사용하지 않는다.
- raw hex는 token 정의 외부에서 사용하지 않는다.
- alpha를 component 파일에서 임의 조절하지 않는다. 반복되는 alpha는 semantic/component token으로 승격한다.
- Pull Request, GitHub 등 외부 브랜드 상태색은 integration namespace 아래 명시적 예외로 둔다.

### Integration colors

외부 서비스 브랜드 색은 `DS.Integration` 아래에만 정의한다. 제품 semantic 역할로 재사용하지 않는다.

| 토큰 | Light | Dark | 용도 |
|---|---:|---:|---|
| `integration.github.prOpen` | `#1A7F37` | `#3FB950` | PR open (Primer fg) |
| `integration.github.prMerged` | `#8250DF` | `#A371F7` | PR merged (Primer fg) |
| `integration.github.prClosed` | `#CF222E` | `#F85149` | PR closed (Primer fg) |
| `integration.github.prDraft` | `#59636E` | `#8B949E` | PR draft (Primer fg) |

GitHub 상태색은 foreground-grade다. 칩에서는 텍스트/아이콘 색으로 쓰고, 배경은 같은 색의 저농도 tint(light 5% / dark 10%)로 한다. 불투명 brand fill 위에 흰 텍스트를 올리지 않는다.
| `integration.sentry.logo` | `#181225` | `#FFFFFF` | Sentry 로고 틴트 |

사용자 설정값으로 저장된 hex(예: 블루 커서 색상 설정)를 런타임에 렌더링하는 경우는 토큰 대상이 아니다.

### Diff review

리뷰 창의 diff 줄 배경은 상태색을 낮은 농도로 깐 component token이다. 코드 가독성을 위해 light/dark 농도를 따로 둔다. 상태(추가·삭제)를 색만으로 표현하지 않도록 줄 앞의 `+`/`−` 표시와 함께 쓴다.

| 토큰 | Light | Dark | 용도 |
|---|---:|---:|---|
| `DS.Colors.diffAdditionBackground` | success 16% | success 13% | 추가된 줄 배경 |
| `DS.Colors.diffDeletionBackground` | destructive 13% | destructive 15% | 삭제된 줄 배경 |
| `DS.Colors.diffAdditionEmphasis` | success 30% | success 30% | 짝지어진 추가 줄에서 바뀐 단어 (줄 배경 위에 겹침) |
| `DS.Colors.diffDeletionEmphasis` | destructive 24% | destructive 32% | 짝지어진 삭제 줄에서 바뀐 단어 (줄 배경 위에 겹침) |

코드 색(`DS.Syntax.*`)은 UI 상태가 아니라 렌더링한 소스의 역할을 표시한다. 그래서 Action Blue·상태색 규칙의 명시적 예외로 두고, diff 줄 배경 위에서도 읽히도록 조정된 GitHub Primer 코드 팔레트를 따른다. 키워드의 빨강은 실패를, 상수의 파랑은 행동을 뜻하지 않는다.

| 토큰 | Light | Dark | 용도 |
|---|---:|---:|---|
| `DS.Syntax.keyword` | `#CF222E` | `#FF7B72` | 키워드 |
| `DS.Syntax.string` | `#0A3069` | `#A5D6FF` | 문자열 |
| `DS.Syntax.comment` | `#6E7781` | `#8B949E` | 주석 |
| `DS.Syntax.constant` | `#0550AE` | `#79C0FF` | 숫자·불리언·내장 상수·이스케이프·JSON 키·속성 |
| `DS.Syntax.type` | `#953800` | `#FFA657` | 타입·생성자 |
| `DS.Syntax.function` | `#8250DF` | `#D2A8FF` | 함수·메서드·명령 |
| `DS.Syntax.tag` | `#116329` | `#7EE787` | JSX 태그 |

## Typography

Picky는 macOS HUD이므로 Apple 웹 레퍼런스의 17–56px 마케팅 스케일을 사용하지 않는다.

### Type roles

| 토큰 | 기준 크기 | 기본 weight | 용도 | 현재 구현 후보 |
|---|---:|---|---|---|
| `type.heading.primary` | 17pt | Semibold | section heading, markdown H1 | `heading1` |
| `type.title` | 14pt | Semibold | card title, panel title | `title` |
| `type.heading.secondary` | 15.5pt | Semibold | markdown H2 | `heading2` |
| `type.heading.tertiary` | 14pt | Semibold | markdown H3 | `heading3` |
| `type.body` | 13pt | Regular | 기본 대화와 설명 | `body` |
| `type.body.compact` | 12.5pt | Regular | 밀도 높은 보조 본문 | `bodyCompact` |
| `type.supporting` | 12pt | Regular | secondary content | `supporting` |
| `type.label` | 11.5pt | Semibold | control label, badge | `label*` |
| `type.dockGroupIdentity` | 11.5pt | Semibold | quiet interactive dock folder identity | `dockGroupIdentity` |
| `type.status` | 11pt | Regular/Semibold | 상태와 progress | `status*` |
| `type.meta` | 10.5pt | Regular | timestamp, counts | `meta*` |
| `type.minimum` | 10pt | Regular/Semibold | 제한된 metadata 예외 | `minimum*` |
| `type.badge` | 8pt | Semibold/Bold | shortcut hint, 상태 badge, 미니 카운트 (component 예외) | 신규 |
| `type.badgeIcon` | 7pt | Bold | badge 내부 SF Symbol 글리프 | 신규 |

### Typography rules

- HUD 구현은 raw `.system(size:)` 대신 `PickyHUDTypography` 역할을 사용한다. raw system font는 typography 정의와 문서화된 SF Symbol optical sizing component 예외에만 둔다.
- regular와 semibold를 기본 ladder로 사용한다.
- 사용자 지정 Dock 그룹명은 `type.dockGroupIdentity`를 사용한다. 이는 `type.label` 기반의 semantic alias이며 metadata 전용 `type.minimum`을 사용하지 않는다.
- medium은 dense monospace/status에서 semibold가 과도하게 보이는 경우에만 허용한다.
- bold/heavy는 작은 숫자 badge나 강한 경고 등 제한된 경우에만 사용한다.
- monospace는 명령, 경로, code, 시간, token count, 구조화 상태에 사용한다.
- global app font scale을 모든 읽기 텍스트에 적용한다.
- SF Symbol의 optical size는 텍스트 토큰의 직접 대상이 아니다.
- 10pt 미만 텍스트는 `type.badge`/`type.badgeIcon` 두 토큰만 허용하며, 대상은 shortcut hint·상태 badge·미니 카운트로 한정한다. 그 외의 장식용 SF Symbol 글리프 크기는 토큰 비대상이다.

## Spacing

4pt 기반 scale을 사용한다.

| 토큰 | 값 | 용도 |
|---|---:|---|
| `space.1` | 4pt | icon-label 내부, tight metadata |
| `space.2` | 8pt | control 내부, 인접 요소 |
| `space.3` | 12pt | 작은 group, card 내부 최소 padding |
| `space.4` | 16pt | 표준 section/group |
| `space.5` | 20pt | 넓은 control/content padding |
| `space.6` | 24pt | panel section |
| `space.8` | 32pt | 큰 empty state와 major separation |

17pt처럼 타이포 기반 optical value가 필요하면 component token으로 명시한다. 구조적 layout은 가능한 한 scale에 맞춘다.

## Shape

| 토큰 | 값 | 용도 |
|---|---:|---|
| `radius.compact` | 6pt | badge, inline code, compact control |
| `radius.control` | 8pt | input, button, small card |
| `radius.surface` | 12pt | bubble, content card, transient panel |
| `radius.panel` | 14pt | Conversation Card, Dock shell |
| `radius.pill` | full | 짧은 action, selection, status chip |
| `radius.circle` | 50% | icon-only circular control |

3, 5, 7, 9, 15pt 등의 기존 값은 시각 감사에서 역할을 확인한 뒤 위 scale로 통합한다. Dock preset에 따른 비례 radius는 component-level 예외다.

Component 토큰:

| 토큰 | 값 | 용도 |
|---|---:|---|
| `radius.bubble.anchor` | 4pt | conversation bubble의 말꼬리(anchor) 코너. agent 측은 bottomLeading, user 측은 bottomTrailing |

결정 사항: 기존 10pt(`DS.CornerRadius.large`)는 목표 scale에 없으므로 `radius.surface`(12pt)로 통합하고 삭제한다.

### Dock chrome component geometry

The approved dual-notch study also fixes the visual treatment: 15 × 2.5pt grip,
14pt shell radius, 9pt tile radius, 5pt cross-axis padding, 6pt utility separator
spacing, and a 0.5pt separator. Session labels use 11.5pt semibold system text
at the app font scale, not the Dock preset scale. Tiles have a neutral surface;
running tiles use the subtle action fill and keep their status ring. A folder
shows two 13pt member glyphs in a 20pt row, followed by a 2pt gap and its title.
That whole block is centered vertically, including empty and single-member
groups. Group color remains a faint 4% tint. In the list dock, an expanded group wraps its header and members in
one card: group color at 10% (18% plus a 1.2pt action outline while a Pickle is
dragged onto it), `rowCornerRadius + 2` corners, a 2pt gap on each side that has
a neighbour, and 2pt under the last vertical member. Collapsed groups keep the
bare header. Values live in `PickyHUDDockMetrics.groupCard*`. The shell uses the study's native
`hudWindow` material (`withinWindow`, active) under a 94% `surface1` scrim
(`DS.Colors.dockShellScrim`), so the shell does not take on the wallpaper color
through the transparent HUD panel. Running tiles layer the action tint over the
solid tile surface, and shortcut key badges are solid `surface1`. Reduce
Transparency uses a solid semantic fallback and a 12% black shadow (8pt radius, 3pt offset).


The dual-notch Dock uses fixed utility geometry across S/M/L so small controls
remain clickable without growing to Pickle-tile size. These values belong to
`PickyHUDDockMetrics` rather than general-purpose spacing or typography.

| Component | Logical points | Contract |
|---|---:|---|
| Utility button | 24 × 24 | Hover and open popovers do not resize it |
| Utility pair gap | 2 | Cross-axis pair, horizontal for vertical docks and vice versa |
| Handle notch | 34 × 11 | Top or leading edge, inset into the shell |
| Collapse notch | 28 × 11 | Opposite edge; 24pt hit depth reserved separately |
| Restore button | 32 × 32, radius 10 | Logo only, anchored at the former handle |
| Group tile | Same as session tile | Internal title; empty membership does not shrink it |

Group labels retain `type.dockGroupIdentity` and truncate within the tile instead
of expanding the rail. Full names remain available through help and accessibility.

## Material

| 토큰 | 처리 | 용도 |
|---|---|---|
| `material.none` | solid semantic surface | 일반 콘텐츠와 control |
| `material.floating` | system thin/ultra-thin material + separator | HUD Dock, floating shortcut hint |
| `material.overlay` | system material 또는 adaptive solid fallback | tooltip, autocomplete, toast |

- material 위 텍스트 contrast를 appearance별로 확인한다.
- Reduce Transparency에서는 semantic solid surface로 대체 가능해야 한다.
- material을 단순히 고급스러워 보이게 만드는 장식으로 사용하지 않는다.

## Elevation

| 토큰 | 처리 | 용도 |
|---|---|---|
| `elevation.flat` | shadow 없음 | 일반 surface와 control |
| `elevation.floating` | `0 4 8`, black 12% 기준 | Dock, Conversation Card |
| `elevation.transient` | `0 8 12`, black 18% 기준 | toast, tooltip, transient overlay |
| `elevation.dragging` | interaction 중 강화 | drag preview |

수치는 시작점이며 실제 appearance와 panel composition에서 검증한다. 여러 shadow를 겹쳐 장식적 glow를 만들지 않는다.

## Motion

| 토큰 | 시간 | 용도 |
|---|---:|---|
| `motion.fast` | 120–150ms | hover, pressed, tint |
| `motion.standard` | 220–250ms | panel expand/collapse, selection |
| `motion.slow` | 400ms | completion feedback, 큰 전환 |

- press scale은 필요할 때 `0.97`을 기준으로 한다.
- hover에서 control을 확대하지 않는 것을 기본으로 한다.
- 무한 반복 motion은 실제 progress를 나타내는 경우만 허용한다.
- Reduce Motion에서는 opacity/tint 변화로 대체한다.

## UI design-token guard

새 UI 코드의 raw typography, spacing, radius, shadow는 빠른 정적 guard로 막는다. 기존 제품 코드를 일괄 마이그레이션하지 않기 위해 `32394fe9` 이전 발생은 `design/ui-design-token-baseline.json`에 stable fingerprint로 보존한다. fingerprint는 repository-relative path, 공백 정규화된 source expression, 같은 expression의 occurrence ordinal로 구성하며 line number를 사용하지 않는다. 따라서 파일 안에서 legacy code가 위아래로 움직여도 실패하지 않지만 새 raw occurrence와 값 변경은 실패한다.

파일을 다른 디렉터리로 옮기면 path가 바뀌어 fingerprint도 바뀐다. baseline 을 다시 생성하면 `--verify-baseline`의 provenance(= `32394fe9` 커밋 트리에서 그대로 재현되는지)가 깨지므로, 이동한 파일은 `scripts/lint-ui-design-tokens.py`의 `BASELINE_PATH_ALIASES`에 `현재 경로 → baseline 에 기록된 경로`로 등록한다. alias 는 lint 경로에서만 쓰이고 baseline 생성 경로에는 들어가지 않는다. `check_aliases`가 원본 파일이 사라졌거나 baseline 에 없던 경로를 가리키는 alias 를 거부하므로 목록이 썩지 않는다.

검사 roots는 `Picky/HUD`, `Picky/QuickInput`, `Picky/Companion`, `Picky/App/Settings`, `Picky/Overlay`, `Picky/Hub/Settings`, `Picky/Hub/Plugins`, `Picky/Hub/Meetings`, `Picky/MainAgent`, `Picky/Sessions/Dock`다(`Picky/PointerOverlay`는 `Picky/Overlay/Pointer`로 이동해 상위 root가 덮는다). UI 파일을 옮길 때는 옮긴 위치가 이 목록에 들어 있는지 확인한다. primitive 정의가 필요한 `Picky/DesignSystem.swift`, `Picky/HUD/PickyHUDTypography.swift`, 그리고 문서화된 Dock component metric인 `Picky/HUD/PickyHUDLayoutPolicy.swift`만 제외한다. 디렉터리 전체나 일반 policy 파일은 제외하지 않는다.

```bash
pnpm run lint:ui-design-tokens
python3 -m unittest scripts.tests.test_lint_ui_design_tokens
```

SwiftUI 제안 목업(`.agents/skills/picky-swift-ui-mockup/references/`)은 `python3 scripts/lint-ui-design-tokens.py --files <source>`로 baseline 없이 같은 규칙을 적용하며, 목업 렌더 스크립트가 렌더 전에 실행한다.

새 component-level raw value가 정말 필요하면 해당 expression의 같은 줄에 구체적 이유를 남긴다.

```swift
.padding(0.5) // design-token-exception: aligns the one-point AppKit hairline to the pixel grid
```

비어 있거나 `reason`, `todo`, `legacy`, `temporary` 같은 일반적인 이유는 허용하지 않는다. Guard는 pre-push와 CI에서 실행된다.

## Implementation migration

1. 기존 `DS` API를 유지한 채 semantic alias를 먼저 정의한다.
2. 새 코드에서는 `DS.Spacing.space1...space8`, `DS.CornerRadius.compact/control/surface/panel`, `PickyHUDTypography`, `DS.Elevation` 또는 문서화된 component metric을 사용한다.
3. raw hex, raw font, raw radius, raw shadow를 새 코드에서 추가하지 않는다.
4. 파일럿 영역에서 semantic token으로 교체한다.
5. 시각 및 접근성 검증 후 기존 이름을 단계적으로 deprecated 처리한다.
6. 구조 분리는 역할과 검증 기준이 명확해진 뒤 수행한다.
