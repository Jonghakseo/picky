//
//  PickyHubMeetingsList.swift
//  Picky
//
//  The left side of the meetings page: the search field, the meetings in their sections, and the search results that replace
//  them while a search is on. Layout and tokens follow the approved mockup
//  (build/render-gallery/meeting-final-src/MeetingFinalMockup.swift, scene 09).
//

import SwiftUI

/// What the search field has found so far.
enum PickyHubMeetingSearchPhase: Equatable {
    case idle
    case loading
    case results([PickyMeetingSearchHit])
    case failed
}

struct PickyHubMeetingsList: View {
    let meetings: [PickyMeetingSummary]
    let selectedID: String?
    @Binding var searchText: String
    let searchPhase: PickyHubMeetingSearchPhase
    let onSelect: (String) -> Void
    let onOpenHit: (PickyMeetingSearchHit) -> Void
    /// Where each planned meeting's briefing stands, by meeting id; a meeting not in it has none.
    var briefingStates: [String: PickyHubMeetingsPresentation.BriefingState] = [:]
    /// The "자동 브리핑" switch on the upcoming heading: whether briefings are written by themselves. Nil hides it (briefings are off,
    /// or the settings have not arrived).
    var autoBriefing: Bool? = nil
    var onSetAutoBriefing: (Bool) -> Void = { _ in }
    /// Opens the meeting and starts editing its title in the detail header.
    var onRename: (String) -> Void = { _ in }
    @FocusState private var isSearchFocused: Bool

    private var isSearching: Bool { !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            searchField
                .padding(.bottom, DS.Spacing.space2)
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 2) {
                    if isSearching {
                        PickyHubMeetingSearchResults(phase: searchPhase, query: searchText, onOpen: onOpenHit)
                    } else {
                        sections
                    }
                }
            }
        }
        .padding(DS.Spacing.space2)
    }

    private var searchField: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass")
                .pickyFont(size: PickyHubTheme.Typography.glyph)
                .accessibilityHidden(true)
            TextField(L10n.t("hub.meetings.search.placeholder"), text: $searchText)
                .textFieldStyle(.plain)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .focused($isSearchFocused)
                .accessibilityLabel(Text(l10n: "hub.meetings.search.placeholder"))
            if isSearching {
                Button { searchText = "" } label: {
                    Image(systemName: "xmark.circle.fill").pickyFont(size: PickyHubTheme.Typography.glyph)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(l10n: "hub.meetings.search.clear"))
            }
        }
        .foregroundColor(PickyHubTheme.Colors.textTertiary)
        .pickyHubInputChrome(isFocused: isSearchFocused)
    }

    @ViewBuilder private var sections: some View {
        let now = Date()
        ForEach(PickyHubMeetingsPresentation.sections(meetings, now: now)) { section in
            let isUpcoming = section.kind == PickyHubMeetingsPresentation.SectionKind.upcoming
            let switchValue = isUpcoming ? autoBriefing : nil
            heading(PickyHubMeetingsPresentation.sectionTitle(section.kind, now: now), autoBriefing: switchValue)
                .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
                .padding(.top, isUpcoming ? DS.Spacing.space1 : DS.Spacing.space3)
                // The switch is taller than the caption: the heading keeps a gap under it so the first row's fill does not touch it.
                .padding(.bottom, switchValue == nil ? 0 : DS.Spacing.space2)
            ForEach(section.meetings) { meeting in
                PickyHubMeetingRow(
                    meeting: meeting, isSelected: meeting.id == selectedID, now: now,
                    briefing: briefingStates[meeting.id] ?? .none
                ) { onSelect(meeting.id) }
                .contextMenu {
                    Button(L10n.t("hub.meetings.rename")) { onRename(meeting.id) }
                }
            }
        }
    }
}

