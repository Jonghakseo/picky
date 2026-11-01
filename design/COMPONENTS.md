# Picky Component System

이 문서는 Picky UI 컴포넌트의 분류와 상태 계약을 정의한다. 현재는 foundation 단계이므로 완성된 시각 명세가 아니라 감사와 점진적 표준화를 위한 인벤토리다.

## Component contract

모든 공용 컴포넌트는 다음 항목을 문서화한다.

1. 사용자 목적
2. 정보 우선순위
3. 지원 상태
4. 사용 token
5. 키보드와 포인터 동작
6. 접근성 label/value
7. light/dark 및 accessibility appearance
8. 허용되는 variant
9. 사용하면 안 되는 사례
10. 관련 구현과 테스트

## Foundations

| 영역 | 현재 구현 | 목표 |
|---|---|---|
| Color / spacing / shape / motion | `Picky/DesignSystem.swift` | semantic token 중심으로 정리 |
| HUD typography | `Picky/HUD/PickyHUDTypography.swift` | 역할 기반 타입 체계 유지 |
| Appearance | `Picky/App/Settings/PickyAppearanceStore.swift` | panel chrome과 SwiftUI appearance 일치 |
| HUD geometry | `Picky/HUD/PickyHUDLayoutPolicy.swift` | 제품 동작에 필요한 component metrics로 유지 |

## Controls

모든 control은 클릭 가능함을 **hover 상태(배경/색상/텍스트 전환)** 로 알린다. pointing-hand 커서로 어포던스를 표현하지 않는다 (PRINCIPLES §4 “Cursor는 macOS 관습을 따른다”). 즉 rest→hover 시각 변화가 각 control 계약의 필수 요소다.

### Primary action

- 화면이나 context에서 가장 중요한 다음 행동
- 한 surface에 과도하게 반복하지 않는다.
- Action Blue fill + on-action text
- Rest, hover, pressed, disabled 상태를 정의한다. 별도 focus 시각화는 컴포넌트 맥락상 필요한 경우에만 선택 적용한다.
- 장식용 glow와 breathing animation은 사용하지 않는다.

현재 구현: 공용 primary 스타일은 아직 없다. Hub는 `PickyHubButton`의 primary role을 쓰고, HUD·Quick Input 등은 호출부가 Action Blue fill을 직접 구성한다. 반복이 늘면 `DS`에 공용 스타일로 추출하는 것이 후보다.

### Secondary action

- primary를 보조하는 가역적 행동
- neutral surface 또는 outline 사용
- primary와 같은 시각 강도를 갖지 않는다.

현재 후보: `DSSecondaryButtonStyle`, `DSOutlinedButtonStyle`

### Ghost / text action

- toolbar, menu-adjacent, inline action
- rest 상태에서는 chrome을 최소화한다.
- keyboard 조작은 보존한다. 별도 focus 시각화가 필요하면 layout을 바꾸지 않는 subtle background state layer를 우선하고, border/ring은 제한적으로 사용한다.

현재 후보: `DSTertiaryButtonStyle`, `DSTextButtonStyle`

### Icon action

- close, send, archive, copy 같은 compact utility action
- tooltip과 accessibility label이 필수다.
- destructive action은 hover뿐 아니라 의미와 confirmation 정책으로 구분한다.

현재 후보: `DSIconButtonStyle`

### Chip / badge

- 짧은 상태, selection, filter, attachment, shortcut 표시
- action chip과 status badge를 시각적으로 구분한다.
- 긴 문장이나 primary CTA를 chip에 넣지 않는다.

### Shortcut key badge

- ⌘ hold 시 컴포넌트 모서리에 나타나는 단축키 힌트 (`⌘N`, `⌘E`, `⌘1`…)
- 단일 공용 컴포넌트로 구현하며 surface별 복제를 금지한다.
- typography는 `type.badge`/`type.badgeIcon`만 사용한다.
- material 사용 시 Reduce Transparency solid fallback을 포함한다.
- 장식이므로 VoiceOver에서는 숨기고(`accessibilityHidden`), 대응 단축키는 버튼 본체의 label/help가 설명한다.

