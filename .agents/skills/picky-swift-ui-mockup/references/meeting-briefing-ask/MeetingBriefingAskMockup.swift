import AppKit
import SwiftUI
@testable import Picky

// Proposal only: the meeting briefing is no longer written by itself. A few minutes before the meeting the dock asks
// "브리핑 준비할까요?", and a switch in Settings > 회의 도우미 turns the old automatic behavior back on.
// Production code is unchanged.
//
// Reused production pieces
//   Hub: PickyHubSettingsCard, PickyHubSettingsRow (titleText init), PickyHubMenuPicker, PickyHubMeetingBriefingInstructionsRow,
//        pickySwitch(.hub), PickyHubTheme, PickyHubSettingsLayout.
//   Dock: PickyHUDDockMeetingRow (the "브리핑 있어요" row, unchanged), PickyHUDDockMailRow (today's arrival notice),
//         PickyHUDDockMeetingGlyph, PickyHUDDockMeetingLayout, PickyHUDDockCompactLanes, PickyHUDDockMetrics, DS, PickyHUDTypography.
//   Card: PickyMeetingCardView (the ready card, unchanged), PickyMeetingCardButton, PickyMeetingCardPolicy.metaLine,
//         PickyMainAgentMarkdownText.
// Drawn for this proposal: the asking, preparing, and failed dock rows (same layout as PickyHUDDockMeetingRow, new copy and
// buttons), the briefing section of the upcoming card in those states, and the new settings rows.

// MARK: - Fixtures

enum Fx {
    static let title = "디자인 리뷰"
    static let attendees = ["마야", "하르샤"]
    static let start = Date(timeIntervalSince1970: 1_777_780_800)
    static let preview = "지난 회의(10월 22일)에서 정한 것:\n- 온보딩은 B안으로 확정\n- 아이콘 세트 교체는 남은 할 일 1개\n오늘 정할 것: 색 토큰 이름, 출시 시점."
}

// MARK: - Proposed dock row

/// The new states of a planned meeting's dock row. `ready` is drawn by the production row.
enum AskPhase {
    /// "브리핑 준비할까요? · N분 뒤": the question leads, so a narrow row cuts the time, not the question.
    case ask(minutes: Int, canRecordNow: Bool)
    /// "브리핑 준비 중 · N분 뒤"
    case preparing(minutes: Int)
    /// "브리핑 못 만듦 · N분 뒤"
    case failed(minutes: Int)
}

struct ProposalButton: Identifiable {
    let id: String
    let title: String
    let symbol: String
    let prominent: Bool
}

struct ProposalRowContent {
    let tone: PickyHUDDockMeetingTone
    let detail: String
    let buttons: [ProposalButton]

    static func of(_ phase: AskPhase) -> ProposalRowContent {
        let decline = ProposalButton(id: "decline", title: L10n.t("meeting.dock.decline"), symbol: "xmark", prominent: false)
        let start = ProposalButton(id: "start", title: L10n.t("meeting.dock.startRecording"), symbol: "mic.fill", prominent: true)
        switch phase {
        case .ask(let minutes, let canRecordNow):
            // The prepare button takes the slot the "브리핑" button has today, so the row keeps its shape when the briefing is ready.
            // Before the record window it is the row's only real answer, so it is the prominent one.
            let prepare = ProposalButton(id: "prepare", title: "브리핑 준비", symbol: "sparkles", prominent: !canRecordNow)
            return ProposalRowContent(
                tone: .accent, detail: "브리핑 준비할까요? · \(minutes)분 뒤",
                buttons: canRecordNow ? [prepare, decline, start] : [decline, prepare])
        case .preparing(let minutes):
            return ProposalRowContent(tone: .accent, detail: "브리핑 준비 중 · \(minutes)분 뒤", buttons: [decline, start])
        case .failed(let minutes):
            let retry = ProposalButton(id: "retry", title: "다시 준비", symbol: "arrow.clockwise", prominent: false)
            return ProposalRowContent(tone: .caution, detail: "브리핑 못 만듦 · \(minutes)분 뒤", buttons: [retry, decline, start])
        }
    }

    /// The same glyph slot and tone as the production upcoming row.
    var glyphContent: PickyHUDDockMeetingContent {
        PickyHUDDockMeetingContent(
            tone: tone, glyph: .upcoming, title: Fx.title, detail: .text(PickyMeetingCopy("meeting.dock.upcoming", .count(10))),
            compactTimer: nil, buttons: [], needsDetailLine: true)
    }
}

