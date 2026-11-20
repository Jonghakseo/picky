import AppKit
import SwiftUI
@testable import Picky

// Proposal only, second round: the "prepare automatically" switch lives on the Meetings page instead of Settings, and each
// planned meeting's panel can prepare its briefing now. Production code is unchanged.
//
// Reused production pieces
//   PickyHubMeetingsList (the left list, with production briefing states), PickyHubTextLink, PickyHubButton, pickyHubCard,
//   pickySwitch(.hub), PickyHubSettingsCard, PickyHubSettingsRow, PickyHubMenuPicker, PickyHubMeetingBriefingInstructionsRow,
//   PickyHubMeetingsPresentation.headerMeta, PickyHubTheme. Page and pane widths follow PickyHubMeetingsPage at a 1020pt and a
//   760pt window without the sidebar.
// Drawn for this proposal: the header's switch, the detail pane's header (same tokens as PickyHubMeetingDetailView, which keeps its
// tab buttons private), and the planned panel's briefing row. The auto-record row below it copies PickyHubMeetingPlannedPanel.

typealias C = PickyHubTheme.Colors
typealias Ty = PickyHubTheme.Typography

// MARK: - Fixtures

enum Fx {
    static let now = Date()
    static func planned(_ id: String, _ title: String, in seconds: TimeInterval, briefing: String? = nil, auto: Bool = false,
                        writing: Bool = false) -> PickyMeetingSummary {
        let start = now.addingTimeInterval(seconds)
        return PickyMeetingSummary(
            id: id, title: title, source: .planned, status: .planned,
            event: PickyMeetingCalendarEvent(
                title: title, start: start, end: start.addingTimeInterval(3_600),
                attendees: [PickyMeetingAttendee(name: "마야"), PickyMeetingAttendee(name: "하르샤")]),
            autoRecord: auto, briefingItemId: briefing,
            briefingWriting: writing ? PickyMeetingBriefingWriting(since: now) : nil,
            createdAt: now)
    }

    static let past: PickyMeetingSummary = {
        let start = now.addingTimeInterval(-26 * 3_600)
        return PickyMeetingSummary(
            id: "r1", title: "11월 가격 정책 회의", source: .recorded, status: .ready, startedAt: start, endedAt: start.addingTimeInterval(4_085),
            durationMs: 4_085_000, actionCounts: PickyMeetingActionCounts(total: 4, open: 3, handing: 0, running: 0, done: 1),
            createdAt: start, updatedAt: start)
    }()

    static func meetings(selected: PickyMeetingSummary) -> [PickyMeetingSummary] {
        [selected, planned("p2", "주간 1:1", in: 26 * 3_600), planned("p3", "채용 면접", in: 50 * 3_600, auto: true), past]
    }
}

// MARK: - Briefing state on the panel

enum PanelBriefing {
    /// Ask mode, before the dock asks.
    case willAsk
    /// Auto mode, before it is written.
    case willArrive
    case preparing
    /// Auto mode: written, waiting to arrive (production "브리핑 예정").
    case scheduled
    case ready
    case failed

    var listState: PickyHubMeetingsPresentation.BriefingState {
        switch self {
        case .willAsk, .willArrive, .failed: .none
        case .preparing: .writing(hasPost: false)
        case .scheduled: .scheduled
        case .ready: .arrived
        }
    }
}