extension PickyHubMeetingsList {
    /// A section's caption, and for the upcoming meetings the "자동 브리핑" switch on the same line where it fits; in the 220pt list
    /// of a narrow window the switch gets a line of its own instead of wrapping the caption.
    @ViewBuilder fileprivate func heading(_ title: String, autoBriefing: Bool?) -> some View {
        let caption = Text(verbatim: title)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .lineLimit(1)
            .fixedSize()
            .accessibilityAddTraits(.isHeader)
        if let autoBriefing {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: DS.Spacing.space2) {
                    caption
                    Spacer(minLength: 0)
                    autoBriefingSwitch(autoBriefing)
                }
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    caption
                    HStack { Spacer(minLength: 0); autoBriefingSwitch(autoBriefing) }
                }
            }
        } else {
            caption
        }
    }

    private func autoBriefingSwitch(_ isOn: Bool) -> some View {
        HStack(spacing: DS.Spacing.space2) {
            Text(l10n: "hub.meetings.autoBriefing")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize()
            Toggle(L10n.t("hub.meetings.autoBriefing"), isOn: Binding(get: { isOn }, set: onSetAutoBriefing))
                .labelsHidden()
                .toggleStyle(.pickySwitch(.hub))
                .controlSize(.mini)
        }
        .fixedSize()
        .help(L10n.t("hub.meetings.autoBriefing.help"))
    }
}

/// One meeting in the list: its title, a line that says where it stands, and when it started.
struct PickyHubMeetingRow: View {
    let meeting: PickyMeetingSummary
    let isSelected: Bool
    let now: Date
    var briefing: PickyHubMeetingsPresentation.BriefingState = .none
    let onSelect: () -> Void
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    /// A planned meeting that records by itself carries a mic; the switch that changes it is in the detail's panel.
    private var showsAutoRecordMark: Bool { PickyHubMeetingsPresentation.showsAutoRecordMark(meeting) }

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            rowButton
            if showsAutoRecordMark { autoRecordMark }
        }
        .onHover { isHovering = $0 }
    }

    /// "시작하면 바로 기록": a blue mic, only while it is on. It marks the row and is not a button; a click on it opens the meeting.
    private var autoRecordMark: some View {
        Image(systemName: "mic.fill")
            .pickyFont(size: PickyHubTheme.Typography.glyph, weight: .semibold)
            .foregroundColor(PickyHubTheme.Colors.action)
            .frame(width: 24, height: 24)
            .contentShape(Rectangle())
            .onTapGesture(perform: onSelect)
            .help(L10n.t("hub.meetings.autoRecord"))
            .accessibilityLabel(L10n.t("hub.meetings.autoRecord"))
            .padding(.trailing, DS.Spacing.space1)
            .padding(.bottom, DS.Spacing.space1)
    }

    private var rowButton: some View {
        Button(action: onSelect) {
            HStack(alignment: .top, spacing: DS.Spacing.space2) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 5) {
                        if meeting.hasUnreadNotes {
                            // The inbox's new-item dot: notes the user has not opened yet.
                            Circle().fill(PickyHubTheme.Colors.action).frame(width: 7, height: 7).accessibilityHidden(true)
                        }
                        symbol
                        Text(verbatim: meeting.title)
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: isSelected || meeting.hasUnreadNotes ? .semibold : .medium)
                            .foregroundColor(meeting.status == .planned ? PickyHubTheme.Colors.textSecondary : PickyHubTheme.Colors.textPrimary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                    Text(verbatim: PickyHubMeetingsPresentation.rowMeta(meeting, now: now))
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(meeting.status == .failed ? PickyHubTheme.Colors.warning : PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .padding(.trailing, showsAutoRecordMark && briefing.labelKey == nil ? 22 : 0)
                    if let key = briefing.labelKey {
                        // Its own line: the time range above is long, and the briefing is the one thing the row adds.
                        HStack(spacing: 4) {
                            Image(systemName: "doc.text").pickyFont(size: PickyHubTheme.Typography.glyphSmall, weight: .medium).accessibilityHidden(true)
                            Text(l10n: key).lineLimit(1)
                        }
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(briefing == .arrived ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary)
                        .padding(.trailing, showsAutoRecordMark ? 22 : 0)
                    }
                }
                Spacer(minLength: 4)
                Text(verbatim: PickyHubMeetingsPresentation.rowTime(meeting, now: now))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize()
            }
            .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
            .padding(.vertical, DS.Spacing.space2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .fill(isSelected || isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear)
            )
            .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .buttonStyle(.plain)
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        .accessibilityValue(Text(verbatim: meeting.hasUnreadNotes ? L10n.t("hub.meetings.row.unreadNotes") : ""))
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    }

    /// The small mark before the title: a calendar for a planned meeting, the red dot of a recording, the download arrow of an import,
    /// and the speech bubbles of a virtual meeting (red while the conversation runs).
    @ViewBuilder private var symbol: some View {
        switch (meeting.status, meeting.source) {
        case (.recording, .virtual): rowGlyph("bubble.left.and.bubble.right.fill", PickyHubTheme.Colors.danger)
        case (_, .virtual): rowGlyph("bubble.left.and.bubble.right", PickyHubTheme.Colors.textTertiary)
        case (.recording, _): rowGlyph("record.circle.fill", PickyHubTheme.Colors.danger)
        case (.paused, _): rowGlyph("pause.circle.fill", PickyHubTheme.Colors.textTertiary)
        case (.planned, _): rowGlyph("calendar", PickyHubTheme.Colors.textTertiary)
        case (_, .imported): rowGlyph("square.and.arrow.down", PickyHubTheme.Colors.textTertiary)
        default: EmptyView()
        }
    }

    private func rowGlyph(_ name: String, _ color: Color) -> some View {
        Image(systemName: name)
            .pickyFont(size: PickyHubTheme.Typography.glyphSmall, weight: .semibold)
            .foregroundColor(color)
    }
}

