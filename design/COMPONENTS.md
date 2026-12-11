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

앱의 팝오버는 `pickyInstantPopover` (`Picky/App/PickyInstantPopover.swift`)를 사용한다. 표시 전에 네이티브 `NSPopover`의 `animates = false`를 설정한다. 내용 갱신, 앵커 방향, 포커스, 바깥 클릭과 Escape로 닫기, 동적 크기, 호출부의 `Binding`을 보존해야 한다. 아키텍처 가드는 SwiftUI `.popover` 직접 호출과 다른 곳에서의 `NSPopover` 생성을 막는다. AppKit은 `animates`를 힌트로 취급하므로 어댑터를 변경하면 서명된 앱에서 실제 전환을 확인한다. 어댑터는 시스템 팝오버 material과 내용 사이에 Dock 셸과 같은 `DS.Colors.dockShellScrim`을 화살표까지 깐다. material만으로는 밝은 배경화면 색이 비쳐 보조 텍스트 대비가 2:1 근처로 떨어진다. 팝오버 내용에 별도 배경을 넣지 않는다.

### HUD notice (토스트와 모서리 카드)

화면이나 창의 모서리에 뜨는 알림은 한 가족이다. 공용 부품은 `Picky/HUD/Toast/PickyHUDNotice.swift`에 있다. tone(`PickyHUDNoticeTone`), 22pt 원형 아이콘, 제목·보조 줄 머리줄, 크롬(`pickyHUDNoticeChrome`), 카드 버튼 줄이다. 치수는 `PickyHUDNoticeMetrics` 하나에서 가져온다. 새 알림은 이 부품을 조합하고 자기 크롬이나 버튼을 따로 그리지 않는다.

| 종류 | 뷰 | 자리 | 수명 | 쓰는 곳 |
|---|---|---|---|---|
| 토스트 | `PickyHUDToastView` | 화면 오른쪽 아래, 또는 그 알림이 가리키는 창의 오른쪽 위(제목 줄 아래) | 6초 뒤 사라짐, 같은 자리에 1개 | 보관·PR 연결 끊기 되돌리기, 작업 실패, 리포트가 패널 대신 창으로 열림 |
| 카드 | `PickyHUDNoticeCard` | 화면 오른쪽 위 | 사용자가 처리하거나 원인이 풀릴 때까지 | 로컬 서비스 상태, 독이 없을 때의 알람, Chrome 연결 허용 |

