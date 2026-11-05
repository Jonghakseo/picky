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
    /// The switch on a planned meeting's row: record it by itself when it starts.
    var onSetAutoRecord: (String, Bool) -> Void = { _, _ in }
    /// Opens the meeting and starts editing its title in the detail header.
    var onRename: (String) -> Void = { _ in }
    @FocusState private var isSearchFocused: Bool

    private var isSearching: Bool { !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            searchField
                .padding(.bottom, 8)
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
        .padding(8)
    }

    private var searchField: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass")
                .pickyFont(size: 11)
                .accessibilityHidden(true)
            TextField(L10n.t("hub.meetings.search.placeholder"), text: $searchText)
                .textFieldStyle(.plain)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .focused($isSearchFocused)
                .accessibilityLabel(Text(l10n: "hub.meetings.search.placeholder"))
            if isSearching {
                Button { searchText = "" } label: {
                    Image(systemName: "xmark.circle.fill").pickyFont(size: 11)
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
            Text(l10n: section.kind.titleKey)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .padding(.horizontal, 10)
                .padding(.top, section.kind == PickyHubMeetingsPresentation.SectionKind.upcoming ? 4 : 10)
                .accessibilityAddTraits(.isHeader)
            ForEach(section.meetings) { meeting in
                PickyHubMeetingRow(
                    meeting: meeting, isSelected: meeting.id == selectedID, now: now,
                    briefing: briefingStates[meeting.id] ?? .none,
                    onSetAutoRecord: { onSetAutoRecord(meeting.id, $0) }
                ) { onSelect(meeting.id) }
                .contextMenu {
                    Button(L10n.t("hub.meetings.rename")) { onRename(meeting.id) }
                }
            }
        }
    }
}

/// One meeting in the list: its title, a line that says where it stands, and when it started.
struct PickyHubMeetingRow: View {
    let meeting: PickyMeetingSummary
    let isSelected: Bool
    let now: Date
    var briefing: PickyHubMeetingsPresentation.BriefingState = .none
    var onSetAutoRecord: (Bool) -> Void = { _ in }
    let onSelect: () -> Void
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    /// A planned meeting that has not started carries the auto-record switch on its row.
    private var offersAutoRecord: Bool { meeting.status == .planned }

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            rowButton
            if offersAutoRecord { autoRecordSwitch }
        }
        .onHover { isHovering = $0 }
    }

    /// "시작하면 바로 기록하기": a mic that is filled and blue while on. It sits under the day, outside the row's button.
    private var autoRecordSwitch: some View {
        let isOn = meeting.recordsAutomatically
        return Button { onSetAutoRecord(!isOn) } label: {
            Image(systemName: isOn ? "mic.fill" : "mic")
                .pickyFont(size: 11, weight: .semibold)
                .foregroundColor(isOn ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary)
                .frame(width: 24, height: 24)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.t("hub.meetings.autoRecord"))
        .accessibilityValue(L10n.t(isOn ? "hub.meetings.autoRecord.stateOn" : "hub.meetings.autoRecord.stateOff"))
        .padding(.trailing, 6)
        .padding(.bottom, 4)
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
                        if let symbol { symbol }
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
                        .padding(.trailing, offersAutoRecord && briefing.labelKey == nil ? 22 : 0)
                    if let key = briefing.labelKey {
                        // Its own line: the time range above is long, and the briefing is the one thing the row adds.
                        HStack(spacing: 4) {
                            Image(systemName: "doc.text").pickyFont(size: 9, weight: .medium).accessibilityHidden(true)
                            Text(l10n: key).lineLimit(1)
                        }
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(briefing == .arrived ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary)
                        .padding(.trailing, offersAutoRecord ? 22 : 0)
                    }
                }
                Spacer(minLength: 4)
                Text(verbatim: PickyHubMeetingsPresentation.rowTime(meeting, now: now))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize()
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 9)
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

    /// The small mark before the title: a calendar for a planned meeting, the red dot of a recording, the download arrow of an import.
    private var symbol: Text? {
        switch (meeting.status, meeting.source) {
        case (.recording, _): Text(Image(systemName: "record.circle.fill")).font(.system(size: 10, weight: .semibold)).foregroundColor(PickyHubTheme.Colors.danger)
        case (.paused, _): Text(Image(systemName: "pause.circle.fill")).font(.system(size: 10, weight: .semibold)).foregroundColor(PickyHubTheme.Colors.textTertiary)
        case (.planned, _): Text(Image(systemName: "calendar")).font(.system(size: 10, weight: .semibold)).foregroundColor(PickyHubTheme.Colors.textTertiary)
        case (_, .imported): Text(Image(systemName: "square.and.arrow.down")).font(.system(size: 10, weight: .semibold)).foregroundColor(PickyHubTheme.Colors.textTertiary)
        default: nil
        }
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
            .padding(10)
        case .failed:
            Text(l10n: "hub.meetings.search.failed")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .padding(10)
        case .results(let hits):
            if hits.isEmpty {
                Text(verbatim: L10n.t("hub.meetings.search.none", query.trimmingCharacters(in: .whitespacesAndNewlines)))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(10)
            } else {
                ForEach(Self.groups(hits), id: \.meetingID) { group in
                    Text(verbatim: group.title)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                        .padding(.horizontal, 10)
                        .padding(.top, 10)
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
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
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
