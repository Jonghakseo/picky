import AppKit
import AVFoundation
import SwiftUI
@testable import Picky

// Proposal only: the virtual meeting (docs/virtual-meeting-plan.md), a spoken 1:1 conversation with Picky wearing a persona.
// Nothing here is built. Production code is unchanged.
//
// Reused production pieces
//   Hub: PickyHubButton, PickyHubModalHeader, PickyHubVaultField, PickyHubVaultSegmentedControl, PickyHubWrappingHStack, pickyCheckbox(.hub), pickyHubInputChrome, PickyHubTheme.
//   Dock: PickyHUDDockMeetingRow (the summarizing and ready rows, unchanged), PickyHUDDockCompactLanes, PickyHUDDockMeetingLayout,
//         PickyHUDDockMetrics, PickyHUDDockMeetingTone, DS, PickyHUDTypography.
//   Card: PickyMeetingCardButton, PickyMeetingCardComposer, PickyMainAgentMarkdownText, PickyMeetingActionListView.
//   Hub page: PickyHubMeetingRow (the other meetings), PickyHubMeetingsPresentation (sections, row time, durations),
//         PickyHubMeetingTranscriptView (the whole transcript tab with its player), PickyReadingText, PickyHubMeetingActionList,
//         PickyHubConfirmDialog, PickyHubInboxQuietIconButton.
//   Horizontal dock: PickyHUDDockMeetingNameRow (the summarizing and ready rows, unchanged).
// Drawn for this proposal: the start sheet (its chips copy the face of PickyHubPluginCategoryChip), the conversing and paused dock rows (the layout of PickyHUDDockMeetingRow with new
// glyphs, copy, and the pause and end buttons), the conversation card, and the finished card's feedback and "이어서 대화" row.

typealias C = PickyHubTheme.Colors
typealias Ty = PickyHubTheme.Typography
typealias Sp = PickyHubTheme.Spacing

// MARK: - Fixtures

enum Fx {
    static let agenda = "가격 인상 가설 검증"
    static let persona = "악마의 대변인"
    static let timer = "12:41"
}

struct Persona: Identifiable {
    let id: String
    let name: String
    let line: String
}

let presets: [Persona] = [
    Persona(id: "partner", name: "생각 정리 상대", line: "들은 말을 정리해 돌려주고 빠진 것을 물어요."),
    Persona(id: "devil", name: "악마의 대변인", line: "내 주장의 반대편에서 근거를 요구해요."),
    Persona(id: "socrates", name: "소크라테스식 질문자", line: "답을 주지 않고 질문만 이어 가요."),
    Persona(id: "interviewer", name: "면접관", line: "자료를 바탕으로 묻고 꼬리 질문을 해요."),
    Persona(id: "investor", name: "투자자", line: "숫자와 위험을 캐물어요."),
    Persona(id: "customer", name: "까다로운 고객", line: "불만과 요구를 들고 와요."),
]

// MARK: - Hub helpers

struct Tx: View {
    let text: String
    var size: CGFloat = Ty.bodySmall
    var weight: Font.Weight = .regular
    var color: Color = C.textPrimary
    var lines: Int? = nil

    init(_ text: String, size: CGFloat = Ty.bodySmall, weight: Font.Weight = .regular, color: Color = C.textPrimary, lines: Int? = nil) {
        self.text = text; self.size = size; self.weight = weight; self.color = color; self.lines = lines
    }

    var body: some View {
        Text(verbatim: text)
            .pickyFont(size: size, weight: weight)
            .foregroundColor(color)
            .lineLimit(lines)
            .fixedSize(horizontal: false, vertical: lines == nil)
    }
}

/// A text box as it looks with text in it. A real TextEditor draws nothing offscreen.
struct StaticLines: View {
    let text: String
    var placeholder = false
    var focused = false
    var minHeight: CGFloat = 0

    var body: some View {
        Tx(text, color: placeholder ? C.textTertiary : C.textPrimary)
            .frame(maxWidth: .infinity, minHeight: minHeight, alignment: .topLeading)
            .pickyHubInputChrome(isFocused: focused, isMultiline: true)
    }
}

struct ModalChrome<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Sp.field) { content }
            .padding(Sp.cardInset)
            .frame(width: 520, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous).fill(C.modal))
            .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous).stroke(C.border, lineWidth: 1))
    }
}

// MARK: - Hub: page header

/// The meetings page header with the new button. The two quiet buttons copy the page's private PickyHubMeetingSettingsButton.
struct PageHeaderScene: View {
    /// A narrow window shows the two quiet buttons as marks only, as the page does.
    var compact = true

    var body: some View {
        HStack(alignment: .top, spacing: Sp.field) {
            VStack(alignment: .leading, spacing: Sp.related) {
                Text(verbatim: L10n.t("hub.nav.meetings"))
                    .pickyFont(size: Ty.pageTitle, weight: .semibold)
                    .tracking(-0.8)
                    .foregroundColor(C.textPrimary)
                Tx(L10n.t(compact ? "hub.meetings.subtitle.compact" : "hub.meetings.subtitle"), size: Ty.body, color: C.textSecondary)
            }
            Spacer(minLength: 0)
            HStack(spacing: Sp.related) {
                quiet("wand.and.stars", L10n.t("hub.meetings.helpers"))
                quiet("gearshape", L10n.t("hub.meetings.settings"))
                PickyHubButton(title: "hub.meetings.import", role: .secondary, systemImage: "square.and.arrow.down", action: {}).fixedSize()
                PickyHubButton(title: "가상 회의", role: .primary, systemImage: "bubble.left.and.bubble.right", titleIsLiteral: true, action: {}).fixedSize()
            }
        }
    }

    private func quiet(_ symbol: String, _ title: String) -> some View {
        HStack(spacing: 6) {
            Text(Image(systemName: symbol)).pickyFont(size: Ty.glyph, weight: .medium)
            if !compact { Text(verbatim: title).pickyFont(size: Ty.bodySmall, weight: .medium).fixedSize() }
        }
            .fixedSize()
            .foregroundColor(C.textSecondary)
            .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
            .frame(minHeight: PickyHubTheme.Control.minimumHeight)
    }
}

// MARK: - Hub: start sheet

enum TalkMode { case pushToTalk, handsFree }

/// The colors and size of `PickyHubPluginCategoryChip`. Its capsule is drawn as a rounded rectangle here: an offscreen render
/// leaves marks at a capsule's ends.
struct PersonaChip: View {
    let title: String
    let isOn: Bool

    var body: some View {
        Text(verbatim: title)
            .pickyFont(size: Ty.caption, weight: .medium)
            .foregroundColor(isOn ? C.textOnAction : C.textSecondary)
            .fixedSize()
            .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
            .frame(minHeight: PickyHubTheme.Control.minimumHeight)
            .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(isOn ? C.action : C.canvas))
            .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).strokeBorder(isOn ? C.action : C.border, lineWidth: 1))
    }
}

struct StartSheet: View {
    /// A preset's id, a saved persona's id, or "new".
    let selected: String
    let mode: TalkMode
    let agenda: String
    let context: String?
    /// A persona the user saved earlier, shown after the presets.
    var saved: Persona? = nil

    var body: some View {
        ModalChrome {
            PickyHubModalHeader(title: "가상 회의", onClose: {})
            PickyHubVaultField(title: "무엇을 이야기할까요?") {
                StaticLines(text: agenda, focused: context == nil && selected != "new")
            }
            VStack(alignment: .leading, spacing: Sp.related) {
                HStack(alignment: .firstTextBaseline) {
                    Tx("상대", weight: .semibold)
                    Spacer(minLength: Sp.related)
                    Tx("상대 관리", weight: .medium, color: C.link)
                }
                // Rows of four stand in for PickyHubWrappingHStack.
                VStack(alignment: .leading, spacing: Sp.related) {
                    ForEach(Array(stride(from: 0, to: chips.count, by: 4)), id: \.self) { start in
                        HStack(spacing: Sp.related) {
                            ForEach(chips[start..<min(start + 4, chips.count)]) { PersonaChip(title: $0.name, isOn: $0.id == selected) }
                        }
                    }
                }
                if selected != "new", let line = people.first(where: { $0.id == selected })?.line {
                    Tx(line, size: Ty.caption, color: C.textTertiary)
                }
            }
            if selected == "new" {
                PickyHubVaultField(title: "어떤 상대인가요?", hint: "성격, 말투, 무엇을 캐묻는지 적어 주세요.") {
                    StaticLines(text: "숫자와 현금흐름만 본다. 근거 없는 낙관에는 바로 되묻는다. 말은 짧고 건조하게 한다.", focused: true, minHeight: 54)
                }
                HStack(spacing: Sp.field) {
                    Toggle(isOn: .constant(true)) { Tx("다음에도 쓰게 저장") }.toggleStyle(.pickyCheckbox(.hub)).fixedSize()
                    StaticLines(text: "깐깐한 CFO")
                }
            }
            PickyHubVaultField(title: "미리 알려 줄 것", hint: "링크는 대화를 시작하면서 읽어요. 메모리에서 관련된 내용도 함께 넣어요.") {
                if let context { StaticLines(text: context, minHeight: 40) } else {
                    StaticLines(text: "배경, 지금까지 정한 것, 읽어 둘 문서 링크", placeholder: true, minHeight: 40)
                }
            }
            PickyHubVaultField(
                title: "말하는 방식",
                hint: mode == .handsFree
                    ? "말을 멈추면 상대가 이어서 말해요. 상대가 말하는 중에 말을 시작하면 멈추고 들어요."
                    : "음성 단축키를 누르고 있는 동안 들어요. 대화하는 동안 이 단축키는 회의로 가요."
            ) {
                PickyHubVaultSegmentedControl(
                    options: [.init(value: TalkMode.pushToTalk, title: "눌러서 말하기"), .init(value: TalkMode.handsFree, title: "핸즈프리")],
                    selection: .constant(mode), accessibilityLabel: "말하는 방식")
            }
            HStack(spacing: Sp.related) {
                Tx("대화는 녹음하고, 끝나면 정리와 피드백을 써요.", size: Ty.caption, color: C.textTertiary)
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, action: {})
                PickyHubButton(title: "대화 시작", role: .primary, titleIsLiteral: true, action: {})
            }
        }
    }

    private var people: [Persona] { presets + (saved.map { [$0] } ?? []) }
    private var chips: [Persona] { people + [Persona(id: "new", name: "+ 직접 만들기", line: "")] }
}