/// The production row's layout (`PickyHUDDockMeetingRow`) with the proposal's copy and buttons.
struct ProposalDockMeetingRow: View {
    let phase: AskPhase
    let metrics: PickyHUDDockMetrics
    let hover: Bool
    @Environment(\.pickyAppFontScale) private var fontScale

    var body: some View {
        let content = ProposalRowContent.of(phase)
        let layout = PickyHUDDockCompactLayout(isExpanded: true, iconOnLeadingEdge: false)
        PickyHUDDockCompactLanes(layout: layout) {
            PickyHUDDockMeetingGlyph(content: content.glyphContent, side: metrics.rowGlyphSide + 7)
        } label: {
            ZStack(alignment: .leading) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: Fx.title)
                        .pickyFont(size: metrics.pickleTitleFontSize, weight: .medium)
                        .foregroundStyle(DS.Colors.textPrimary)
                        .lineLimit(1)
                    Text(verbatim: content.detail)
                        .font(PickyHUDTypography.meta)
                        .monospacedDigit()
                        .foregroundStyle(content.tone.detailColor)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .opacity(hover ? 0 : 1)
                if hover { ProposalButtons(buttons: content.buttons, height: metrics.rowActionSide + 4) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, layout.labelLeadingPadding(outer: metrics.rowHorizontalPadding))
            .padding(.trailing, layout.labelTrailingPadding(outer: metrics.rowHorizontalPadding))
        }
        .frame(height: PickyHUDDockMeetingLayout.rowHeight(metrics: metrics, fontScale: fontScale, needsDetailLine: true))
        .background(
            RoundedRectangle(cornerRadius: metrics.rowCornerRadius, style: .continuous)
                .fill(content.tone.tint.opacity(hover ? 0.20 : 0.10))
        )
    }
}

/// `PickyHUDDockMeetingButtons`' steps: all text, secondary ones as icons, all icons, tight icons.
struct ProposalButtons: View {
    let buttons: [ProposalButton]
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

    private func face(_ label: Text, _ spec: ProposalButton, padding: CGFloat) -> some View {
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

// MARK: - Dock scenes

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

func productionUpcoming(minutes: Int, briefing: Bool, canRecordNow: Bool = true) -> PickyHUDDockMeetingPresentation {
    PickyHUDDockMeetingPresentation(
        meetingID: "m2", title: Fx.title,
        phase: .upcoming(minutes: minutes, startsAt: Fx.start, hasBriefing: briefing, canRecordNow: canRecordNow))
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
                        ProposalDockMeetingRow(phase: .ask(minutes: 15, canRecordNow: false), metrics: metrics, hover: hover)
                        ProposalDockMeetingRow(phase: .ask(minutes: 10, canRecordNow: true), metrics: metrics, hover: hover)
                        ProposalDockMeetingRow(phase: .preparing(minutes: 9), metrics: metrics, hover: hover)
                        PickyHUDDockMeetingRow(presentation: productionUpcoming(minutes: 7, briefing: true), metrics: metrics)
                            .environment(\.pickyDockMeetingRowRenderHover, hover)
                        ProposalDockMeetingRow(phase: .failed(minutes: 6), metrics: metrics, hover: hover)
                    }
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                caption("행 순서")
                VStack(alignment: .leading, spacing: 5) {
                    ForEach(["① 기록 창 전에 묻기 (15분 전으로 설정)", "② 기록 창 안에서 묻기 (기본 10분 전)", "③ 준비 중", "④ 준비됨 (지금 화면 그대로)", "⑤ 못 만듦"], id: \.self) {
                        Text(verbatim: $0).pickyFont(size: 11).foregroundStyle(DS.Colors.textSecondary)
                    }
                }
            }
        }
    }
}