/// `PickyHubMeetingPlannedPanel` with the proposal's briefing row on top.
struct ProposalPlannedPanel: View {
    let briefing: PanelBriefing
    let canRecordNow: Bool
    var lead = 10

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            briefingRow.padding(.vertical, PickyHubTheme.Panel.rowVertical)
            Rectangle().fill(C.borderSoft).frame(height: 1)
            if canRecordNow {
                HStack {
                    PickyHubButton(title: "hub.meetings.startRecording", role: .primary, systemImage: "record.circle", action: {}).fixedSize()
                    Spacer(minLength: 0)
                }
                .padding(.vertical, PickyHubTheme.Panel.rowVertical)
            } else {
                HStack(spacing: DS.Spacing.space2) {
                    Text(Image(systemName: "mic")).pickyFont(size: Ty.glyph, weight: .medium)
                    Text(verbatim: L10n.t("hub.meetings.autoRecord"))
                    Spacer(minLength: 0)
                    Toggle("", isOn: .constant(false)).labelsHidden().toggleStyle(.pickySwitch(.hub)).controlSize(.small)
                }
                .pickyFont(size: Ty.bodySmall)
                .foregroundColor(C.textSecondary)
                .padding(.vertical, PickyHubTheme.Panel.rowVertical)
            }
        }
        .padding(.horizontal, PickyHubTheme.Panel.inset)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(C.surface))
    }

    /// One line where it fits; in a narrow pane the button goes under the sentence instead of breaking it.
    @ViewBuilder private var briefingRow: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: DS.Spacing.space2) {
                labelLine.fixedSize()
                Spacer(minLength: 0)
                trailing
            }
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                labelLine
                trailing
            }
        }
        .pickyFont(size: Ty.bodySmall)
        .foregroundColor(C.textSecondary)
        .frame(minHeight: PickyHubTheme.Control.minimumHeight)
    }

    private var labelLine: some View {
        HStack(spacing: DS.Spacing.space2) {
            Text(Image(systemName: icon)).pickyFont(size: Ty.glyph, weight: .medium).foregroundColor(iconColor)
            Text(verbatim: label).foregroundColor(briefing == .failed ? C.warning : C.textSecondary)
        }
    }

    private var icon: String {
        switch briefing {
        case .preparing: "hourglass"
        case .failed: "exclamationmark.triangle"
        default: "doc.text"
        }
    }

    private var iconColor: Color { briefing == .failed ? C.warning : C.textSecondary }

    private var label: String {
        switch briefing {
        case .willAsk: "브리핑 · \(lead)분 전에 물어봐요"
        case .willArrive: "브리핑 · \(lead)분 전에 도착해요"
        case .preparing: "브리핑 준비 중"
        case .scheduled: L10n.t("hub.meetings.briefing.scheduled")
        case .ready: L10n.t("hub.meetings.briefing.arrived")
        case .failed: "브리핑을 못 만들었어요"
        }
    }

    @ViewBuilder private var trailing: some View {
        switch briefing {
        case .willAsk, .willArrive:
            PickyHubButton(title: "지금 준비", role: .secondary, systemImage: "sparkles", titleIsLiteral: true, action: {}).fixedSize()
        case .failed:
            PickyHubButton(title: "다시 준비", role: .secondary, systemImage: "arrow.clockwise", titleIsLiteral: true, action: {}).fixedSize()
        case .scheduled, .ready:
            PickyHubTextLink(title: "hub.meetings.briefing.open", action: {})
        case .preparing:
            EmptyView()
        }
    }
}

// MARK: - Detail pane

/// The detail pane of a planned meeting, drawn with `PickyHubMeetingDetailView`'s tokens.
struct ProposalDetailPane: View {
    let summary: PickyMeetingSummary
    let briefing: PanelBriefing
    var canRecordNow = false
    var lead = 10

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                Text(verbatim: summary.title).pickyFont(size: Ty.cardTitle, weight: .semibold).foregroundColor(C.textPrimary)
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(Image(systemName: "calendar")).pickyFont(size: Ty.glyphSmall, weight: .medium)
                    Text(verbatim: PickyHubMeetingsPresentation.headerMeta(summary)).fixedSize(horizontal: false, vertical: true)
                }
                .pickyFont(size: Ty.caption)
                .foregroundColor(C.textTertiary)
                HStack(spacing: 4) {
                    ForEach(PickyHubMeetingDetailTab.allCases, id: \.self) { tab in
                        Text(verbatim: L10n.t(tab.titleKey.key))
                            .pickyFont(size: Ty.bodySmall, weight: tab == .notes ? .semibold : .regular)
                            .foregroundColor(tab == .notes ? C.textPrimary : C.textSecondary)
                            .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
                            .frame(minHeight: PickyHubTheme.Control.minimumHeight)
                            .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                                .fill(tab == .notes ? C.navHighlight : .clear))
                    }
                    Spacer(minLength: 0)
                }
            }
            .padding(.bottom, PickyHubTheme.Spacing.field)
            Rectangle().fill(C.borderSoft).frame(height: 1)
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                ProposalPlannedPanel(briefing: briefing, canRecordNow: canRecordNow, lead: lead)
                Text(verbatim: L10n.t("hub.meetings.notes.planned"))
                    .pickyFont(size: Ty.bodySmall)
                    .foregroundColor(C.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.vertical, PickyHubTheme.Spacing.field)
            Spacer(minLength: 0)
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

// MARK: - Page

/// The quiet "회의 설정" face of the page header (`PickyHubMeetingSettingsButton` is private).
struct QuietSettingsButton: View {
    var body: some View {
        HStack(spacing: 6) {
            Text(Image(systemName: "gearshape")).pickyFont(size: Ty.glyph, weight: .medium)
            Text(verbatim: L10n.t("hub.meetings.settings")).pickyFont(size: Ty.bodySmall, weight: .medium)
        }
        .fixedSize()
        .foregroundColor(C.textSecondary)
        .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
        .frame(minHeight: PickyHubTheme.Control.minimumHeight)
    }
}