// MARK: - Dock rows

struct RowButton: Identifiable {
    let id: String
    let title: String
    let symbol: String
    let prominent: Bool
}

/// One state of the virtual meeting's dock row.
struct RowState {
    let tone: PickyHUDDockMeetingTone
    let symbol: String
    /// The fading dot of a live microphone, as on a recording row.
    var live = false
    /// The second line: plain text, or the timer followed by the last words (the words give up their start).
    var detail: String
    var words: String? = nil
    /// The timer on the title line of S and M rows, which have no second line.
    var timer: String? = Fx.timer
    var needsDetailLine = false
    let buttons: [RowButton]

    static let end = RowButton(id: "end", title: "대화 끝내기", symbol: "stop.fill", prominent: false)
    static let pause = RowButton(id: "pause", title: "잠시 멈추기", symbol: "pause.fill", prominent: false)
    static let resume = RowButton(id: "resume", title: "이어서 대화", symbol: "play.fill", prominent: true)

    static let listening = RowState(tone: .recording, symbol: "mic.fill", live: true, detail: "\(Fx.timer) · 듣는 중이에요", buttons: [end, pause])
    static let speaking = RowState(
        tone: .recording, symbol: "waveform", detail: Fx.timer, words: "응하지 않은 고객은 어떻게 볼 건가요?", buttons: [end, pause])
    static let thinking = RowState(tone: .recording, symbol: "ellipsis", detail: "\(Fx.timer) · 생각하는 중이에요", buttons: [end, pause])
    static let pushToTalkIdle = RowState(tone: .neutral, symbol: "mic", detail: "\(Fx.timer) · 단축키를 누르고 말하세요", buttons: [end, pause])
    static let paused = RowState(tone: .neutral, symbol: "pause.fill", detail: "잠시 멈춤 · \(Fx.timer)", buttons: [end, resume])
    static let autoPaused = RowState(
        tone: .caution, symbol: "pause.fill", detail: "잠시 멈춤 · 말이 없었어요", timer: nil, needsDetailLine: true, buttons: [end, resume])
}

/// The production row's layout (`PickyHUDDockMeetingRow`) with the virtual meeting's glyph, copy, and buttons.
struct VirtualDockRow: View {
    let state: RowState
    let metrics: PickyHUDDockMetrics
    let hover: Bool
    @Environment(\.pickyAppFontScale) private var fontScale

    var body: some View {
        let layout = PickyHUDDockCompactLayout(isExpanded: true, iconOnLeadingEdge: false)
        let showsDetail = metrics.showsRowDetailLine || state.needsDetailLine
        PickyHUDDockCompactLanes(layout: layout) {
            glyph(side: metrics.rowGlyphSide + 7)
        } label: {
            ZStack(alignment: .leading) {
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: DS.Spacing.space1) {
                        Text(verbatim: Fx.agenda)
                            .pickyFont(size: metrics.pickleTitleFontSize, weight: .medium)
                            .foregroundStyle(DS.Colors.textPrimary)
                            .lineLimit(1)
                        if !showsDetail, let timer = state.timer {
                            Spacer(minLength: 0)
                            Text(verbatim: timer)
                                .font(PickyHUDTypography.meta)
                                .monospacedDigit()
                                .fixedSize()
                                .foregroundStyle(state.tone == .recording ? DS.Colors.destructiveText : DS.Colors.textSecondary)
                        }
                    }
                    if showsDetail { detailLine }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .opacity(hover ? 0 : 1)
                if hover { RowButtons(buttons: state.buttons, height: metrics.rowActionSide + 4) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, layout.labelLeadingPadding(outer: metrics.rowHorizontalPadding))
            .padding(.trailing, layout.labelTrailingPadding(outer: metrics.rowHorizontalPadding))
        }
        .frame(height: PickyHUDDockMeetingLayout.rowHeight(metrics: metrics, fontScale: fontScale, needsDetailLine: state.needsDetailLine))
        .background(
            RoundedRectangle(cornerRadius: metrics.rowCornerRadius, style: .continuous)
                .fill(state.tone.tint.opacity(hover ? 0.20 : 0.10))
        )
    }

    @ViewBuilder private var detailLine: some View {
        if let words = state.words {
            HStack(spacing: 0) {
                Text(verbatim: "\(state.detail) · ").monospacedDigit().fixedSize()
                Text(verbatim: words).lineLimit(1).truncationMode(.head)
            }
            .font(PickyHUDTypography.meta)
            .foregroundStyle(state.tone.detailColor)
        } else {
            Text(verbatim: state.detail)
                .font(PickyHUDTypography.meta)
                .monospacedDigit()
                .foregroundStyle(state.tone.detailColor)
                .lineLimit(1)
        }
    }

    private func glyph(side: CGFloat) -> some View {
        Text(Image(systemName: state.symbol))
            .font(.system(size: (side * 0.5).rounded(), weight: .semibold)) // design-token-exception: glyph sized to the status-glyph slot, as PickyHUDDockMeetingGlyph does
            .foregroundStyle(state.tone.glyphColor)
            .overlay(alignment: .topTrailing) {
                if state.live {
                    Circle().fill(DS.Colors.destructive).frame(width: 6, height: 6)
                        .offset(x: 3, y: -1)
                }
            }
            .frame(height: side)
    }
}

/// `PickyHUDDockMeetingButtons`' steps: all text, secondary ones as icons, all icons, tight icons.
struct RowButtons: View {
    let buttons: [RowButton]
    let height: CGFloat
    private enum Step { case text, secondaryAsIcon, icons, tight }

    var body: some View {
        ViewThatFits(in: .horizontal) { row(.text); row(.secondaryAsIcon); row(.icons); row(.tight) }
    }

    private func row(_ step: Step) -> some View {
        HStack(spacing: DS.Spacing.space1) {
            ForEach(Array(buttons.enumerated()), id: \.element.id) { index, spec in
                let isPrimary = index == buttons.count - 1
                if step == .icons || step == .tight || (step == .secondaryAsIcon && !isPrimary) {
                    face(Text(Image(systemName: spec.symbol)), spec, padding: step == .tight ? DS.Spacing.space1 : DS.Spacing.space2)
                        .fixedSize(horizontal: step == .secondaryAsIcon, vertical: false)
                } else {
                    face(Text(verbatim: spec.title), spec, padding: DS.Spacing.space2)
                }
            }
        }
    }

    private func face(_ label: Text, _ spec: RowButton, padding: CGFloat) -> some View {
        label
            .fixedSize()
            .pickyFont(size: 11, weight: .semibold, design: .rounded)
            .foregroundStyle(spec.prominent ? DS.Colors.textOnAccent : DS.Colors.textPrimary)
            .padding(.horizontal, padding)
            .frame(minHeight: height, maxHeight: height)
            .frame(maxWidth: .infinity)
            .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                .fill(spec.prominent ? DS.Colors.accent : DS.Colors.surface3))
    }
}

func dockPanel<Content: View>(_ metrics: PickyHUDDockMetrics, @ViewBuilder _ content: () -> Content) -> some View {
    VStack(spacing: 4) { content() }
        .environment(\.pickyDockCompactLayout, PickyHUDDockCompactLayout(isExpanded: true, iconOnLeadingEdge: false))
        .padding(6) // design-token-exception: dock strip fixture copied from PickyMeetingHUDRenderGalleryTests.dockStrip
        .frame(width: metrics.listWidth + 12)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(DS.Colors.surface1)) // design-token-exception: dock strip fixture copied from PickyMeetingHUDRenderGalleryTests.dockStrip
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1)) // design-token-exception: dock strip fixture copied from PickyMeetingHUDRenderGalleryTests.dockStrip
}

func caption(_ text: String) -> some View {
    Text(verbatim: text).pickyFont(size: 11, weight: .semibold).foregroundStyle(DS.Colors.textSecondary)
}

struct DockRowsScene: View {
    let preset: PickyHUDDockSizePreset