/// Today two rows tell the same arrival; with the proposal the meeting row alone says the briefing is ready.
struct NoticeStackScene: View {
    var body: some View {
        let metrics = PickyHUDDockMetrics(preset: .medium)
        HStack(alignment: .top, spacing: 24) {
            VStack(alignment: .leading, spacing: 6) {
                caption("지금: 수신함 도착 행 + 회의 행")
                dockPanel(metrics) {
                    PickyHUDDockMailRow(
                        presentation: PickyHUDDockMailPresentation(
                            itemID: "b1", title: "디자인 리뷰 브리핑", sourceLabel: L10n.t("hub.inbox.source.meeting.briefing"), othersCount: 0),
                        metrics: metrics)
                    Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1).padding(.horizontal, DS.Spacing.space2)
                    PickyHUDDockMeetingRow(presentation: productionUpcoming(minutes: 10, briefing: true), metrics: metrics)
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                caption("제안: 회의 행만")
                dockPanel(metrics) {
                    PickyHUDDockMeetingRow(presentation: productionUpcoming(minutes: 10, briefing: true), metrics: metrics)
                }
            }
        }
    }
}

// MARK: - Card

enum CardBriefing {
    case ask, preparing, failed
}

/// The upcoming card with the proposal's briefing section. Header and record row follow `PickyMeetingCardView`.
struct ProposalUpcomingCard: View {
    let briefing: CardBriefing
    let minutes: Int
    let canRecordNow: Bool

    private var presentation: PickyMeetingCardPresentation {
        PickyMeetingCardPresentation(
            meetingID: "m2", title: Fx.title, startedAt: nil, endedAt: nil, attendees: Fx.attendees, elapsed: 0,
            phase: .upcoming(PickyMeetingCardUpcoming(startsAt: Fx.start, minutes: minutes, briefing: nil, canRecordNow: canRecordNow, autoRecord: false)))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: DS.Spacing.space2 + 2) {
                Text(Image(systemName: "calendar"))
                    .font(.system(size: 15, weight: .semibold)) // design-token-exception: status glyph sized to the two-line title block, as PickyMeetingCardView does
                    .foregroundStyle(DS.Colors.accent)
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: Fx.title).pickyFont(size: 14, weight: .semibold).foregroundStyle(DS.Colors.textPrimary)
                    Text(verbatim: PickyMeetingCardPolicy.metaLine(presentation)).pickyFont(size: 11).foregroundStyle(DS.Colors.textSecondary)
                }
                Spacer(minLength: DS.Spacing.space2)
            }
            .padding(DS.Spacing.space3 + 2)
            Rectangle().fill(DS.Colors.borderSubtle).frame(height: 1)
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                Text(verbatim: L10n.t("meeting.card.upcoming.briefing"))
                    .pickyFont(size: 11, weight: .semibold)
                    .foregroundStyle(DS.Colors.textTertiary)
                    .padding(.top, 2) // design-token-exception: caption sits 2pt under the stack's 8pt spacing, as PickyMeetingCardView does
                briefingSection
                recordRow.padding(.top, DS.Spacing.space1)
            }
            .padding(DS.Spacing.space3 + 2)
        }
        .frame(width: PickyHUDDockLayout.detailWidth)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).fill(DS.Colors.surface1))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous).stroke(DS.Colors.borderSubtle, lineWidth: 1))
    }

    @ViewBuilder private var briefingSection: some View {
        switch briefing {
        case .ask:
            para("지난 회의와 남은 할 일, 이 회의의 메모와 자료를 모아 회의 전에 읽을 거리로 정리해요.")
            PickyMeetingCardButton(title: "브리핑 준비", symbol: "sparkles", role: canRecordNow ? .secondary : .primary, action: {})
        case .preparing:
            HStack(spacing: DS.Spacing.space1) {
                Text(Image(systemName: "hourglass")).pickyFont(size: 11, weight: .semibold).foregroundStyle(DS.Colors.accentText)
                para("준비하는 중이에요. 자료를 읽느라 몇 분 걸릴 수 있어요.")
            }
        case .failed:
            Text(verbatim: "브리핑을 만들지 못했어요. 메인 모델 연결을 확인한 뒤 다시 시도해 주세요.")
                .pickyFont(size: 12.5)
                .foregroundStyle(DS.Colors.cautionText)
                .fixedSize(horizontal: false, vertical: true)
            PickyMeetingCardButton(title: "다시 준비", symbol: "arrow.clockwise", role: .secondary, action: {})
        }
    }

    private func para(_ text: String) -> some View {
        Text(verbatim: text).pickyFont(size: 12.5).foregroundStyle(DS.Colors.textBody).fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var recordRow: some View {
        HStack(spacing: DS.Spacing.space2) {
            if canRecordNow {
                Spacer()
                PickyMeetingCardButton(title: L10n.t("meeting.card.decline"), symbol: nil, role: .secondary, action: {})
                PickyMeetingCardButton(title: L10n.t("meeting.card.start"), symbol: "mic.fill", role: .primary, action: {})
            } else {
                Toggle(isOn: .constant(false)) {
                    Text(verbatim: L10n.t("hub.meetings.autoRecord")).pickyFont(size: 12).foregroundStyle(DS.Colors.textPrimary)
                }
                .toggleStyle(.pickySwitch(.hud, showsLabel: true))
                .controlSize(.small)
                Spacer()
                PickyMeetingCardButton(title: L10n.t("meeting.card.decline"), symbol: nil, role: .secondary, action: {})
            }
        }
    }
}