/// The new header control: one switch, labeled, with the same quiet weight as "회의 설정".
struct AutoBriefingSwitch: View {
    let isOn: Bool
    var compact = false

    var body: some View {
        HStack(spacing: DS.Spacing.space2) {
            Text(verbatim: compact ? "브리핑 자동" : "브리핑 자동 준비").pickyFont(size: Ty.bodySmall, weight: .medium).fixedSize()
            Toggle("", isOn: .constant(isOn)).labelsHidden().toggleStyle(.pickySwitch(.hub)).controlSize(.small)
        }
        .foregroundColor(C.textSecondary)
        .padding(.leading, PickyHubTheme.Control.horizontalInset)
        .padding(.trailing, DS.Spacing.space1)
        .frame(minHeight: PickyHubTheme.Control.minimumHeight)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).stroke(C.borderSoft, lineWidth: 1))
        .fixedSize()
    }
}

/// Option B: the same switch on the list's "다가오는 회의" heading, small and unboxed, above the meetings it decides for.
struct SectionHeadingSwitch: View {
    let isOn: Bool

    var body: some View {
        HStack(spacing: DS.Spacing.space2) {
            Text(verbatim: "자동 브리핑").pickyFont(size: Ty.caption, weight: .medium).foregroundColor(C.textTertiary).fixedSize()
            Toggle("", isOn: .constant(isOn)).labelsHidden().toggleStyle(.pickySwitch(.hub)).controlSize(.mini)
        }
        .fixedSize()
    }
}

/// `PickyHubMeetingsList` with the switch laid out in the "다가오는 회의" heading row instead of drawn over it. The heading row is as
/// tall as the switch and keeps space2 under it, so the first meeting's selection fill does not touch the switch. The search field
/// is a static face; rows are the production `PickyHubMeetingRow`.
struct ProposalMeetingsList: View {
    let meetings: [PickyMeetingSummary]
    let selectedID: String
    let briefingStates: [String: PickyHubMeetingsPresentation.BriefingState]
    let auto: Bool

    var body: some View {
        let now = Date()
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
                let isUpcoming = section.kind == PickyHubMeetingsPresentation.SectionKind.upcoming
                let title = Text(verbatim: PickyHubMeetingsPresentation.sectionTitle(section.kind, now: now))
                    .pickyFont(size: Ty.caption, weight: .semibold)
                    .foregroundColor(C.textTertiary)
                    .lineLimit(1)
                    .fixedSize()
                // One line where the list is wide enough; in the 220pt list of a narrow window the switch gets a line of its own.
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .center, spacing: DS.Spacing.space2) {
                        title
                        Spacer(minLength: 0)
                        if isUpcoming { SectionHeadingSwitch(isOn: auto) }
                    }
                    VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                        title
                        if isUpcoming {
                            HStack { Spacer(minLength: 0); SectionHeadingSwitch(isOn: auto) }
                        }
                    }
                }
                .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
                .padding(.top, isUpcoming ? DS.Spacing.space1 : DS.Spacing.space3)
                .padding(.bottom, isUpcoming ? DS.Spacing.space2 : 0)
                ForEach(section.meetings) { meeting in
                    PickyHubMeetingRow(meeting: meeting, isSelected: meeting.id == selectedID, now: now,
                                       briefing: briefingStates[meeting.id] ?? .none) {}
                }
            }
            Spacer(minLength: 0)
        }
        .padding(DS.Spacing.space2)
    }
}

enum Placement { case header, listHeading }

struct PageScene: View {
    var placement: Placement = .listHeading
    let window: CGFloat
    let auto: Bool
    let selected: PickyMeetingSummary
    let briefing: PanelBriefing
    var canRecordNow = false