    var body: some View {
        let metrics = PickyHUDDockMetrics(preset: preset)
        HStack(alignment: .top, spacing: 24) {
            ForEach([false, true], id: \.self) { hover in
                VStack(alignment: .leading, spacing: 6) {
                    caption(hover ? "포인터를 올렸을 때 (버튼)" : "평소")
                    dockPanel(metrics) {
                        VirtualDockRow(state: .listening, metrics: metrics, hover: hover)
                        VirtualDockRow(state: .speaking, metrics: metrics, hover: hover)
                        VirtualDockRow(state: .thinking, metrics: metrics, hover: hover)
                        VirtualDockRow(state: .pushToTalkIdle, metrics: metrics, hover: hover)
                        VirtualDockRow(state: .paused, metrics: metrics, hover: hover)
                        VirtualDockRow(state: .autoPaused, metrics: metrics, hover: hover)
                        PickyHUDDockMeetingRow(
                            presentation: PickyHUDDockMeetingPresentation(meetingID: "v1", title: Fx.agenda, phase: .summarizing), metrics: metrics)
                            .environment(\.pickyDockMeetingRowRenderHover, hover)
                        PickyHUDDockMeetingRow(
                            presentation: PickyHUDDockMeetingPresentation(meetingID: "v1", title: Fx.agenda, phase: .ready(actionCount: 2)), metrics: metrics)
                            .environment(\.pickyDockMeetingRowRenderHover, hover)
                    }
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                caption("행 순서")
                VStack(alignment: .leading, spacing: 5) {
                    ForEach([
                        "① 듣는 중 (핸즈프리, 마이크 켜짐)", "② 상대가 말하는 중 (마지막 말)", "③ 생각하는 중",
                        "④ 눌러서 말하기, 누르기 전 (마이크 꺼짐)", "⑤ 잠시 멈춤", "⑥ 말이 없어서 스스로 멈춤",
                        "⑦ 정리하는 중 (지금 화면 그대로)", "⑧ 정리됨 (지금 화면 그대로)",
                    ], id: \.self) {
                        Text(verbatim: $0).pickyFont(size: 11).foregroundStyle(DS.Colors.textSecondary)
                    }
                }
            }
        }
    }
}

// MARK: - Conversation card

struct TalkLine: Identifiable {
    let id: Int
    let mine: Bool
    let text: String
    var isFinal = true
}

enum Floor {
    case listening
    case speaking
    case thinking
    case pushToTalkIdle
    case paused(auto: Bool)
}

struct ConversationCard: View {
    let floor: Floor
    let mode: TalkMode
    let lines: [TalkLine]
    var materialsReading = 0
    var persona = Fx.persona

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header.padding(DS.Spacing.space3 + 2)
            Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1)
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                if materialsReading > 0 {
                    banner("doc.text.magnifyingglass", "자료 \(materialsReading)개를 읽는 중이에요. 다 읽으면 대화에 반영해요.", text: DS.Colors.accentText, fill: DS.Colors.accent)
                }
                if case .paused(auto: true) = floor {
                    banner("pause.circle.fill", "5분 동안 말이 없어서 잠시 멈췄어요.", text: DS.Colors.cautionText, fill: DS.Colors.caution)
                }
                talkLines
                statusLine
                controls
            }
            .padding(DS.Spacing.space3 + 2)
            if !isPaused {
                Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1)
                PickyMeetingCardComposer(placeholder: "글로 말하기", onSubmit: { _ in })
                    .padding(DS.Spacing.space2 + 2)
            }
        }
        .frame(width: PickyHUDDockLayout.detailWidth)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).fill(DS.Colors.surface1))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
    }

    private var isPaused: Bool { if case .paused = floor { true } else { false } }
    /// The microphone is open: always in hands-free, only while the key is held in push to talk.
    private var micOpen: Bool {
        switch floor {
        case .paused, .pushToTalkIdle: false
        case .listening: true
        case .speaking, .thinking: mode == .handsFree
        }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: DS.Spacing.space2 + 2) {
            Text(Image(systemName: headerSymbol))
                .font(.system(size: 15, weight: .semibold)) // design-token-exception: status glyph sized to the two-line title block, as PickyMeetingCardView does
                .foregroundStyle(micOpen ? DS.Colors.destructive : DS.Colors.textSecondary)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: Fx.agenda).pickyFont(size: 14, weight: .semibold).foregroundStyle(DS.Colors.textPrimary)
                Text(verbatim: "\(persona) · \(mode == .handsFree ? "핸즈프리" : "눌러서 말하기")")
                    .pickyFont(size: 11).foregroundStyle(DS.Colors.textSecondary)
            }
            Spacer(minLength: DS.Spacing.space2)
            Text(verbatim: Fx.timer)
                .pickyFont(size: 13, weight: .semibold)
                .monospacedDigit()
                .foregroundStyle(micOpen ? DS.Colors.destructiveText : DS.Colors.textSecondary)
        }
    }

    private var headerSymbol: String {
        switch floor {
        case .listening: "mic.fill"
        case .speaking: "waveform"
        case .thinking: "ellipsis"
        case .pushToTalkIdle: "mic"
        case .paused: "pause.fill"
        }
    }

    /// The lines of `PickyMeetingCardView.liveLines`, with the other side named after the persona.
    private var talkLines: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(lines) { line in
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                    ZStack(alignment: .leading) {
                        Text(verbatim: persona).hidden()
                        Text(verbatim: line.mine ? L10n.t("meeting.card.speaker.me") : persona)
                            .foregroundStyle(line.mine ? DS.Colors.accentText : DS.Colors.textSecondary)
                    }
                    .pickyFont(size: 10.5, weight: .semibold)
                    .lineLimit(1)
                    Text(verbatim: line.text)
                        .pickyFont(size: 12.5)
                        .foregroundStyle(line.isFinal ? DS.Colors.textBody : DS.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                }
            }
        }
    }

    private var statusText: String {
        switch floor {
        case .listening: "듣는 중이에요"
        case .speaking: mode == .handsFree ? "상대가 말하는 중이에요. 말을 시작하면 멈추고 들어요." : "상대가 말하는 중이에요. 단축키를 누르면 멈추고 들어요."
        case .thinking: "생각하는 중이에요"
        case .pushToTalkIdle: "음성 단축키를 누르고 있는 동안 들어요"
        case .paused: "이어서 대화하면 여기서부터 다시 시작해요"
        }
    }

    private var statusLine: some View {
        HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space1) {
            Text(Image(systemName: headerSymbol)).pickyFont(size: 10, weight: .semibold)
            Text(verbatim: statusText).pickyFont(size: 11.5).fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle(DS.Colors.textSecondary)
        .padding(.top, DS.Spacing.space1)
    }

    private var controls: some View {
        HStack(spacing: DS.Spacing.space2) {
            Spacer()
            if isPaused {
                PickyMeetingCardButton(title: "대화 끝내기", symbol: "stop.fill", role: .secondary, action: {})
                PickyMeetingCardButton(title: "이어서 대화", symbol: "play.fill", role: .primary, action: {})
            } else {
                PickyMeetingCardButton(title: L10n.t("meeting.card.pause"), symbol: "pause.fill", role: .secondary, action: {})
                PickyMeetingCardButton(title: "대화 끝내기", symbol: "stop.fill", role: .destructive, action: {})
            }
        }
        .padding(.top, DS.Spacing.space1)
    }

    /// The shape of `PickyMeetingCardView.healthBanner`.
    private func banner(_ symbol: String, _ text: String, text color: Color, fill: Color) -> some View {
        HStack(alignment: .top, spacing: 6) {
            Text(Image(systemName: symbol)).font(.system(size: 10, weight: .semibold)) // design-token-exception: glyph beside 11pt notice text, as PickyMeetingCardView does
            Text(verbatim: text).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .pickyFont(size: 11, weight: .medium)
        .foregroundStyle(color)
        .padding(.horizontal, DS.Spacing.space2 + 2)
        .padding(.vertical, 6) // design-token-exception: two-line banner inset, as PickyMeetingCardView does
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(fill.opacity(0.12)))
    }
}

let talk: [TalkLine] = [
    TalkLine(id: 1, mine: false, text: "가격을 20% 올려도 이탈이 없을 거라고 하셨죠. 근거가 뭔가요?"),
    TalkLine(id: 2, mine: true, text: "지난 분기 인터뷰에서 열 명 중 여덟 명이 가격보다 연동 기능을 먼저 꼽았어요."),
    TalkLine(id: 3, mine: false, text: "인터뷰에 응한 고객은 이미 만족한 고객일 가능성이 높습니다. 응하지 않은 고객은 어떻게 볼 건가요?"),
]

// MARK: - Finished card