현재 후보: Composer·Header·Dock group에 중복된 badge 구현을 통합한 공용 view

## Shells and surfaces

### Transient popover

앱의 팝오버는 `pickyInstantPopover` (`Picky/App/PickyInstantPopover.swift`)를 사용한다. 표시 전에 네이티브 `NSPopover`의 `animates = false`를 설정한다. 내용 갱신, 앵커 방향, 포커스, 바깥 클릭과 Escape로 닫기, 동적 크기, 호출부의 `Binding`을 보존해야 한다. 아키텍처 가드는 SwiftUI `.popover` 직접 호출과 다른 곳에서의 `NSPopover` 생성을 막는다. AppKit은 `animates`를 힌트로 취급하므로 어댑터를 변경하면 서명된 앱에서 실제 전환을 확인한다.

### HUD toast

화면 가장자리에 잠깐 떠서 방금 일어난 일을 알리는 알림이다. 공용 뷰는 `PickyHUDToastView` (`Picky/HUD/Toast/PickyHUDToast.swift`)이고, 호출부가 패널·위치·표시 시간을 소유한다. 보관 취소 토스트(`Picky/HUD/Archive/PickyHUDArchiveUndoToast.swift`)가 패널 팩토리, 오른쪽 아래 배치, 6초 표시의 기준 구현이다.

- 목적: 사용자가 방금 한 행동의 결과를 알리고, 필요하면 행동 하나를 제공한다. 해결될 때까지 남아야 하는 상태(데몬 실패, 권한 누락)는 토스트가 아니라 배너나 카드에 둔다.
- 정보 순서: 아이콘, 제목(무엇이 일어났는지), 보조 줄(대상 이름 또는 원인), 행동 하나, 닫기.
- tone: `notice`는 되돌릴 수 있는 완료(보관), `error`는 요청한 작업이 이뤄지지 않은 경우다. tone은 아이콘 색만 바꾸고 제목이 의미를 전달한다. 진행 중 상태는 토스트로 알리지 않는다.
- 문구: 오류 제목은 실패한 작업을 쓴다(`Pickle 이름을 바꾸지 못했어요`). 원인은 보조 줄에 두고 최대 두 줄에서 자른다. 원인 문자열만 제목으로 올리지 않는다.
- 크기와 토큰: `PickyHUDNoticeMetrics`가 토스트와 데몬 상태 패널의 radius 15, 가로 여백 10, 그림자(opacity 0.18, radius 12, y 8)를 공유한다. 세로 여백은 토스트 8, 행동 줄이 쌓이는 데몬 패널 9다. 버튼 여백은 `DS.Spacing.space2`/`space1`을 쓴다. `PickyHUDMaterialFill`과 `DS.Colors.surface1`/`borderSubtle`, 제목 11.5pt semibold rounded, 보조 줄 10pt medium `textTertiary`, 행동은 Action Blue capsule. 행동이 있으면 `textMaxWidth`로 텍스트 열을 제한한다.
- 상호작용: 행동 버튼은 capsule 전체가 hit target이다. 닫기는 `common.dismiss` 접근성 라벨을 가진다. 패널은 비활성 패널이므로 포커스를 빼앗지 않는다.
- 쓰지 말 것: 한 화면에 토스트를 여러 개 쌓기(새 토스트가 이전 것을 바꾼다), 행동 버튼 두 개 이상, 경고·확인이 필요한 결정.

### HUD Dock

주요 구현:

- `Picky/HUD/Dock/PickyHUDDockRailView.swift`
- `Picky/HUD/Dock/PickyHUDDockListViews.swift` (목록 row, group header)
- `Picky/HUD/Dock/PickyHUDDockClickHosts.swift` (아이콘 클릭·컨텍스트 메뉴)
- `Picky/HUD/PickyHUDLayoutPolicy.swift`

Dock group folder/list의 시각 변경은 앱을 실행하지 않는 render gallery로도 확인한다.

```bash
./scripts/render-ui-gallery.sh dock-group
```