func productionReadyCard() -> PickyMeetingCardView {
    PickyMeetingCardView(presentation: PickyMeetingCardPresentation(
        meetingID: "m2", title: Fx.title, startedAt: nil, endedAt: nil, attendees: Fx.attendees, elapsed: 0,
        phase: .upcoming(PickyMeetingCardUpcoming(startsAt: Fx.start, minutes: 7, briefing: .init(preview: Fx.preview), canRecordNow: true, autoRecord: false))))
}

// MARK: - Settings

enum SettingsMode { case ask, auto, off }

/// Settings > 회의 도우미 with the proposal's rows. The other rows keep today's copy.
struct ProposalAutomationCard: View {
    let mode: SettingsMode
    @State private var lead = 10

    var body: some View {
        PickyHubSettingsCard("settings.meetings.automation.card") {
            switchRow(L10n.t("settings.meetings.calendarSync"), L10n.t("settings.meetings.calendarSync.detail"), on: true)
            switchRow("회의 전 브리핑",
                      "참석자가 있는 회의 전에 지난 회의와 남은 할 일을 정리해요. 회의의 맥락, 메모, 자료도 읽어요.",
                      on: mode != .off)
            if mode != .off {
                switchRow("자동으로 준비",
                          mode == .auto
                            ? "묻지 않고 준비해서 정한 시각에 수신함에 넣어요."
                            : "꺼 두면 회의 전에 도크에서 준비할지 먼저 물어봐요.",
                          on: mode == .auto)
                PickyHubSettingsRow(
                    titleText: Text(verbatim: mode == .auto ? L10n.t("settings.meetings.briefingLead") : "물어보는 시각"),
                    detailText: Text(verbatim: mode == .auto
                        ? L10n.t("settings.meetings.briefingLead.detail")
                        : "도크에 다가오는 회의가 보이는 시점이기도 해요. 자료를 읽는 브리핑은 몇 분 걸려요."),
                    controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth
                ) {
                    PickyHubMenuPicker(
                        title: "lead", selection: $lead,
                        options: [5, 10, 15, 30, 60].map { PickyNativeMenuOption(value: $0, title: L10n.t("settings.meetings.briefingLead.option", Int64($0))) })
                        .pickyHubSettingsMenuWidth(PickyHubSettingsLayout.pairedControlWidth)
                }
                PickyHubMeetingBriefingInstructionsRow(saved: "") { _ in }
            }
            switchRow(L10n.t("settings.meetings.detectCalls"), L10n.t("settings.meetings.detectCalls.detail"), on: true)
            switchRow(L10n.t("settings.meetings.liveCandidates"), L10n.t("settings.meetings.liveCandidates.detail"), on: true, divider: false)
        }
    }