/// What a search found, grouped by meeting, with the matching words marked.
struct PickyHubMeetingSearchResults: View {
    let phase: PickyHubMeetingSearchPhase
    let query: String
    let onOpen: (PickyMeetingSearchHit) -> Void

    var body: some View {
        switch phase {
        case .idle, .loading:
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(l10n: "hub.meetings.search.loading")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            .padding(PickyHubTheme.Control.horizontalInset)
        case .failed:
            Text(l10n: "hub.meetings.search.failed")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .padding(PickyHubTheme.Control.horizontalInset)
        case .results(let hits):
            if hits.isEmpty {
                Text(verbatim: L10n.t("hub.meetings.search.none", query.trimmingCharacters(in: .whitespacesAndNewlines)))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(PickyHubTheme.Control.horizontalInset)
            } else {
                ForEach(Self.groups(hits), id: \.meetingID) { group in
                    Text(verbatim: group.title)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                        .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
                        .padding(.top, DS.Spacing.space3)
                    ForEach(group.hits) { hit in
                        PickyHubMeetingSearchHitRow(hit: hit, query: query) { onOpen(hit) }
                    }
                }
            }
        }
    }

    struct Group {
        let meetingID: String
        let title: String
        let hits: [PickyMeetingSearchHit]
    }

    /// Hits of one meeting together, in the order the Host ranked the meetings.
    static func groups(_ hits: [PickyMeetingSearchHit]) -> [Group] {
        var order: [String] = []
        var byMeeting: [String: [PickyMeetingSearchHit]] = [:]
        for hit in hits {
            if byMeeting[hit.meetingId] == nil { order.append(hit.meetingId) }
            byMeeting[hit.meetingId, default: []].append(hit)
        }
        return order.map { id in
            let list = byMeeting[id] ?? []
            return Group(meetingID: id, title: list.first?.meetingTitle ?? id, hits: list)
        }
    }
}

private struct PickyHubMeetingSearchHitRow: View {
    let hit: PickyMeetingSearchHit
    let query: String
    let action: () -> Void
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(verbatim: PickyHubMeetingsPresentation.clock(milliseconds: hit.segment.startMs))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.action)
                Text(PickyHubMeetingHighlight.attributed(hit.segment.text, query: query))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
            .padding(.vertical, DS.Spacing.space2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .fill(isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear)
            )
            .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .buttonStyle(.plain)
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        .onHover { isHovering = $0 }
    }
}

/// The matching words of a search, marked in the warm tone the mockup uses.
enum PickyHubMeetingHighlight {
    static func attributed(_ text: String, query: String) -> AttributedString {
        var result = AttributedString(text)
        for range in PickyHubMeetingsPresentation.matchRanges(in: text, query: query) {
            guard let marked = Range(range, in: result) else { continue }
            result[marked].foregroundColor = PickyHubTheme.Colors.warning
            result[marked].inlinePresentationIntent = .stronglyEmphasized
        }
        return result
    }
}