/// The finished card: the notes and actions as `PickyMeetingCardView` draws them, with the feedback and the row that continues the talk.
struct FinishedCard: View {
    private let summary = "가격 20% 인상 가설을 반대 입장에서 따져 봤어요.\n\n- 인터뷰 응답자가 만족 고객에 치우쳤다는 반론에 답하지 못했어요.\n- 해지 설문으로 보완하기로 했어요."
    private let feedback = "- **버틴 논점**: 연동 기능이 가격보다 먼저라는 주장은 수치로 받아냈어요.\n- **무너진 논점**: 표본이 치우쳤다는 지적에는 근거가 없었어요.\n- **다음에는**: 반론을 듣고 바로 답하기보다, 어떤 데이터로 확인할지 먼저 말해 보세요."
    private let actions = [
        PickyMeetingActionRow(number: 1, title: "해지 설문에서 가격을 이유로 든 비율 뽑기", owner: .me, state: .open, evidenceMs: 492_000, quote: "그 부분은 해지 설문 데이터를 봐야 할 것 같아요."),
        PickyMeetingActionRow(number: 2, title: "인터뷰에 응하지 않은 고객 10명 추가 섭외", owner: .me, state: .open, evidenceMs: 655_000, quote: nil),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: DS.Spacing.space2 + 2) {
                Text(Image(systemName: "checkmark.circle.fill"))
                    .font(.system(size: 15, weight: .semibold)) // design-token-exception: status glyph sized to the two-line title block, as PickyMeetingCardView does
                    .foregroundStyle(DS.Colors.success)
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: Fx.agenda).pickyFont(size: 14, weight: .semibold).foregroundStyle(DS.Colors.textPrimary)
                    Text(verbatim: "\(Fx.persona) · 18분").pickyFont(size: 11).foregroundStyle(DS.Colors.textSecondary)
                }
                Spacer(minLength: DS.Spacing.space2)
                Text(verbatim: L10n.t("meeting.card.openPage")).pickyFont(size: 11, weight: .semibold).foregroundStyle(DS.Colors.accentText)
            }
            .padding(DS.Spacing.space3 + 2)
            divider
            VStack(alignment: .leading, spacing: DS.Spacing.space2 + 2) {
                PickyMainAgentMarkdownText(markdown: summary, density: .compact)
                sectionTitle("피드백")
                PickyMainAgentMarkdownText(markdown: feedback, density: .compact)
                HStack(alignment: .center) {
                    sectionTitle(L10n.t("meeting.card.actions.title", Int64(actions.count)))
                    Spacer(minLength: DS.Spacing.space2)
                    PickyMeetingCardButton(title: PickyMeetingCardPolicy.handoffButtonTitle.text, symbol: "arrow.turn.up.right", role: .primary, action: {})
                }
                PickyMeetingActionListView(rows: actions, canOpenPickle: { _ in false }, onSetDone: { _, _ in }, onOpenPickle: { _ in }, onRetry: { _ in })
            }
            .padding(DS.Spacing.space3 + 2)
            divider
            HStack(spacing: DS.Spacing.space2) {
                Text(verbatim: "더 이야기하면 끝난 뒤 정리를 다시 써요.").pickyFont(size: 11).foregroundStyle(DS.Colors.textTertiary)
                Spacer(minLength: DS.Spacing.space2)
                PickyMeetingCardButton(title: "이어서 대화", symbol: "bubble.left.and.bubble.right", role: .secondary, action: {})
            }
            .padding(.horizontal, DS.Spacing.space3 + 2)
            .padding(.vertical, DS.Spacing.space2 + 2)
            divider
            PickyMeetingCardComposer(placeholder: L10n.t("meeting.card.composer.ask"), onSubmit: { _ in })
                .padding(DS.Spacing.space2 + 2)
        }
        .frame(width: PickyHUDDockLayout.detailWidth)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).fill(DS.Colors.surface1))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
    }

    private var divider: some View { Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1) }

    private func sectionTitle(_ text: String) -> some View {
        Text(verbatim: text).pickyFont(size: 11.5, weight: .semibold).foregroundStyle(DS.Colors.textPrimary)
    }
}

// MARK: - Hub: persona management

/// "상대 관리": the presets and the personas the user saved. A preset is copied to change it; a saved one is edited or deleted.
struct PersonaManagerSheet: View {
    private let saved = [
        Persona(id: "cfo", name: "깐깐한 CFO", line: "숫자와 현금흐름만 본다. 근거 없는 낙관에는 바로 되묻는다."),
        Persona(id: "mentor", name: "첫 직장 사수", line: "다정하지만 결론부터 말하라고 한다."),
    ]

    var body: some View {
        ModalChrome {
            PickyHubModalHeader(title: "상대 관리", onClose: {})
            VStack(alignment: .leading, spacing: Sp.related) {
                groupTitle("내가 만든 상대")
                VStack(spacing: 0) {
                    ForEach(Array(saved.enumerated()), id: \.element.id) { index, persona in
                        row(persona, isLast: index == saved.count - 1) {
                            PickyHubButton(title: "고치기", role: .secondary, titleIsLiteral: true, action: {}).fixedSize()
                            PickyHubInboxQuietIconButton(title: "삭제", systemImage: "trash", action: {})
                        }
                    }
                }
                .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: C.surface)
            }
            VStack(alignment: .leading, spacing: Sp.related) {
                groupTitle("기본 상대")
                VStack(spacing: 0) {
                    ForEach(Array(presets.enumerated()), id: \.element.id) { index, persona in
                        row(persona, isLast: index == presets.count - 1) {
                            PickyHubButton(title: "복사해서 고치기", role: .secondary, titleIsLiteral: true, action: {}).fixedSize()
                        }
                    }
                }
                .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: C.surface)
            }
            HStack(spacing: Sp.related) {
                PickyHubButton(title: "새 상대", role: .secondary, systemImage: "plus", titleIsLiteral: true, action: {})
                Spacer(minLength: 0)
                PickyHubButton(title: "닫기", role: .primary, titleIsLiteral: true, action: {})
            }
        }
    }

    private func groupTitle(_ text: String) -> some View {
        Tx(text, size: Ty.caption, weight: .semibold, color: C.textTertiary)
    }

    private func row<Trailing: View>(_ persona: Persona, isLast: Bool, @ViewBuilder trailing: () -> Trailing) -> some View {
        VStack(spacing: 0) {
            HStack(alignment: .center, spacing: Sp.related) {
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    Tx(persona.name, weight: .semibold, lines: 1)
                    Tx(persona.line, size: Ty.caption, color: C.textTertiary, lines: 1)
                }
                Spacer(minLength: Sp.related)
                trailing()
            }
            .padding(.horizontal, Sp.rowHorizontal)
            .padding(.vertical, Sp.rowVertical)
            if !isLast { Rectangle().fill(C.borderSoft).frame(height: 1) }
        }
    }
}

/// Editing one saved persona. The start sheet's quick form asks only for the description; this one has everything.
struct PersonaEditorSheet: View {
    var body: some View {
        ModalChrome {
            PickyHubModalHeader(title: "상대 고치기", onClose: {})
            PickyHubVaultField(title: "이름") { StaticLines(text: "깐깐한 CFO") }
            PickyHubVaultField(title: "어떤 상대인가요?", hint: "성격, 말투, 무엇을 캐묻는지 적어 주세요.") {
                StaticLines(text: "숫자와 현금흐름만 본다. 근거 없는 낙관에는 바로 되묻는다. 말은 짧고 건조하게 한다.", focused: true, minHeight: 54)
            }
            PickyHubVaultField(title: "대화를 여는 쪽", hint: "상대가 열면 아젠다를 듣고 첫 질문을 던져요.") {
                PickyHubVaultSegmentedControl(
                    options: [.init(value: true, title: "상대"), .init(value: false, title: "나")],
                    selection: .constant(true), accessibilityLabel: "대화를 여는 쪽")
            }
            PickyHubVaultField(title: "끝난 뒤 피드백", hint: "비워 두면 잘한 점과 고칠 점을 정리해요.") {
                StaticLines(text: "숫자 근거가 약했던 대목과, 질문에 바로 답하지 못한 대목을 짚어 준다.", minHeight: 40)
            }
            HStack(spacing: Sp.related) {
                PickyHubButton(title: "삭제", role: .danger, titleIsLiteral: true, action: {})
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, action: {})
                PickyHubButton(title: "저장", role: .primary, titleIsLiteral: true, action: {})
            }
        }
    }
}

struct PersonaDeleteDialog: View {
    var body: some View {
        PickyHubConfirmDialog(
            title: "'깐깐한 CFO'를 삭제할까요?",
            message: "상대 목록에서 사라져요. 이 상대와 나눈 지난 가상 회의는 그대로 남아요.",
            confirmTitle: "삭제", confirmTitleIsLiteral: true, onCancel: {}, onConfirm: {}
        ) { EmptyView() }
            .padding(Sp.cardInset)
            .frame(width: 420, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous).fill(C.modal))
            .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous).stroke(C.border, lineWidth: 1))
    }
}

// MARK: - Hub: meetings page with virtual meetings

enum HubFx {
    static let now = Date()
    static let durationMs = 1_085_000 // 18:05
    static let start = now.addingTimeInterval(-3 * 3_600)

    /// A virtual meeting. `source` is `.recorded` here: `virtual` does not exist yet.
    static func virtual(
        _ id: String, _ title: String, status: PickyMeetingStatus = .ready, hoursAgo: Double, minutes: Int = 18, total: Int = 2, done: Int = 0,
        unread: Bool = false
    ) -> PickyMeetingSummary {
        let start = now.addingTimeInterval(-hoursAgo * 3_600)
        let finished = status == .ready
        return PickyMeetingSummary(
            id: id, title: title, source: .recorded, status: status, startedAt: start,
            endedAt: finished ? start.addingTimeInterval(Double(minutes) * 60) : nil, durationMs: finished ? minutes * 60_000 : nil,
            visibleRunId: "run-1", transcriber: PickyMeetingTranscriber.apple,
            actionCounts: PickyMeetingActionCounts(total: total, open: total - done, handing: 0, running: 0, done: done),
            notesUnread: unread ? true : nil, bytes: 9_856_000, createdAt: start, updatedAt: start)
    }

    static let selected = virtual("v1", Fx.agenda, hoursAgo: 3)
    static let recorded: PickyMeetingSummary = {
        let start = now.addingTimeInterval(-27 * 3_600)
        return PickyMeetingSummary(
            id: "r1", title: "11월 가격 정책 회의", source: .recorded, status: .ready, startedAt: start, endedAt: start.addingTimeInterval(4_085),
            durationMs: 4_085_000, actionCounts: PickyMeetingActionCounts(total: 4, open: 3, handing: 0, running: 0, done: 1),
            createdAt: start, updatedAt: start)
    }()
    static let planned: PickyMeetingSummary = {
        let start = now.addingTimeInterval(20 * 3_600)
        return PickyMeetingSummary(
            id: "p1", title: "디자인 리뷰", source: .planned, status: .planned,
            event: PickyMeetingCalendarEvent(
                title: "디자인 리뷰", start: start, end: start.addingTimeInterval(3_600),
                attendees: [PickyMeetingAttendee(name: "마야"), PickyMeetingAttendee(name: "하르샤")]),
            createdAt: now)
    }()

    /// Which meetings are virtual, and with whom.
    static let personas = ["v1": Fx.persona, "v2": "면접관", "v3": "생각 정리 상대", "v4": "투자자", "v5": "깐깐한 CFO"]