    private func switchRow(_ title: String, _ detail: String, on: Bool, divider: Bool = true) -> some View {
        PickyHubSettingsRow(titleText: Text(verbatim: title), detailText: Text(verbatim: detail), showsDivider: divider) {
            Toggle(title, isOn: .constant(on)).labelsHidden().toggleStyle(.pickySwitch(.hub))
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
}

@main struct Render {
    @MainActor static func main() throws {
        let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)

        let specs: [SceneSpec] = [
            .init(id: "01-settings-ask", title: "설정: 기본값 (물어보기)",
                  note: "설정 > 회의 도우미. '회의 전 브리핑' 아래에 '자동으로 준비' 스위치를 새로 두고 기본은 꺼짐입니다. 꺼져 있으면 시각 행의 이름이 '물어보는 시각'이 됩니다.",
                  view: AnyView(ProposalAutomationCard(mode: .ask)), hub: true),
            .init(id: "02-settings-auto", title: "설정: 자동으로 준비 켬 (지금 동작)",
                  note: "켜면 지금처럼 묻지 않고 써서 수신함에 예약합니다. 시각 행은 '브리핑 도착 시각'으로 돌아갑니다.",
                  view: AnyView(ProposalAutomationCard(mode: .auto)), hub: true),
            .init(id: "03-settings-off", title: "설정: 회의 전 브리핑 끔",
                  note: "묻지도 쓰지도 않습니다. 하위 행이 모두 숨습니다(지금과 같음).",
                  view: AnyView(ProposalAutomationCard(mode: .off)), hub: true),
            .init(id: "10-dock-rows-small", title: "도크 회의 행: S",
                  note: "둘째 줄은 질문을 앞에 둡니다. 좁은 행에서 잘려도 시간이 잘리고 질문은 남습니다. 준비 버튼은 지금 '브리핑' 버튼이 있던 첫 자리에 둡니다. 준비가 끝나면 같은 자리가 '브리핑'(열기)으로 바뀌어 행 모양이 유지됩니다. S에서는 버튼이 아이콘으로 접힙니다.",
                  view: AnyView(DockRowsScene(preset: .small)), hub: false),
            .init(id: "11-dock-rows-medium", title: "도크 회의 행: M", note: "기본 크기.", view: AnyView(DockRowsScene(preset: .medium)), hub: false),
            .init(id: "12-dock-rows-large", title: "도크 회의 행: L", note: "", view: AnyView(DockRowsScene(preset: .large)), hub: false),
            .init(id: "20-notice-stack", title: "브리핑이 도착했을 때 도크",
                  note: "지금은 수신함 도착 행과 회의 행이 같은 소식을 두 번 알립니다. 제안: 그 회의 행이 떠 있으면 브리핑 도착 행은 띄우지 않습니다. 브리핑은 수신함에도 그대로 들어갑니다. 자동 모드에도 같이 적용합니다.",
                  view: AnyView(NoticeStackScene()), hub: false),
            .init(id: "30-card-ask", title: "회의 카드: 준비할지 묻기 (기록 창 안)",
                  note: "도크 행을 누르면 열리는 카드. 브리핑 자리에서 무엇을 모으는지 한 줄로 알리고 준비 버튼을 둡니다. 기록 버튼이 주 버튼으로 남습니다.",
                  view: AnyView(ProposalUpcomingCard(briefing: .ask, minutes: 10, canRecordNow: true)), hub: false),
            .init(id: "31-card-ask-early", title: "회의 카드: 준비할지 묻기 (기록 창 전, 15분 전)",
                  note: "기록 버튼이 없을 때는 준비 버튼이 주 버튼입니다.",
                  view: AnyView(ProposalUpcomingCard(briefing: .ask, minutes: 15, canRecordNow: false)), hub: false),
            .init(id: "32-card-preparing", title: "회의 카드: 준비 중",
                  note: "Task가 자료를 읽는 동안. 진행 표시는 정적 아이콘으로 그렸습니다.",
                  view: AnyView(ProposalUpcomingCard(briefing: .preparing, minutes: 9, canRecordNow: true)), hub: false),
            .init(id: "33-card-ready", title: "회의 카드: 준비됨 (지금 화면 그대로)",
                  note: "production PickyMeetingCardView. 바꾸지 않습니다.",
                  view: AnyView(productionReadyCard()), hub: false),
            .init(id: "34-card-failed", title: "회의 카드: 못 만듦",
                  note: "실패 이유는 예시 문구입니다. 다시 준비를 누르면 같은 회의의 Task에 다시 맡깁니다.",
                  view: AnyView(ProposalUpcomingCard(briefing: .failed, minutes: 6, canRecordNow: true)), hub: false),
        ]

        var manifest: [[String: Any]] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for spec in specs {
                for light in [false, true] { try render(spec, light: light, fontScale: 1, output: output, manifest: &manifest) }
            }
            try render(specs[0], light: false, fontScale: 1.3, output: output, manifest: &manifest)
            try render(specs[7], light: false, fontScale: 1.3, output: output, manifest: &manifest)
        }
        try JSONSerialization.data(withJSONObject: [
            "renderer": "SwiftUI proposal / production PickyHubSettingsCard, PickyHubSettingsRow, PickyHUDDockMeetingRow, PickyHUDDockMailRow, PickyMeetingCardView, DS",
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