- 목적: 토스트는 방금 일어난 일을 알리고 필요하면 행동 하나를 준다. 해결될 때까지 남아야 하는 상태(데몬 실패, 울리는 알람, 허용 대기)는 카드에 둔다. 진행 중 상태를 토스트로 알리지 않는다.
- 정보 순서: 아이콘, 제목(무엇이 일어났는지), 보조 줄(대상 이름, 원인, 시각), 행동, 닫기. 카드는 같은 머리줄 아래에 진행 막대 같은 내용과 버튼 줄을 텍스트 열에 맞춰 쌓는다.
- tone: `neutral`은 되돌릴 수 있는 완료(보관, PR 연결 끊기), `info`는 Picky가 알아서 한 일이나 열린 위치 안내, `success`, `warning`은 사용자가 봐야 하는 상태, `error`는 요청한 작업이 이뤄지지 않은 경우다. tone은 아이콘 색만 바꾸고 제목이 의미를 전달한다. 사용자를 기다리는 카드(`emphasized`)만 테두리에 tone을 준다. 배경 tint는 쓰지 않는다.
- 문구: 오류 제목은 실패한 작업을 쓴다(`Pickle 이름을 바꾸지 못했어요`). 원인은 보조 줄에 두고 최대 두 줄에서 자른다. 원인 문자열만 제목으로 올리지 않는다.
- 크기와 토큰: radius 15, 가로 여백 10, 그림자(opacity 0.18, radius 12, y 8). 세로 여백은 토스트 8, 카드 9. 카드 폭 272. `PickyHUDMaterialFill`과 `DS.Colors.surface1`/`borderSubtle`. 제목 11.5pt semibold rounded `textPrimary`, 보조 줄 10.5pt medium `textSecondary`. 카드 옆 숫자 배지(`+N`, 카운트다운)는 tone 색 capsule.
- 행동: 토스트는 Action Blue capsule 하나를 인라인에 둔다. 카드는 아래 버튼 줄(높이 24, `DS.CornerRadius.control`)에 두고, 주 버튼 하나만 Action Blue로 맨 끝에 둔다. 나머지는 `surface3`.
- 상호작용: 버튼은 보이는 모양 전체가 hit target이다. 닫기는 `common.dismiss` 접근성 라벨을 가진다. 화면 패널은 비활성 패널이라 포커스를 빼앗지 않는다.
- 쓰지 말 것: 한 자리에 토스트 여러 개 쌓기(새 토스트가 이전 것을 바꾼다), 토스트에 행동 두 개 이상, 카드에 주 버튼 두 개, 경고·확인이 필요한 결정을 토스트로 묻기.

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
- 입력 카드는 두 줄이다(2026-12, 그 전에는 40pt 캡슐 한 줄). 위는 초안, 아래는 받는 피클의 이름(피클로 보낼 때만), 화면 포함 여부를 글자로 적은 알약, 닫기를 겸하는 `esc` 키 모양, 보내기 순이다. 받는 쪽은 자리 표시 글에만 있어서 글자를 치면 사라졌고, 화면 포함은 아이콘의 사선으로만 알 수 있었다. 메인 에이전트로 보낼 때는 받는 쪽을 적지 않는다. 평소의 받는 쪽이고 자리 표시 글에 이름이 있어서, 같은 이름이 카드에 두 번 보였다(사용자 결정, 2026-12-07). 그래서 메인 에이전트일 때는 글자를 치고 나면 카드에 받는 쪽이 없다. 표면은 커서 옆 카드들과 같은 `PickyFloatingChromeSurface`다(아래 "Floating chrome surface").
- 누를 수 있는 것은 화면 알약, `esc`, 보내기 셋이다. 받는 피클의 이름은 표시일 뿐이라 배경이 없다. 긴 피클 이름은 줄이 찰 때만 말줄임한다.
- 초안이 한 줄에 들어가면 카드는 58pt다(`QuickInputPanelLayout.composerHeight`). 넘치면 줄바꿈하고 카드가 위로 커진다(5줄까지, 그 뒤는 스크롤). 아래 끝이 불러낸 자리에 고정되므로 입력 중인 줄과 버튼은 움직이지 않는다. 줄이 줄어도 아래 끝은 그대로다. 패널 안의 내용은 패널보다 짧아도 되고 패널 아래 끝에 붙는다. 내용의 높이가 고정이면 AppKit이 패널을 위 끝을 지킨 채 스스로 줄여서 카드가 위로 뜬다.
- 전송 실패 문구는 카드 안, 초안과 버튼 줄 사이에 놓인다. 카드 높이가 바뀌므로 실패해서 다시 여는 자리에서 곧바로 패널을 다시 놓고(`panelDidFinishSending`), 그 밖의 변화는 초안이 줄바꿈될 때와 같은 경로로 맞춘다(`scheduleResizeForContentChange`). 실행 중인 앱에서 이 순간을 본 적은 아직 없다(2026-12-07). 포인터가 화면 위쪽이라 최근 대화 카드가 남은 자리를 다 쓰고 있으면 패널이 화면 위 끝에 걸려 그 줄만큼 내려온다. 초안이 줄바꿈될 때도 같다.
- 한글만 있는 줄도 영어·숫자가 섞인 줄과 같은 높이, 같은 베이스라인에 놓인다. 시스템 글꼴에는 한글이 없어 한글만 있는 줄은 대체 글꼴만으로 잡혔고, 13pt에서 줄이 16pt가 아닌 13.4pt, 베이스라인이 2pt 위였다. 그래서 첫 단어 뒤에 스페이스를 치면 글자가 2pt 내려갔다. `PickyIMETextView`가 줄을 편집기 글꼴의 줄 높이 아래로 내려가지 않게 한다(`PickyLineFragmentFloor`, 2026-12-07). 같은 텍스트 뷰를 쓰는 대화 입력창과 Hub의 입력칸에도 적용된다. 글꼴이 여럿인 Markdown 편집기는 예외다.
- 알려진 한계: 한글을 조합하던 중에 Escape로 닫으면 다시 열 때 패널 틀이 16pt 큰 채로 열린다(카드는 제자리이고 틀의 남는 부분은 보이지 않는다. 글자 하나를 치면 맞는다). 글자 배율이 커서 본문 한 줄이 19pt를 넘으면 한 줄 카드가 58pt보다 커지고, 그만큼 카드 위 끝이 포인터에 가까워진다.
- 카드 위의 최근 대화 카드는 높이가 하나다. 148pt이고, 입력 카드 위에 자리가 모자랄 때만 그만큼 낮아진다(`QuickInputHistoryPolicy`). 대화 내용에 맞춰 줄이지 않는다. 마지막 턴이 한 단어여도 카드는 그대로이고 남는 부분은 비어 있다.
- 카드를 열면 마지막 턴의 처음이 카드 맨 위에 온다. 그 턴이 카드보다 짧으면 대화의 끝이 카드 아래 끝에 오고 그 위로 앞 대화가 보인다. 대화 전체가 카드보다 짧으면 위에서부터 채운다. 앞 대화는 카드 안에서 위로 스크롤해 본다. 휠로 스크롤하면 카드가 진해지고 그 위에 "새 대화"가 뜬다. 진한 카드는 위에 내용이 더 있으면 위쪽 페이드를 그린다. 아래쪽 페이드는 없다. 아래에 내용이 더 있어도 카드 아래 끝에서 잘린다.
- 높이를 고정으로 두고 보던 모습을 지키는 것은 2026-11-29에 사용자가 정했다. 처음 코드(2026-07)에는 카드가 마지막 턴 높이를 따르는 계산과 아래쪽 페이드가 있었지만, macOS 27에서 그 값들이 전달되지 않아 카드는 늘 148pt였고 아래쪽 페이드는 나오지 않았다. 값을 살려 보니(`f62f92fe9`) 사용자가 원한 모습과 반대였다. 마지막 턴을 따라 줄어든 카드는 읽기 어려웠다. 그래서 높이 계산을 지웠고, 아래쪽 페이드도 보던 모습에 없던 것이라 함께 지웠다. 높이 계산은 다시 넣지 않는다. 아래쪽 페이드는 사용자가 원할 때만 넣는다.
- 위쪽 페이드는 뷰가 보고한 값으로 정한다. 보고하는 `PreferenceKey`의 `reduce`는 보고된 값을 지켜야 한다(`value = nextValue() ?? value`). `value = nextValue()`면 `ForEach`나 `if`가 든 내용이 기본값으로 끼어들어 배경에서 보고한 값을 덮는다.
- Return은 보내기, Option+Return은 줄바꿈이다. Shift+Return도 보낸다(대화 작성기의 Shift+Return 줄바꿈과 다르다). SwiftUI의 `TextField`는 자기 필드 편집기만 받아서(다른 것을 주면 강제 형 변환에서 죽는다. Xcode 27.1 SDK에서 확인) Return을 입력기 처리 뒤에 가로챌 자리가 없다. 같은 규칙으로 맞추려면 대화 작성기의 `PickyIMETextView`로 옮겨야 한다.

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

