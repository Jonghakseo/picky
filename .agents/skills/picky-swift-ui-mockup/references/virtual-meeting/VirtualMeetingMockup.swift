import AppKit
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
    var body: some View {
        HStack(alignment: .top, spacing: Sp.field) {
            VStack(alignment: .leading, spacing: Sp.related) {
                Text(verbatim: L10n.t("hub.nav.meetings"))
                    .pickyFont(size: Ty.pageTitle, weight: .semibold)
                    .tracking(-0.8)
                    .foregroundColor(C.textPrimary)
                Tx(L10n.t("hub.meetings.subtitle.compact"), size: Ty.body, color: C.textSecondary)
            }
            Spacer(minLength: 0)
            HStack(spacing: Sp.related) {
                quiet("wand.and.stars")
                quiet("gearshape")
                PickyHubButton(title: "hub.meetings.import", role: .secondary, systemImage: "square.and.arrow.down", action: {}).fixedSize()
                PickyHubButton(title: "가상 회의", role: .primary, systemImage: "bubble.left.and.bubble.right", titleIsLiteral: true, action: {}).fixedSize()
            }
        }
    }

    private func quiet(_ symbol: String) -> some View {
        Text(Image(systemName: symbol))
            .pickyFont(size: Ty.glyph, weight: .medium)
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
            PickyHubVaultField(title: "상대", hint: selected == "new" ? nil : people.first { $0.id == selected }?.line) {
                // Rows of four stand in for PickyHubWrappingHStack.
                VStack(alignment: .leading, spacing: Sp.related) {
                    ForEach(Array(stride(from: 0, to: chips.count, by: 4)), id: \.self) { start in
                        HStack(spacing: Sp.related) {
                            ForEach(chips[start..<min(start + 4, chips.count)]) { PersonaChip(title: $0.name, isOn: $0.id == selected) }
                        }
                    }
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
                    ? "말을 멈추면 Picky가 이어서 말해요. Picky가 말하는 중에 말을 시작하면 멈추고 들어요."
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
                        "① 듣는 중 (핸즈프리, 마이크 켜짐)", "② Picky가 말하는 중 (마지막 말)", "③ 생각하는 중",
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
                Text(verbatim: "\(Fx.persona) · \(mode == .handsFree ? "핸즈프리" : "눌러서 말하기")")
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

    /// The lines of `PickyMeetingCardView.liveLines`, with the other side named Picky.
    private var talkLines: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(lines) { line in
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space2) {
                    ZStack(alignment: .leading) {
                        Text(verbatim: "Picky").hidden()
                        Text(verbatim: line.mine ? L10n.t("meeting.card.speaker.me") : "Picky")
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
        case .speaking: mode == .handsFree ? "Picky가 말하는 중이에요. 말을 시작하면 멈추고 들어요." : "Picky가 말하는 중이에요. 단축키를 누르면 멈추고 들어요."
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

// MARK: - Render

struct SceneSpec {
    let id: String
    let title: String
    let note: String
    let view: AnyView
    let hub: Bool
}

@main struct Render {
    @MainActor static func main() throws {
        let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)

        let volatile = TalkLine(id: 4, mine: true, text: "그 부분은 해지 설문 데이터를", isFinal: false)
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
                    context: "지난 분기 고객 인터뷰 10건을 근거로 삼고 있어요.\nhttps://www.notion.so/creatrip/pricing-interviews-q3",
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
            .init(id: "34-card-finished", title: "회의 카드: 끝난 뒤",
                  note: "정리와 할 일은 지금 회의 카드와 같고, 그 사이에 피드백이 들어갑니다. '이어서 대화'로 끝난 회의를 다시 엽니다.",
                  view: AnyView(FinishedCard()), hub: false),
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
            .frame(width: spec.hub ? hubWidth : nil, alignment: .topLeading)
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
        let bitmap = PickyRenderGalleryRasterizer.rasterize(view, logicalSize: size, scale: 2, appearance: light ? .aqua : .darkAqua)!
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