    private var compact: Bool { window < 900 }
    private var contentWidth: CGFloat { window - PickyHubTheme.Layout.sidebarWidth }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: PickyHubTheme.Spacing.field) {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    Text(verbatim: L10n.t("hub.nav.meetings"))
                        .pickyFont(size: Ty.pageTitle, weight: .semibold).tracking(-0.8).foregroundColor(C.textPrimary)
                    Text(verbatim: L10n.t(compact ? "hub.meetings.subtitle.compact" : "hub.meetings.subtitle"))
                        .pickyFont(size: Ty.body).foregroundColor(C.textSecondary).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    if placement == .header { AutoBriefingSwitch(isOn: auto, compact: compact) }
                    QuietSettingsButton()
                    PickyHubButton(title: "hub.meetings.import", role: .secondary, systemImage: "square.and.arrow.down", action: {}).fixedSize()
                }
            }
            .padding(.bottom, PickyHubTheme.Spacing.group)
            HStack(spacing: 0) {
                Group {
                    if placement == .listHeading {
                        ProposalMeetingsList(meetings: Fx.meetings(selected: selected), selectedID: selected.id,
                                             briefingStates: [selected.id: briefing.listState], auto: auto)
                    } else {
                        PickyHubMeetingsList(
                            meetings: Fx.meetings(selected: selected), selectedID: selected.id, searchText: .constant(""), searchPhase: .idle,
                            onSelect: { _ in }, onOpenHit: { _ in }, briefingStates: [selected.id: briefing.listState])
                    }
                }
                .frame(width: compact ? 220 : 280)
                Rectangle().fill(C.borderSoft).frame(width: 1)
                ProposalDetailPane(summary: selected, briefing: briefing, canRecordNow: canRecordNow)
            }
            .frame(maxHeight: .infinity)
            .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
            .pickyHubCard(fill: C.canvas)
        }
        .padding(.horizontal, PickyHubTheme.Layout.contentHorizontalPadding)
        .padding(.top, PickyHubTheme.Layout.contentTopPadding)
        .padding(.bottom, PickyHubTheme.Layout.contentHorizontalPadding)
        .frame(width: contentWidth, height: 600, alignment: .topLeading)
        .background(C.canvas)
    }
}

/// One pane per briefing state, at the pane width of a 1020pt window.
struct PanelStatesScene: View {
    var body: some View {
        let width: CGFloat = 1020 - PickyHubTheme.Layout.sidebarWidth - PickyHubTheme.Layout.contentHorizontalPadding * 2 - 280 - 1
        let rows: [(String, PanelBriefing, Bool)] = [
            ("물어보기 모드, 묻기 전", .willAsk, false),
            ("자동 모드, 쓰기 전", .willArrive, false),
            ("준비 중 (어느 모드든)", .preparing, false),
            ("자동 모드, 써 두고 도착 전 (지금과 같음)", .scheduled, false),
            ("준비됨, 기록 창 안 (지금과 같음)", .ready, true),
            ("못 만듦", .failed, true),
        ]
        VStack(alignment: .leading, spacing: 14) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: row.0).pickyFont(size: Ty.caption, weight: .semibold).foregroundColor(C.textTertiary)
                    ProposalPlannedPanel(briefing: row.1, canRecordNow: row.2).frame(width: width - PickyHubTheme.Spacing.cardInset * 2)
                }
            }
        }
    }
}

// MARK: - Settings card after the switch moved

struct TrimmedSettingsCard: View {
    @State private var lead = 10

    var body: some View {
        PickyHubSettingsCard("settings.meetings.automation.card") {
            row(L10n.t("settings.meetings.calendarSync"), L10n.t("settings.meetings.calendarSync.detail"), on: true)
            row("회의 전 브리핑",
                "참석자가 있는 회의 전에 지난 회의와 남은 할 일을 정리해요. 자동으로 준비할지는 회의 페이지에서 정해요.", on: true)
            PickyHubSettingsRow(
                titleText: Text(verbatim: "브리핑 시각"),
                detailText: Text(verbatim: "준비할지 묻거나, 자동이면 브리핑이 도착하는 시각이에요. 도크에 다가오는 회의가 보이는 시점이기도 해요."),
                controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth
            ) {
                PickyHubMenuPicker(title: "lead", selection: $lead,
                    options: [5, 10, 15, 30, 60].map { PickyNativeMenuOption(value: $0, title: L10n.t("settings.meetings.briefingLead.option", Int64($0))) })
                    .pickyHubSettingsMenuWidth(PickyHubSettingsLayout.pairedControlWidth)
            }
            PickyHubMeetingBriefingInstructionsRow(saved: "") { _ in }
            row(L10n.t("settings.meetings.detectCalls"), L10n.t("settings.meetings.detectCalls.detail"), on: true)
            row(L10n.t("settings.meetings.liveCandidates"), L10n.t("settings.meetings.liveCandidates.detail"), on: true, divider: false)
        }
        .frame(width: 720)
        .environment(\.pickyHubContentWidth, 720)
    }

    private func row(_ title: String, _ detail: String, on: Bool, divider: Bool = true) -> some View {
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
}

@main struct Render {
    @MainActor static func main() throws {
        let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)