### Report side panel

주요 구현:

- `Picky/HUD/Artifacts/PickyReportSidePanelController.swift` (경로와 모델 수명)
- `Picky/HUD/Artifacts/PickyReportSidePanelPath.swift` (페이지, 여는 곳, 뒤로 버튼)

HUD 카드 옆에 붙어 보고서, 활동 블록의 도구 호출, 이번 요청의 작업 과정을 보여 주는 패널이다. 경로 계약([PRINCIPLES.md](./PRINCIPLES.md) 11):

- 문서를 열 때 여는 곳(`PickyReportSidePanelOrigin`)을 알린다. 패널 안의 문서에서 연 것(`.panel`, 예: 작업 과정의 도구 호출 행)은 같은 Pickle이면 그 위에 쌓고, 바깥에서 연 것(`.outside`, 대화의 활동 블록, 보고서 버튼, 상태줄)은 경로를 새로 시작한다.
- 경로에 두 장 이상 쌓이면 머리줄 맨 앞에 뒤로 버튼(`chevron.left`, 도움말 "뒤로: <이전 문서> (⌘[)")이 나온다. 각 머리줄은 `PickyReportSidePanelBackButton`을 한 번 두기만 하고, 보일지는 패널이 정한다. `⌘[`도 같은 동작이다.
- 아래에 깔린 문서는 닫지 않고 숨긴 채 계속 갱신하며 뷰도 유지한다. 뒤로 가면 지금 상태와 스크롤 위치 그대로 돌아온다. 뒤로 가며 떠난 문서는 그때 닫는다(읽기·구독 중단).
- 닫기(×, `⌘W`, Escape)는 경로 전체를 닫고 모든 문서를 닫는다. 다시 열면 빈 경로에서 시작한다.
- 패널이 보여 주는 문서를 바깥에서 다시 열면 패널을 닫는 토글은 그대로다(맨 위 문서 기준).
- 창으로 열기는 맨 위 문서를 창으로 옮기고 패널을 닫는다.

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
- 기존 `PickyCursorResponseBubbleView`의 typography, wrapping, accessibility를 재사용하며 새 visual token을 만들지 않는다.
- 답은 파란 말풍선이 아니라 카드다(2026-12). 머리 줄에 메인 에이전트의 이름이 있고, 소리 내어 읽는 동안 스피커 표시가 붙는다. 읽는 문장은 `textPrimary`, 나머지는 `textSecondary`다. 줄바꿈, 8줄 창, 글자 크기 단계는 그대로다. 파란 `#3380FF` 위 흰 글자는 3.7:1, 흐리게 둔 문장은 2.3:1이었다.
- 가리키는 곳의 안내 라벨, 흔들었을 때의 반응, 음성 안내 말풍선은 이 변경에 들지 않아 파랑·노랑 그대로다.