    static let page = [planned, selected, virtual("v2", "프론트엔드 리드 모의면접", hoursAgo: 26, minutes: 41, total: 3, done: 1), recorded]
    static let states = [
        virtual("v3", "온보딩 개편 방향", status: .recording, hoursAgo: 0.2),
        virtual("v4", "시리즈 A 피치 리허설", status: .paused, hoursAgo: 1),
        virtual("v5", "내년 예산안 리허설", status: .summarizing, hoursAgo: 2),
        virtual("v1", Fx.agenda, hoursAgo: 3, unread: true),
        virtual("v2", "프론트엔드 리드 모의면접", hoursAgo: 26, minutes: 41, total: 3, done: 1),
        recorded,
    ]

    static let notes = PickyMeetingNotes(
        summary: "가격 20% 인상 가설을 반대 입장에서 따져 봤어요.\n\n- 인터뷰 응답자가 만족 고객에 치우쳤다는 반론에 답하지 못했어요.\n- 연동 기능이 가격보다 먼저라는 주장은 수치로 받아냈어요.",
        decisions: ["해지 설문으로 표본의 치우침을 확인한다"], runId: "run-1", createdAt: start)
    static let feedback = PickyMeetingNotes(
        summary: "- **버틴 논점**: 연동 기능이 가격보다 먼저라는 주장은 수치로 받아냈어요.\n- **무너진 논점**: 표본이 치우쳤다는 지적에는 근거가 없었어요.\n- **다음에는**: 반론을 듣고 바로 답하기보다, 어떤 데이터로 확인할지 먼저 말해 보세요.",
        decisions: [], runId: "run-1", createdAt: start)
    static let actions = [
        PickyMeetingAction(meetingId: "v1", number: 1, title: "해지 설문에서 가격을 이유로 든 비율 뽑기", owner: .me, status: .open, evidenceMs: 492_000, quote: "그 부분은 해지 설문 데이터를 봐야 할 것 같아요.", updatedAt: start),
        PickyMeetingAction(meetingId: "v1", number: 2, title: "인터뷰에 응하지 않은 고객 10명 추가 섭외", owner: .me, status: .open, evidenceMs: 655_000, updatedAt: start),
    ]
    static let segments: [PickyMeetingSegment] = {
        let lines: [(Int, Int, String)] = [
            (2_000, 2, "가격을 20% 올려도 이탈이 없을 거라고 하셨죠. 근거가 뭔가요?"),
            (11_000, 1, "지난 분기 인터뷰에서 열 명 중 여덟 명이 가격보다 연동 기능을 먼저 꼽았어요."),
            (24_000, 2, "인터뷰에 응한 고객은 이미 만족한 고객일 가능성이 높습니다. 응하지 않은 고객은 어떻게 볼 건가요?"),
            (492_000, 1, "그 부분은 해지 설문 데이터를 봐야 할 것 같아요. 가격을 이유로 든 비율이 따로 있어요."),
            (505_000, 2, "그 비율이 얼마면 인상을 미루겠습니까? 기준을 먼저 정하시죠."),
            (655_000, 1, "15%를 넘으면 미룰게요. 그리고 응하지 않은 고객 열 명을 더 만나 보겠습니다."),
        ]
        return lines.map { PickyMeetingSegment(startMs: $0.0, endMs: $0.0 + 8_000, voice: $0.1, text: $0.2) }
    }()
    static let run = PickyMeetingTranscriptRun(
        id: "run-1", meetingId: "v1", transcriber: PickyMeetingTranscriber.apple, state: .done, createdAt: start, finishedAt: start,
        voiceNames: [PickyMeetingVoiceName(voice: 1, me: true), PickyMeetingVoiceName(voice: 2, name: Fx.persona)])

    /// A silent file as long as the meeting, so the player shows the meeting's length.
    static func silentAudio(in directory: URL) throws -> String {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = directory.appendingPathComponent("system.caf")
        let rate = 8_000.0
        let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate, channels: 1, interleaved: true)!
        let file = try AVAudioFile(forWriting: url, settings: format.settings, commonFormat: .pcmFormatInt16, interleaved: true)
        let frames = AVAudioFrameCount(rate * Double(durationMs) / 1_000)
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames)!
        buffer.frameLength = frames
        try file.write(from: buffer)
        return url.path
    }
}

/// A virtual meeting's row in the list: the layout of `PickyHubMeetingRow`, with the conversation mark and the persona's name.
struct VirtualMeetingRow: View {
    let meeting: PickyMeetingSummary
    let persona: String
    let isSelected: Bool
    let now: Date

    private var isLive: Bool { meeting.status == .recording }

    private var meta: String {
        switch meeting.status {
        case .recording: "\(persona) · 대화 중"
        case .paused: "\(persona) · 잠시 멈춤"
        case .ready:
            [persona, PickyHubMeetingsPresentation.durationText(milliseconds: meeting.durationMs ?? 0),
             PickyHubMeetingsPresentation.actionProgressText(meeting.actionCounts)].joined(separator: " · ")
        default: [persona, PickyHubMeetingsPresentation.statusLabel(meeting)].compactMap { $0 }.joined(separator: " · ")
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: DS.Spacing.space2) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 5) {
                    if meeting.hasUnreadNotes { Circle().fill(C.action).frame(width: 7, height: 7) }
                    Text(Image(systemName: isLive ? "bubble.left.and.bubble.right.fill" : "bubble.left.and.bubble.right"))
                        .pickyFont(size: Ty.glyphSmall, weight: .semibold)
                        .foregroundColor(isLive ? C.danger : C.textTertiary)
                    Text(verbatim: meeting.title)
                        .pickyFont(size: Ty.bodySmall, weight: isSelected || meeting.hasUnreadNotes ? .semibold : .medium)
                        .foregroundColor(C.textPrimary)
                        .lineLimit(1)
                }
                Text(verbatim: meta).pickyFont(size: Ty.caption).foregroundColor(C.textTertiary).lineLimit(1)
            }
            Spacer(minLength: 4)
            Text(verbatim: PickyHubMeetingsPresentation.rowTime(meeting, now: now))
                .pickyFont(size: Ty.caption)
                .monospacedDigit()
                .foregroundColor(C.textTertiary)
                .fixedSize()
        }
        .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
        .padding(.vertical, DS.Spacing.space2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(isSelected ? C.navHighlight : Color.clear))
    }
}

/// The page's list with virtual meetings among the others. The search box is a still picture; the sections and the other rows are production.
struct MeetingsListProposal: View {
    let meetings: [PickyMeetingSummary]
    let selectedID: String?