        let tomorrow = Fx.planned("p1", "디자인 리뷰", in: 20 * 3_600)
        let soon = Fx.planned("p1", "디자인 리뷰", in: 6 * 60, briefing: "b1")
        let specs: [SceneSpec] = [
            .init(id: "01-page-ask", title: "회의 페이지: 자동 브리핑 꺼짐 (기본, 추천 배치)",
                  note: "목록의 '다가오는 회의' 머리 줄에 '자동 브리핑' 스위치를 둡니다. 머리 줄을 스위치 높이로 잡고 아래에 8pt를 둬서 첫 회의의 선택 배경과 붙지 않습니다. 영향을 받는 회의 바로 위에 있고 머리글을 붐비게 하지 않습니다. 예정 회의를 고르면 패널 첫 줄이 '10분 전에 물어봐요'와 '지금 준비'를 보여 줍니다. 1020pt 창, 사이드바 제외.",
                  view: AnyView(PageScene(window: 1020, auto: false, selected: tomorrow, briefing: .willAsk))),
            .init(id: "02-page-auto", title: "회의 페이지: 자동 브리핑 켬",
                  note: "켜면 지금처럼 묻지 않고 씁니다. 패널은 '시작 10분 전에 도착해요'. 미리 받고 싶으면 '지금 준비'.",
                  view: AnyView(PageScene(window: 1020, auto: true, selected: tomorrow, briefing: .willArrive))),
            .init(id: "03-page-ready", title: "회의 페이지: 브리핑 있음, 기록 창 안",
                  note: "준비된 뒤는 지금 화면과 같습니다(목록의 '브리핑 있어요', 패널의 열기).",
                  view: AnyView(PageScene(window: 1020, auto: false, selected: soon, briefing: .ready, canRecordNow: true))),
            .init(id: "04-page-ask-760", title: "회의 페이지: 좁은 창 (760pt)",
                  note: "목록이 220pt로 좁아지면 스위치가 머리 아래 줄로 내려갑니다. 제목이 두 줄로 꺾이지 않습니다.",
                  view: AnyView(PageScene(window: 760, auto: false, selected: tomorrow, briefing: .willAsk))),
            .init(id: "05-page-header-option", title: "다른 배치: 페이지 머리글 (비교용)",
                  note: "머리글 오른쪽, '회의 설정' 옆에 두는 안. 눈에 잘 띄지만 760pt 창에서는 부제가 세 줄로 밀립니다.",
                  view: AnyView(PageScene(placement: .header, window: 1020, auto: false, selected: tomorrow, briefing: .willAsk))),
            .init(id: "06-page-header-option-760", title: "다른 배치: 페이지 머리글, 좁은 창",
                  note: "",
                  view: AnyView(PageScene(placement: .header, window: 760, auto: false, selected: tomorrow, briefing: .willAsk))),
            .init(id: "10-panel-states", title: "예정 회의 패널의 브리핑 줄",
                  note: "상태별 패널. '지금 준비'는 묻는 시각을 기다리지 않고 바로 씁니다. 준비 중에는 버튼이 없고, 끝나면 열기 링크가 됩니다.",
                  view: AnyView(PanelStatesScene())),
            .init(id: "20-settings-trimmed", title: "설정 > 회의 도우미: 스위치를 옮긴 뒤",
                  note: "설정에는 브리핑을 켜고 끄는 것, 시각, 지침만 남깁니다. 브리핑을 끄면 회의 페이지의 스위치도 숨깁니다. 시각 하나가 '물어보는 시각'과 '도착 시각'을 겸합니다.",
                  view: AnyView(TrimmedSettingsCard())),
        ]

        var manifest: [[String: Any]] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for spec in specs {
                for light in [false, true] { try render(spec, light: light, fontScale: 1, output: output, manifest: &manifest) }
            }
            try render(specs[0], light: false, fontScale: 1.3, output: output, manifest: &manifest)
        }
        try JSONSerialization.data(withJSONObject: [
            "renderer": "SwiftUI proposal / production PickyHubMeetingsList, PickyHubButton, PickyHubTextLink, PickyHubSettingsCard, PickyHubTheme",
            "scenes": manifest,
        ], options: [.prettyPrinted, .sortedKeys])
            .write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
        print("Rendered \(manifest.count) SwiftUI scenes. No Picky app launch or daemon connection.")
    }

    @MainActor static func render(_ spec: SceneSpec, light: Bool, fontScale: CGFloat, output: URL, manifest: inout [[String: Any]]) throws {
        let base = spec.view
            .padding(DS.Spacing.space6)
            .background(C.canvas)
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