### Floating chrome surface

주요 구현: `Picky/Overlay/PickyFloatingChromeSurface.swift`

- Picky가 자기 창 밖에 그리는 것들의 표면 하나다: Quick Input 입력 카드, 답 카드, 활동 카드(`PickyMainActivityChipStackView`), 대기 점(`CursorWaitingIndicatorView`), 상단의 중지 알약(`PickyMainCancelPillView`). `surface1` 96%, `borderSubtle` 테두리, 그림자 둘이다. 2026-12 전에는 파란 말풍선, 어두운 칩, 남색 알약으로 제각각이었다.
- 테마 색을 쓰므로 테마와 Picky의 라이트·다크 설정을 따른다. 커서 오버레이 창과 중지 알약 패널에는 SwiftUI의 `preferredColorScheme` 뿌리가 없어서 `PickyWindowAppearanceFollower`가 창의 appearance를 Picky의 설정에 맞춘다. 이것이 없으면 시스템을 따라가서, 시스템은 라이트이고 Picky는 다크일 때 어두운 Quick Input 옆에 흰 카드가 뜬다.
- 활동은 칩 여러 개가 아니라 카드 한 장의 줄이다. 먼저 시작한 줄은 글자만 흐려진다. 피클에 맡기는 활동은 파란 채움 대신 피클 그림으로 구분한다. 질문 대기는 `warningText`다(라이트에서 `#FAC775`는 흰 바탕과 1.6:1이었다).
- 중지 알약은 캡슐 하나다: 작업 중지와 그 옆의 `esc ×2`, 구분선, 응답 닫기. 예전의 "혹은 esc ×2로 중지" 캡슐은 없다. Escape를 한 번 누르면 중지 칸이 `accentSubtle`로 바뀌고 "한 번 더 눌러서 중지"가 된다. 응답 닫기의 설명은 포인터를 올렸을 때만 아래에 뜬다. 글자 크기는 고정이다(커서 오버레이는 앱의 글자 배율을 따르지 않는다).
- 가이드 단계 알약(`PickyGuideStepPillView`)은 이 변경에 들지 않아 남색 그대로다. 중지 알약과 함께 뜨면 둘의 표면이 다르다. 가이드 알약은 중지 알약의 보이는 영역 바로 아래에 놓이므로, 응답 닫기에 포인터를 올려 설명이 뜨면 그만큼 내려갔다가 돌아온다(전에는 작업 중지에 올리면 설명 캡슐이 사라져 올라갔다).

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