생성 이미지, 구조 검증 범위, offscreen 한계는 [`docs/render-gallery.md`](../docs/render-gallery.md)를 따른다.

역할:

- 여러 Pickle의 존재와 상태를 ambient하게 보여준다.
- 선택, hover preview, drag/grouping, 새 Pickle 생성을 지원한다.
- material과 elevation을 사용할 수 있는 대표 floating layer다.

### Session tile

- title보다 상태와 식별 가능성이 우선한다.
- selected, running, waiting, blocked, completed, failed, archived-progress 상태를 구분한다.
- 지속적인 glow보다 dot, ring, icon, label을 우선한다.
- blocked(사용자 개입·외부 대기로 막힘)는 failed(실패)와 톤·형태가 모두 달라야 한다. 색만으로 구분하지 않는다.

| 상태 | 색 token | Dock glyph | 주의 dot | 상태 label(VoiceOver 값) |
|---|---|---|---|---|
| waiting_for_input | `DS.Colors.warning` | `PickleDockWait` (감은 눈) | 원형 | `hud.event.awaitingInput` |
| blocked | `DS.Colors.warningText` | `PickleDockBlocked` (일시정지 막대 눈) | 마름모 | `hud.state.blocked` |
| failed | `DS.Colors.destructiveText` | `PickleDockHelp` (X 눈) | 원형 | `hud.conversation.status.failed` |

상태 톤 모델 `PickyHUDStatusTone`은 `.blocked`와 `.error`를 분리한다. `.error`는 failed 전용이다.

### Conversation Card

주요 구현:

- `Picky/HUD/Conversation/PickyConversationCardView.swift`
- `Picky/HUD/Conversation/PickyConversationHeaderView.swift`
- `Picky/HUD/Conversation/PickyConversationListView.swift`

역할:

- 선택한 Pickle의 현재 상태, 대화, 도구 활동, 다음 행동을 하나의 계층으로 제공한다.
- Dock와 분리된 floating surface이므로 제한된 elevation을 허용한다.
- status border는 의미를 보조하되 콘텐츠보다 강하지 않아야 한다.

### Composer

주요 구현:

- `Picky/HUD/Conversation/PickyConversationComposerView.swift`

필수 상태:

- Empty / typing / editing-focused / disabled (입력 focus는 편집 동작 상태이며 추가 장식은 선택 사항)
- Follow-up / steer
- Bash visible / Bash private
- File drop target
- Slash command autocomplete
- File mention autocomplete
- Pi extension autocomplete provider results (same transient surface and keyboard routing)
- Active autocomplete-prefix emphasis (suppressed during IME marked text)
- Attachment present
- Waiting/running session constraints

Composer는 첫 디자인 시스템 파일럿 대상으로 삼는다.

### Quick Input

주요 구현: `Picky/QuickInput/QuickInputPanelView.swift`

- 매우 짧은 시간 동안 나타나는 keyboard-first surface다.
- Picky Action Blue, typography, material 규칙을 HUD와 공유한다.
- conversation 전체 chrome을 복제하지 않는다.

### Hub window

Hub-specific rules and ownership boundary: [Hub component rules](../docs/hub-component-rules.md).
All eleven pages use `PickyHubTheme` and `Picky/Hub/Components/` for card, heading,
spacing, button, and status roles. These rules do not restyle Pickle HUD, Dock,
cursor UI, or standalone Companion surfaces. Embedded shared views retain their
state owners and receive only Hub-local framing.

### Companion and Settings

주요 구현:

- `Picky/Hub/Settings/`
- `Picky/App/Settings/`
- `Picky/Shortcuts/`

- 설정은 native macOS control과 읽기 흐름을 우선한다.
- HUD의 상태 강조 문법을 장식적으로 가져오지 않는다.

### Auxiliary panels

- Terminal
- Report viewer
- Tool history
- Rewind picker
- Archived sessions

이들은 panel chrome과 typography를 공유하되, terminal/code surface에는 monospace와 별도 밀도 예외를 허용한다.