    var body: some View {
        let now = HubFx.now
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Text(Image(systemName: "magnifyingglass")).pickyFont(size: Ty.glyph)
                Text(verbatim: L10n.t("hub.meetings.search.placeholder")).pickyFont(size: Ty.bodySmall)
                Spacer(minLength: 0)
            }
            .foregroundColor(C.textTertiary)
            .pickyHubInputChrome(isFocused: false)
            .padding(.bottom, DS.Spacing.space2)
            ForEach(PickyHubMeetingsPresentation.sections(meetings, now: now)) { section in
                Text(verbatim: PickyHubMeetingsPresentation.sectionTitle(section.kind, now: now))
                    .pickyFont(size: Ty.caption, weight: .semibold)
                    .foregroundColor(C.textTertiary)
                    .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
                    .padding(.top, DS.Spacing.space3)
                ForEach(section.meetings) { meeting in
                    if let persona = HubFx.personas[meeting.id] {
                        VirtualMeetingRow(meeting: meeting, persona: persona, isSelected: meeting.id == selectedID, now: now)
                    } else {
                        PickyHubMeetingRow(meeting: meeting, isSelected: meeting.id == selectedID, now: now) {}
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .padding(DS.Spacing.space2)
    }
}

/// A finished virtual meeting's detail. The header copies `PickyHubMeetingDetailView`'s (its tab buttons are private) and adds
/// "이어서 대화"; under it the transcript tab is the production view, and the notes tab is put together from production parts with the
/// feedback between the notes and the actions.
struct VirtualDetailPane: View {
    let tab: PickyHubMeetingDetailTab
    let isCompact: Bool
    var audioPath: String? = nil
    private let summary = HubFx.selected

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header.padding(.bottom, Sp.field)
            Rectangle().fill(C.borderSoft).frame(height: 1)
            content.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        .padding(Sp.cardInset)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: summary.title).pickyFont(size: Ty.cardTitle, weight: .semibold).foregroundColor(C.textPrimary)
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(Image(systemName: "bubble.left.and.bubble.right")).pickyFont(size: Ty.glyphSmall, weight: .medium)
                Text(verbatim: "\(PickyHubMeetingsPresentation.headerMeta(summary)) · \(Fx.persona) · 핸즈프리").fixedSize(horizontal: false, vertical: true)
            }
            .pickyFont(size: Ty.caption)
            .foregroundColor(C.textTertiary)
            HStack(spacing: 4) {
                ForEach(PickyHubMeetingDetailTab.allCases, id: \.self) { candidate in
                    Text(verbatim: L10n.t(candidate.titleKey.key))
                        .fixedSize()
                        .pickyFont(size: Ty.bodySmall, weight: candidate == tab ? .semibold : .regular)
                        .foregroundColor(candidate == tab ? C.textPrimary : C.textSecondary)
                        .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
                        .frame(minHeight: PickyHubTheme.Control.minimumHeight)
                        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                            .fill(candidate == tab ? C.navHighlight : .clear))
                }
                Spacer(minLength: 0)
                // The narrowest window has no room for a third control beside the tabs: there "이어서 대화" is the first entry of the ⋯ menu.
                if !isCompact {
                    PickyHubButton(title: "이어서 대화", role: .secondary, systemImage: "bubble.left.and.bubble.right", titleIsLiteral: true, action: {}).fixedSize()
                }
                PickyHubInboxQuietIconButton(title: L10n.t("hub.meetings.copyLink"), systemImage: "link", action: {})
                PickyHubInboxQuietIconButton(title: "더 보기", systemImage: "ellipsis", action: {})
            }
        }
    }

    @ViewBuilder private var content: some View {
        switch tab {
        case .notes: notes
        case .transcript:
            PickyHubMeetingTranscriptView(
                summary: summary, runs: [HubFx.run], actions: HubFx.actions, audioPaths: audioPath.map { [$0] } ?? [],
                // The stacked lines of a narrow pane, at every width: the 64pt speaker column of the wide one cuts a persona's name.
                focus: .constant(nil), isCompact: true, busy: [],
                load: { _ in HubFx.segments }, onUseTranscript: { _ in }, onCopyLink: { _ in }, onNameVoice: { _, _, _, _ in },
                onLeaveAfterNaming: {}, isRewritingNotes: false, onSummarizeAgain: {})
        case .info: info
        }
    }

    private var notes: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: Sp.field) {
                PickyReadingText(blocks: PickyHubMeetingsPresentation.notesBlocks(HubFx.notes), style: .hubReading)
                VStack(alignment: .leading, spacing: 6) {
                    sectionLabel("피드백")
                    PickyReadingText(blocks: PickyHubMeetingsPresentation.notesBlocks(HubFx.feedback), style: .hubReading)
                }
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .center) {
                        sectionLabel(L10n.t("hub.meetings.actions.title", HubFx.actions.count))
                        Spacer(minLength: 8)
                        PickyHubButton(title: "hub.meetings.actions.handOff", role: .primary, systemImage: "arrow.turn.up.right", action: {})
                    }
                    PickyHubMeetingActionList(
                        actions: HubFx.actions, isCompact: isCompact, canOpenPickle: { _ in false }, onToggleDone: { _, _ in },
                        onRemove: { _ in }, onRetry: { _ in }, onOpenPickle: { _ in })
                }
            }
            .padding(.vertical, Sp.field)
            Spacer(minLength: 0)
            HStack {
                Text(verbatim: L10n.t("hub.meetings.ask.placeholder")).pickyFont(size: Ty.bodySmall).foregroundColor(C.textTertiary).lineLimit(1)
                Spacer(minLength: 0)
            }
            .pickyHubInputChrome(isFocused: false)
        }
    }

    /// The facts of a virtual meeting, in the row shape of the production info tab (its `infoRow` is private).
    private var info: some View {
        VStack(spacing: 0) {
            infoRow("상대", Fx.persona, hint: "내 주장의 반대편에서 근거를 요구해요.")
            infoRow("말하는 방식", "핸즈프리")
            infoRow(L10n.t("hub.meetings.info.time"), PickyHubMeetingsPresentation.headerMeta(summary))
            infoRow("받아쓰기", "Apple (이 Mac)", hint: "내 말만 받아써요. 상대의 말은 쓴 글 그대로예요.")
            infoRow("녹음", "두 목소리 · 9.4MB", link: "녹음 삭제", showsDivider: false)
        }
        .padding(.vertical, Sp.related)
    }

    private func infoRow(_ label: String, _ value: String, hint: String? = nil, link: String? = nil, showsDivider: Bool = true) -> some View {
        VStack(spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: Sp.field) {
                Tx(label, color: C.textTertiary, lines: 1).frame(width: 72, alignment: .leading)
                VStack(alignment: .leading, spacing: 4) {
                    Tx(value)
                    if let hint { Tx(hint, size: Ty.caption, color: C.textTertiary) }
                }
                Spacer(minLength: Sp.related)
                if let link { Tx(link, weight: .medium, color: C.link, lines: 1) }
            }
            .padding(.vertical, Sp.rowVertical)
            if showsDivider { Rectangle().fill(C.borderSoft).frame(height: 1) }
        }
    }

    private func sectionLabel(_ text: String) -> some View {
        Text(verbatim: text).pickyFont(size: Ty.caption, weight: .semibold).foregroundColor(C.textTertiary)
    }
}

enum HubLayout {
    /// The detail pane of the meetings page: the window minus the sidebar, the page margins, the list, and its divider.
    static func paneWidth(window: CGFloat) -> CGFloat {
        window - PickyHubTheme.Layout.sidebarWidth - PickyHubTheme.Layout.contentHorizontalPadding * 2 - listWidth(window: window) - 1
    }

    static func listWidth(window: CGFloat) -> CGFloat { window < 900 ? 220 : 280 }
}

/// The whole meetings page: header, list, and the selected virtual meeting.
struct MeetingsPageScene: View {
    let window: CGFloat
    private var compact: Bool { window < 900 }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PageHeaderScene(compact: compact).padding(.bottom, Sp.group)
            HStack(spacing: 0) {
                MeetingsListProposal(meetings: HubFx.page, selectedID: "v1").frame(width: HubLayout.listWidth(window: window))
                Rectangle().fill(C.borderSoft).frame(width: 1)
                VirtualDetailPane(tab: .notes, isCompact: compact)
            }
            .frame(maxHeight: .infinity)
            .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
            .pickyHubCard(fill: C.canvas)
        }
        .padding(.horizontal, PickyHubTheme.Layout.contentHorizontalPadding)
        .padding(.top, PickyHubTheme.Layout.contentTopPadding)
        .padding(.bottom, PickyHubTheme.Layout.contentHorizontalPadding)
        .frame(width: window - PickyHubTheme.Layout.sidebarWidth, height: compact ? 980 : 720, alignment: .topLeading)
        .background(C.canvas)
    }
}

struct DetailPaneScene: View {
    let tab: PickyHubMeetingDetailTab
    var audioPath: String? = nil
    var height: CGFloat = 520

    var body: some View {
        VirtualDetailPane(tab: tab, isCompact: false, audioPath: audioPath)
            .frame(width: HubLayout.paneWidth(window: 1_020), height: height, alignment: .topLeading)
            .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
            .pickyHubCard(fill: C.canvas)
    }
}

struct ListStatesScene: View {
    var body: some View {
        MeetingsListProposal(meetings: HubFx.states, selectedID: nil)
            .frame(width: 280, height: 420, alignment: .topLeading)
            .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
            .pickyHubCard(fill: C.canvas)
    }
}

// MARK: - Horizontal dock

/// The glyph of `VirtualDockRow`, for the horizontal rail's cell.
struct VirtualGlyph: View {
    let state: RowState
    let side: CGFloat

    var body: some View {
        Text(Image(systemName: state.symbol))
            .font(.system(size: (side * 0.5).rounded(), weight: .semibold)) // design-token-exception: glyph sized to the status-glyph slot, as PickyHUDDockMeetingGlyph does
            .foregroundStyle(state.tone.glyphColor)
            .overlay(alignment: .topTrailing) {
                if state.live { Circle().fill(DS.Colors.destructive).frame(width: 6, height: 6).offset(x: 3, y: -1) }
            }
            .frame(height: side)
    }
}

/// The name row of the horizontal dock while the pointer is on the meeting's cell: the layout of `PickyHUDDockMeetingNameRow`.
/// The row is already an answer to the pointer, so its buttons show at once.
struct VirtualNameRow: View {
    let state: RowState
    let metrics: PickyHUDDockMetrics

    var body: some View {
        HStack(spacing: DS.Spacing.space2) {
            Text(verbatim: Fx.agenda)
                .pickyFont(size: metrics.pickleTitleFontSize, weight: .semibold)
                .foregroundStyle(DS.Colors.textPrimary)
                .lineLimit(1)
                .layoutPriority(1)
            Group {
                if let words = state.words {
                    HStack(spacing: 0) {
                        Text(verbatim: "\(state.detail) · ").monospacedDigit().fixedSize()
                        Text(verbatim: words).lineLimit(1).truncationMode(.head).frame(maxWidth: 160, alignment: .leading)
                    }
                } else {
                    Text(verbatim: state.detail).monospacedDigit().lineLimit(1)
                }
            }
            .font(PickyHUDTypography.meta)
            .foregroundStyle(state.tone.detailColor)
            Spacer(minLength: DS.Spacing.space1)
            RowButtons(buttons: state.buttons, height: metrics.rowActionSide + 4).fixedSize()
        }
    }
}

struct HorizontalDockScene: View {
    private let metrics = PickyHUDDockMetrics(preset: .large)
    private let states: [(String, RowState)] = [
        ("듣는 중", .listening), ("상대가 말하는 중", .speaking), ("눌러서 말하기, 누르기 전", .pushToTalkIdle),
        ("잠시 멈춤", .paused), ("말이 없어서 스스로 멈춤", .autoPaused),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ForEach(Array(states.enumerated()), id: \.offset) { _, entry in
                VStack(alignment: .leading, spacing: 6) {
                    caption(entry.0)
                    strip(entry.1) { VirtualNameRow(state: entry.1, metrics: metrics) }
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                caption("정리됨 (지금 화면 그대로)")
                strip(nil) {
                    PickyHUDDockMeetingNameRow(
                        presentation: PickyHUDDockMeetingPresentation(meetingID: "v1", title: Fx.agenda, phase: .ready(actionCount: 2)), metrics: metrics)
                }
            }
        }
    }

    /// A piece of the horizontal dock: the name row above, the meeting's cell at the start of the rail below it.
    private func strip<Row: View>(_ state: RowState?, @ViewBuilder row: () -> Row) -> some View {
        let side = metrics.rowGlyphSide + 14
        return VStack(alignment: .leading, spacing: 6) {
            row().frame(width: 420, height: metrics.rowActionSide + 4)
            HStack(spacing: 6) {
                Group {
                    if let state {
                        VirtualGlyph(state: state, side: (side * 0.6).rounded())
                    } else {
                        PickyHUDDockMeetingGlyph(
                            content: PickyHUDDockMeetingPolicy.content(
                                for: PickyHUDDockMeetingPresentation(meetingID: "v1", title: Fx.agenda, phase: .ready(actionCount: 2))),
                            side: (side * 0.6).rounded())
                    }
                }
                .frame(width: side, height: side)
                .background(RoundedRectangle(cornerRadius: metrics.rowCornerRadius, style: .continuous)
                    .fill((state?.tone ?? .success).tint.opacity(0.20)))
                ForEach(0..<4, id: \.self) { _ in
                    Circle().fill(DS.Colors.surface3).frame(width: side * 0.6, height: side * 0.6).frame(width: side, height: side)
                }
                Spacer(minLength: 0)
            }
        }
        .padding(8) // design-token-exception: dock strip fixture, as in PickyMeetingHUDRenderGalleryTests
        .frame(width: 436)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(DS.Colors.surface1)) // design-token-exception: dock strip fixture copied from PickyMeetingHUDRenderGalleryTests.dockStrip
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1)) // design-token-exception: dock strip fixture copied from PickyMeetingHUDRenderGalleryTests.dockStrip
    }
}

// MARK: - Dock: New menu

/// The top of the dock's New popover (`PickyRecentPickleFolderPickerView`) with the virtual meeting entry under the recording one.
/// The folder rows copy the private `PickyRecentPickleFolderRow`.
struct NewMenuScene: View {
    /// A virtual meeting is running: its entry opens it, and the recording entry is off, since only one of the two uses the microphone.
    let isTalking: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: "새로 만들기").pickyFont(size: 14, weight: .medium).foregroundStyle(DS.Colors.textPrimary)
            entry(symbol: "mic", title: L10n.t("dock.newMenu.meeting.start"), dimmed: isTalking)
            if isTalking {
                entry(symbol: "bubble.left.and.bubble.right.fill", title: "가상 회의 열기", timer: Fx.timer, live: true)
            } else {
                entry(symbol: "bubble.left.and.bubble.right", title: "가상 회의 시작")
            }
            Divider()
            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: "폴더를 고르면 그 폴더에서 피클이 시작돼요").pickyFont(size: 11).foregroundStyle(DS.Colors.textTertiary)
                group("pin.fill", "고정됨")
                folder("picky", "/Users/me/work", pinned: true)
                Divider()
                group("clock", "최근")
                folder("billing", "/Users/me/work", pinned: false)
                folder("landing", "/Users/me/work", pinned: false)
            }
            Divider()
            entry(symbol: "folder.badge.plus", title: L10n.t("dock.recentFolders.chooseFolder"))
            entry(symbol: "square.stack.3d.up", title: L10n.t("dock.recentFolders.newGroup"))
        }
        .padding(14) // design-token-exception: the popover's inset, as PickyRecentPickleFolderPickerView has it
        .frame(width: 286)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(DS.Colors.surface1)) // design-token-exception: popover fixture copied from PickyMeetingHUDRenderGalleryTests.newMenu
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1)) // design-token-exception: popover fixture copied from PickyMeetingHUDRenderGalleryTests.newMenu
    }

    private func entry(symbol: String, title: String, timer: String? = nil, live: Bool = false, dimmed: Bool = false) -> some View {
        HStack(spacing: 6) {
            Text(Image(systemName: symbol)).foregroundStyle(live ? DS.Colors.destructive : DS.Colors.accentText)
            Text(verbatim: title).foregroundStyle(DS.Colors.accentText)
            if let timer { Text(verbatim: timer).monospacedDigit().foregroundStyle(DS.Colors.destructiveText) }
        }
        .pickyFont(size: 13)
        .frame(maxWidth: .infinity, minHeight: 28)
        .padding(.vertical, 2) // design-token-exception: the entry's inset, as PickyRecentPickleFolderPickerView has it
        .opacity(dimmed ? 0.4 : 1)
    }

    private func group(_ symbol: String, _ title: String) -> some View {
        HStack(spacing: 6) {
            Text(Image(systemName: symbol))
            Text(verbatim: title)
        }
        .pickyFont(size: 11, weight: .medium)
        .foregroundStyle(DS.Colors.textTertiary)
    }

    private func folder(_ name: String, _ parent: String, pinned: Bool) -> some View {
        HStack(spacing: 9) {
            Text(Image(systemName: pinned ? "folder.fill" : "folder"))
                .pickyFont(size: 14, weight: .medium)
                .foregroundStyle(DS.Colors.accentText)
                .frame(width: 22, height: 22)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: name).pickyFont(size: 13, weight: .medium).foregroundStyle(DS.Colors.textPrimary)
                Text(verbatim: parent).pickyFont(size: 11).foregroundStyle(DS.Colors.textSecondary)
            }
            Spacer(minLength: 0)
        }
        .padding(.leading, 8) // design-token-exception: the folder row's inset, as PickyRecentPickleFolderRow has it
        .padding(.vertical, 7) // design-token-exception: the folder row's inset, as PickyRecentPickleFolderRow has it
    }
}

struct NewMenuPairScene: View {
    var body: some View {
        HStack(alignment: .top, spacing: 24) {
            VStack(alignment: .leading, spacing: 6) {
                caption("지금 화면")
                PickyRecentPickleFolderPickerView(
                    isPresented: .constant(true), pinnedPickleCwds: ["/Users/me/work/picky"],
                    recentPickleCwds: ["/Users/me/work/billing", "/Users/me/work/landing"],
                    onCreatePickleInRecentFolder: { _ in }, onChooseFolder: {}, onRemoveRecentPickleFolder: { _ in },
                    onPinPickleFolder: { _ in }, onUnpinPickleFolder: { _ in }, onReorderPinnedPickleFolders: { _ in },
                    availableSessionsForGroupCreation: [], onCreateGroup: { _, _, _ in },
                    meetingEntry: PickyNewMenuMeetingEntry(state: .idle))
                    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(DS.Colors.surface1)) // design-token-exception: popover fixture copied from PickyMeetingHUDRenderGalleryTests.newMenu
                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1)) // design-token-exception: popover fixture copied from PickyMeetingHUDRenderGalleryTests.newMenu
            }
            VStack(alignment: .leading, spacing: 6) { caption("제안: 평소"); NewMenuScene(isTalking: false) }
            VStack(alignment: .leading, spacing: 6) { caption("제안: 가상 회의 중"); NewMenuScene(isTalking: true) }
        }
    }
}

// MARK: - Render

struct SceneSpec {
    let id: String
    let title: String
    let note: String
    let view: AnyView
    let hub: Bool
    /// The scene sets its own frame (a page or a pane): it is not put in the 720pt Hub column.
    var sized = false
}

@main struct Render {
    @MainActor static func main() throws {
        let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)