## Conversation content

### User bubble

- 사용자가 보낸 원문과 attachment/origin을 보존한다.
- agent/system message와 확실히 구분하되 과도한 brand fill은 피한다.

### Agent response

- 긴 읽기 흐름을 방해하지 않는 neutral surface를 우선한다.
- markdown heading, code, table이 type token과 일치해야 한다.

### Cursor response bubble

주요 구현:

- `Picky/Overlay/BlueCursorView.swift`
- `Picky/Interaction/PickyInteractionProjection.swift`

상태 계약:

- main-agent 일반 prose는 완성된 문장마다 누적해 표시하며 TTS provider의 incremental 지원 여부와 분리한다.
- `RECT`/`LINE`/`PATH` visual narration은 agentd가 부여한 segment·sentence identity를 사용하고 UI에서 DSL을 재파싱하지 않는다. `PATH`는 agentd가 검증·정규화한 SVG v1 subset command 배열만 렌더링한다.
- incremental TTS에서는 실제 sentence speech start에 맞춰 visual과 설명 bubble을 함께 전환한다.
- non-incremental TTS와 TTS-off에서는 생성된 문장을 즉시 누적한다. non-incremental provider는 terminal에서 active visual sentence를 정리한 뒤 최종 응답을 한 번만 합성하고, TTS-off는 기존 text-reply minimum-display 경로로 settle한다.
- 미래 visual이 준비되거나 문장이 도착해도 현재 incremental sentence가 재생되기 전에는 active visual bubble을 덮지 않는다.
- annotation scene이 `validating` 또는 `suspended`이면 해당 visual의 annotation과 설명 bubble을 함께 숨긴다.
- active POINT 설명이 있는 동안 별도 navigation label bubble을 숨겨 cursor 주변에 두 말풍선이 경쟁하지 않게 한다.
- 기존 `PickyCursorResponseBubbleView`의 typography, material, wrapping, accessibility를 재사용하며 새 visual token을 만들지 않는다.

### Tool activity

- category, status, duration, summary를 compact하게 보여준다.
- 색상은 category 장식보다 실행 상태 전달을 우선한다.
- monospace는 구조화된 데이터에만 사용한다.

### Question / confirmation

- 사용자의 입력이 필요함을 warning과 혼동하지 않게 한다.
- 선택지, selected state, submit 가능 여부, keyboard 이동을 명시한다.

### Error

- 오류 요약, 영향, 가능한 다음 행동을 구분한다.
- red surface 전체 채우기보다 symbol, heading, subtle tint로 위계를 만든다.

### Progress / todo

- 진행 중 항목과 완료 항목을 빠르게 비교할 수 있어야 한다.
- 실제 진행이 없는데 animation으로 활동감을 만들지 않는다.

### Screen annotation dismiss control

주요 구현:

- `Picky/Overlay/PickyAnnotationDismissPanelController.swift`
- `Picky/Interaction/PickyInteractionProjection.swift`

역할과 상태 계약:

- narration 중에는 annotation의 복구 흐름과 경쟁하지 않도록 숨긴다.
- final TTS queue가 끝난 뒤에도 원본 scene에 annotation이 보이는 동안에만 표시한다.
- annotation이 있는 각 display의 visible frame 우측 상단에 neutral capsule로 배치한다.
- 전체 화면 cursor overlay의 click-through를 보존하기 위해 별도 `nonactivatingPanel`을 사용한다.
- 클릭하면 현재 annotation scene 전체를 clear하며, 어느 display의 버튼을 눌러도 결과는 동일하다.
- rest, hover, pressed 상태와 `xmark + label`, tooltip, VoiceOver label을 제공한다.
- validating, suspended, narration-active, empty 상태에서는 표시하지 않는다.

## Initial standardization order

1. Conversation Card + Composer
2. Conversation bubbles and status views
3. HUD Dock + Session tile
4. Quick Input
5. Companion + Settings
6. Terminal, Report, Tool History, overlays

각 단계는 [AUDIT.md](./AUDIT.md)의 기준으로 검수한다.