        let volatile = TalkLine(id: 4, mine: true, text: "그 부분은 해지 설문 데이터를", isFinal: false)
        let audioDirectory = FileManager.default.temporaryDirectory.appendingPathComponent("PickyVirtualMeetingMockup-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: audioDirectory) }
        let audio = try HubFx.silentAudio(in: audioDirectory)
        let specs: [SceneSpec] = [
            .init(id: "01-page-header", title: "회의 페이지: 가상 회의 버튼",
                  note: "회의 페이지 머리에 '가상 회의' 버튼을 둡니다. 이 페이지에서 지금 무언가를 시작하는 유일한 버튼이라 주 버튼으로 그렸습니다. 760pt 창 기준이라 도우미와 설정은 아이콘만 보입니다.",
                  view: AnyView(PageHeaderScene()), hub: true),
            .init(id: "10-sheet-default", title: "시작 시트: 기본",
                  note: "아젠다만 쓰면 시작할 수 있습니다. 상대는 '생각 정리 상대'가 기본이고, 말하는 방식은 마지막에 쓴 것을 기억합니다.",
                  view: AnyView(StartSheet(selected: "partner", mode: .pushToTalk, agenda: "유료 플랜 가격을 20% 올려도 되는지", context: nil)), hub: true),
            .init(id: "11-sheet-filled", title: "시작 시트: 상대와 자료를 정했을 때",
                  note: "고른 상대가 어떻게 말하는지 칩 아래 한 줄로 보입니다. 저장해 둔 상대('깐깐한 CFO')는 프리셋 뒤에 나옵니다. 링크는 대화를 시작하면서 읽고, 다 읽기 전에도 대화는 시작됩니다.",
                  view: AnyView(StartSheet(
                    selected: "devil", mode: .handsFree, agenda: "유료 플랜 가격을 20% 올려도 되는지",
                    context: "지난 분기 고객 인터뷰 10건을 근거로 삼고 있어요.\nhttps://www.notion.so/orbitlab/pricing-interviews-q3",
                    saved: Persona(id: "cfo", name: "깐깐한 CFO", line: "숫자와 현금흐름만 본다. 근거 없는 낙관에는 바로 되묻는다."))), hub: true),
            .init(id: "12-sheet-custom", title: "시작 시트: 상대 직접 만들기",
                  note: "'직접 만들기'를 고르면 설명 칸이 열립니다. '다음에도 쓰게 저장'을 켜고 이름을 붙이면 다음부터 상대 목록에 나옵니다. 끄면 이번 대화에만 씁니다.",
                  view: AnyView(StartSheet(selected: "new", mode: .pushToTalk, agenda: "내년 예산안 리허설", context: nil)), hub: true),
            .init(id: "20-dock-rows-small", title: "도크 가상 회의 행: S",
                  note: "S와 M은 한 줄이라 상태는 아이콘이 말합니다(마이크, 파형, 점 세 개). 마이크가 열려 있을 때만 빨간색입니다. 포인터를 올리면 버튼이 나오고, S에서는 '대화 끝내기'가 아이콘으로 접힙니다.",
                  view: AnyView(DockRowsScene(preset: .small)), hub: false),
            .init(id: "21-dock-rows-medium", title: "도크 가상 회의 행: M", note: "기본 크기.", view: AnyView(DockRowsScene(preset: .medium)), hub: false),
            .init(id: "22-dock-rows-large", title: "도크 가상 회의 행: L",
                  note: "L은 둘째 줄에 상태를 씁니다. Picky가 말하는 동안에는 마지막 말이 보입니다.",
                  view: AnyView(DockRowsScene(preset: .large)), hub: false),
            .init(id: "30-card-listening", title: "회의 카드: 듣는 중 (핸즈프리)",
                  note: "도크 행을 누르면 열리는 카드. 받아쓰는 중인 내 말은 흐리게 보입니다. 아래 칸에 글로 써도 내 말로 들어가고 Picky는 목소리로 답합니다.",
                  view: AnyView(ConversationCard(floor: .listening, mode: .handsFree, lines: talk + [volatile])), hub: false),
            .init(id: "31-card-speaking", title: "회의 카드: Picky가 말하는 중 (핸즈프리)",
                  note: "끼어드는 방법을 상태 줄이 말합니다.",
                  view: AnyView(ConversationCard(floor: .speaking, mode: .handsFree, lines: talk)), hub: false),
            .init(id: "32-card-start", title: "회의 카드: 막 시작했을 때 (눌러서 말하기, 자료 읽는 중)",
                  note: "자료를 다 읽기 전에 대화가 시작됩니다. 눌러서 말하기에서는 누르기 전까지 마이크가 꺼져 있어 아이콘과 시간이 회색입니다.",
                  view: AnyView(ConversationCard(floor: .pushToTalkIdle, mode: .pushToTalk, lines: Array(talk.prefix(1)), materialsReading: 2)), hub: false),
            .init(id: "33-card-auto-paused", title: "회의 카드: 말이 없어서 스스로 멈춤",
                  note: "핸즈프리에서 5분 동안 말이 없으면 멈춥니다. 멈춘 동안에는 글 입력 칸을 숨깁니다.",
                  view: AnyView(ConversationCard(floor: .paused(auto: true), mode: .handsFree, lines: talk)), hub: false),
            .init(id: "23-dock-horizontal", title: "가로 도크: 가상 회의 칸과 이름 줄",
                  note: "가로 도크에서는 맨 앞 칸에 아이콘만 서고, 칸에 포인터를 올리면 위 이름 줄에 제목, 상태, 버튼이 나옵니다. 이름 줄은 이미 포인터에 답한 것이라 버튼이 바로 보입니다.",
                  view: AnyView(HorizontalDockScene()), hub: false),
            .init(id: "24-dock-new-menu", title: "도크 '새로 만들기': 가상 회의 항목",
                  note: "'회의 기록 시작' 아래에 '가상 회의 시작'을 둡니다. 누르면 Hub의 시작 시트가 열립니다. 가상 회의 중에는 같은 자리가 '가상 회의 열기'가 되고, 마이크를 함께 쓸 수 없는 회의 기록은 흐려집니다.",
                  view: AnyView(NewMenuPairScene()), hub: false),
            .init(id: "34-card-finished", title: "회의 카드: 끝난 뒤",
                  note: "정리와 할 일은 지금 회의 카드와 같고, 그 사이에 피드백이 들어갑니다. '이어서 대화'로 끝난 회의를 다시 엽니다.",
                  view: AnyView(FinishedCard()), hub: false),
            .init(id: "40-page-notes", title: "회의 페이지: 끝난 가상 회의 (1020pt 창)",
                  note: "목록에서 가상 회의는 말풍선 표시와 상대 이름으로 구분됩니다. 상세 머리에 '이어서 대화'가 있고, 정리와 할 일 사이에 피드백이 들어갑니다.",
                  view: AnyView(MeetingsPageScene(window: 1_020)), hub: true, sized: true),
            .init(id: "41-page-notes-compact", title: "회의 페이지: 끝난 가상 회의 (760pt 창)",
                  note: "가장 좁은 창에서는 머리에 자리가 없어 '이어서 대화'가 ⋯ 메뉴의 첫 항목으로 들어갑니다.",
                  view: AnyView(MeetingsPageScene(window: 760)), hub: true, sized: true),
            .init(id: "42-detail-transcript", title: "상세: 전사 탭",
                  note: "production 전사 탭입니다. 화자 자리에 상대 이름이 들어가고, 재생 막대로 두 목소리를 함께 다시 듣습니다. 넓은 창의 64pt 화자 칸은 긴 상대 이름을 자르므로, 가상 회의는 시각과 화자를 말 위 한 줄에 두는 좁은 창의 배치를 늘 씁니다.",
                  view: AnyView(DetailPaneScene(tab: .transcript, audioPath: audio)), hub: true, sized: true),
            .init(id: "43-detail-info", title: "상세: 정보 탭",
                  note: "일정, 참석자, 화자 수 대신 상대와 말하는 방식을 보여 줍니다.",
                  view: AnyView(DetailPaneScene(tab: .info, height: 410)), hub: true, sized: true),
            .init(id: "44-list-states", title: "회의 목록: 가상 회의의 상태",
                  note: "대화 중(빨간 말풍선), 잠시 멈춤, 정리하는 중, 안 읽은 정리(파란 점), 읽은 정리. 마지막 줄은 녹음한 회의입니다.",
                  view: AnyView(ListStatesScene()), hub: true, sized: true),
            .init(id: "50-persona-manager", title: "상대 관리",
                  note: "시작 시트의 '상대 관리'로 엽니다. 내가 만든 상대는 고치거나 지우고, 기본 상대는 복사해서 고칩니다.",
                  view: AnyView(PersonaManagerSheet()), hub: true),
            .init(id: "51-persona-editor", title: "상대 고치기",
                  note: "시작 시트의 빠른 만들기는 설명만 묻고, 여기서는 대화를 여는 쪽과 피드백에서 볼 것까지 정합니다.",
                  view: AnyView(PersonaEditorSheet()), hub: true),
            .init(id: "52-persona-delete", title: "상대 삭제 확인",
                  note: "production PickyHubConfirmDialog. 지난 가상 회의는 남는다고 말합니다.",
                  view: AnyView(PersonaDeleteDialog()), hub: true),
        ]

        var manifest: [[String: Any]] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for spec in specs {
                for light in [false, true] { try render(spec, light: light, fontScale: 1, output: output, manifest: &manifest) }
            }
            try render(specs[2], light: false, fontScale: 1.3, output: output, manifest: &manifest)
            try render(specs[7], light: false, fontScale: 1.3, output: output, manifest: &manifest)
        }
        try JSONSerialization.data(withJSONObject: [
            "renderer": "SwiftUI proposal / production PickyHubButton, PickyHubModalHeader, PickyHubVaultField, PickyHubVaultSegmentedControl, PickyHUDDockMeetingRow, PickyMeetingCardButton, PickyMeetingCardComposer, PickyMeetingActionListView, DS",
            "scenes": manifest,
        ], options: [.prettyPrinted, .sortedKeys])
            .write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
        print("Rendered \(manifest.count) SwiftUI scenes. No Picky app launch or daemon connection.")
    }

    @MainActor static func render(_ spec: SceneSpec, light: Bool, fontScale: CGFloat, output: URL, manifest: inout [[String: Any]]) throws {
        let hubWidth: CGFloat = 720
        let base = spec.view
            .environment(\.pickyHubContentWidth, hubWidth)
            .frame(width: spec.hub && !spec.sized ? hubWidth : nil, alignment: .topLeading)
            .padding(DS.Spacing.space6)
            .background(spec.hub ? PickyHubTheme.Colors.canvas : (light ? Color(hex: "#E9ECF2") : Color(hex: "#0E1013")))
            .environment(\.pickyAppFontScale, fontScale)
            .environment(\.locale, Locale(identifier: "ko"))
            .environment(\.colorScheme, light ? .light : .dark)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let host = NSHostingView(rootView: base)
        host.appearance = NSAppearance(named: light ? .aqua : .darkAqua)
        host.layoutSubtreeIfNeeded()
        let fit = host.fittingSize
        let size = CGSize(width: ceil(fit.width), height: ceil(fit.height))
        guard size.width > 0, size.height > 0 else { throw NSError(domain: "Invalid geometry \(spec.id) \(size)", code: 1) }
        let view = base.frame(width: size.width, height: size.height, alignment: .topLeading)
        let bitmap = PickyRenderGalleryRasterizer.rasterize(view, logicalSize: size, scale: 2, appearance: light ? .aqua : .darkAqua, settlesLayout: spec.sized)!
        let png = bitmap.representation(using: .png, properties: [:])!
        let suffix = fontScale == 1 ? "" : "-130"
        let name = "\(spec.id)-\(light ? "light" : "dark")\(suffix).png"
        try png.write(to: output.appendingPathComponent(name), options: .atomic)
        manifest.append(["id": spec.id + suffix, "title": spec.title + (fontScale == 1 ? "" : " (글자 130%)"), "note": spec.note, "file": name,
            "appearance": light ? "light" : "dark", "width": size.width, "height": size.height,
            "scale": fontScale, "pixelWidth": bitmap.pixelsWide, "pixelHeight": bitmap.pixelsHigh])
        print("\(name): \(Int(size.width))×\(Int(size.height))pt")
    }
}
