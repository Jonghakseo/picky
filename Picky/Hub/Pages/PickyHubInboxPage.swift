//
//  PickyHubInboxPage.swift
//  Picky
//
//  The inbox (우편함): what Picky and Pickles left for the user, and what is still to arrive. The Host keeps the items
//  (`PickyInboxStore` draws its snapshot); this page lists them in three tabs, shows the selected one, and sends the
//  user's choices back. Layout and tokens follow the approved mockup
//  (build/render-gallery/inbox-proposal-src/InboxMockup.swift). docs/inbox-plan.md 4.4 and 4.7 describe the behavior.
//

import AppKit
import SwiftUI

struct PickyHubInboxPage: View {
    let dependencies: PickyHubDependencies

    var body: some View {
        PickyHubInboxContent(
            dependencies: dependencies,
            store: dependencies.inbox,
            meetings: dependencies.meetings,
            identity: dependencies.mainAgentIdentity,
            settingsViewModel: dependencies.settingsViewModel
        )
    }
}

private struct PickyHubInboxContent: View {
    let dependencies: PickyHubDependencies
    @ObservedObject var store: PickyInboxStore
    /// The meetings behind the mailbox's meeting posts: their live action lists and the briefing's auto-record switch.
    @ObservedObject var meetings: PickyMeetingStore
    @ObservedObject var identity: PickyMainAgentIdentityStore
    @ObservedObject var settingsViewModel: PickySettingsViewModel

    @State private var tab: PickyInboxStore.Tab = .remaining
    @State private var isActive = false
    @State private var drafts: [String: String] = [:]
    @State private var sendingItemID: String?
    @State private var failedSendItemID: String?

    /// Below this viewport width (the window's 900pt) the list narrows and the buttons wrap.
    private static let compactViewportWidth: CGFloat = 710

    private var navigator: PickyHubNavigator { dependencies.navigator }

    var body: some View {
        GeometryReader { viewport in
            let isCompact = viewport.size.width < Self.compactViewportWidth
            VStack(alignment: .leading, spacing: 0) {
                header
                    .padding(.bottom, PickyHubTheme.Spacing.group)

                if store.visibleItems.isEmpty {
                    emptyState(.inbox)
                } else {
                    if store.usage?.isNearLimit == true {
                        PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.inbox.usage.warning"))
                            .padding(.bottom, PickyHubTheme.Spacing.related)
                    }
                    if store.changeFailed {
                        PickyHubInlineStatus(tone: .error, message: L10n.t("hub.inbox.error.change"))
                            .padding(.bottom, PickyHubTheme.Spacing.related)
                    }
                    tabRow
                        .padding(.bottom, PickyHubTheme.Spacing.field)
                    if store.count(in: tab) == 0 {
                        emptyState(.forTab(tab, nextArrival: PickyHubInboxPresentation.nextArrival(store.visibleItems)))
                    } else {
                        browser(isCompact: isCompact)
                    }
                }
            }
            .padding(.horizontal, PickyHubTheme.Layout.contentHorizontalPadding)
            .padding(.top, PickyHubTheme.Layout.contentTopPadding)
            .padding(.bottom, PickyHubTheme.Layout.contentHorizontalPadding)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .overlay(alignment: .bottom) { undoBar }
        }
        .background(PickyHubTheme.Colors.canvas)
        .onPickyHubNavigatorChange(of: { $0.isWindowVisible && $0.selectedPage == .inbox }, initial: true) { _, active in
            isActive = active
            reconcileSelection()
        }
        .onPickyHubNavigatorChange(of: { $0.pendingInboxItemID }, initial: true) { _, _ in reconcileSelection() }
        .onChange(of: store.items) { _, _ in reconcileSelection() }
        .onChange(of: store.pendingRemoval?.id) { _, _ in reconcileSelection() }
        .onChange(of: tab) { _, _ in reconcileSelection() }
    }

    // MARK: - Header

    private var header: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text("hub.nav.inbox")
                .pickyFont(size: PickyHubTheme.Typography.pageTitle, weight: .semibold)
                .tracking(-0.8)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .accessibilityAddTraits(.isHeader)
            Text("hub.inbox.subtitle")
                .pickyFont(size: PickyHubTheme.Typography.body)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var tabRow: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            PickyHubInboxTabs(counts: Dictionary(uniqueKeysWithValues: PickyInboxStore.Tab.allCases.map { ($0, store.count(in: $0)) }), selection: $tab)
            Spacer(minLength: 0)
            arrivalNoticesSwitch
        }
    }

    /// Whether an arriving item shows in the dock for a moment. The count and the list do not depend on it.
    private var arrivalNoticesSwitch: some View {
        HStack(spacing: 8) {
            Text("hub.inbox.arrivalNotices")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
            Toggle(L10n.t("hub.inbox.arrivalNotices"), isOn: Binding(
                get: { settingsViewModel.settings.inbox.arrivalNotices },
                set: { enabled in
                    settingsViewModel.settings.inbox.arrivalNotices = enabled
                    settingsViewModel.save()
                }
            ))
            .labelsHidden()
            .toggleStyle(.switch)
            .controlSize(.small)
            .tint(PickyHubTheme.Colors.action)
        }
        .fixedSize()
    }

    // MARK: - List and detail

    private func emptyState(_ kind: PickyHubInboxEmptyKind) -> some View {
        PickyHubInboxEmptyState(
            kind: kind,
            mainAgentName: identity.displayName,
            onOpenNext: { item in
                // Select first so the tab change keeps this item instead of picking the first row.
                store.select(item.id)
                tab = .scheduled
            }
        )
    }

    private func browser(isCompact: Bool) -> some View {
        HStack(spacing: 0) {
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(store.items(in: tab)) { item in
                        PickyHubInboxRow(
                            item: item,
                            sourceLabel: sourceLabel(for: item),
                            isSelected: item.id == store.selectedItemID
                        ) { store.select(item.id) }
                    }
                }
                .padding(6)
            }
            .frame(width: isCompact ? 220 : 290)
            Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(width: 1)
            if let item = store.selectedSummary {
                detail(for: item, isCompact: isCompact)
            } else {
                Spacer(minLength: 0)
            }
        }
        .frame(maxHeight: .infinity)
        .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
        .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
    }

    private func detail(for item: PickyInboxItemSummary, isCompact: Bool) -> some View {
        let route = continuationRoute(for: item)
        return PickyHubInboxDetail(
            item: item,
            topicItems: PickyHubInboxPresentation.topicItems(of: item, in: store.visibleItems),
            content: store.loadedItems[item.id],
            sourceLabel: sourceLabel(for: item),
            continueTarget: PickyHubInboxContinuation.targetName(route: route, source: item.source, mainAgentName: identity.displayName),
            canOpenSource: canOpenSource(of: item),
            meetingPost: meetingPost(for: item),
            draft: Binding(get: { drafts[item.id] ?? "" }, set: { drafts[item.id] = $0 }),
            isSending: sendingItemID == item.id,
            sendFailed: failedSendItemID == item.id,
            isCompact: isCompact,
            actions: .init(
                markDone: { store.setDone(item.id, done: true) },
                markPending: { store.setDone(item.id, done: false) },
                remind: { store.reschedule(item.id, at: $0) },
                receiveNow: { store.receiveNow(item.id) },
                openSource: { openSource(of: item) },
                copyLink: { copyLink(of: item) },
                delete: { store.requestRemoval(item.id) },
                send: { sendContinuation(for: item) },
                openItem: { openItem($0) }
            )
        )
        // A new item selected starts with its own field and no old failure.
        .id(item.id)
        // A meeting's post draws the meeting's actions, which the store loads in full; it asks again when the meeting changed.
        .task(id: MeetingLoadKey(meetingID: item.source.kind == .meeting ? item.source.meetingId : nil, updatedAt: item.source.meetingId.flatMap { meetings.meeting(id: $0)?.updatedAt })) {
            await loadMeetingDetail(of: item)
        }
    }

    private struct MeetingLoadKey: Equatable {
        let meetingID: String?
        let updatedAt: Date?
    }

    /// The row's and the header's source line. A meeting's post says what it is (briefing or summary) from its meeting.
    private func sourceLabel(for item: PickyInboxItemSummary) -> String {
        guard item.source.kind == .meeting else {
            return PickyHubInboxPresentation.sourceLabel(item.source, mainAgentName: identity.displayName)
        }
        return PickyHubInboxPresentation.meetingSourceLabel(item: item, meeting: item.source.meetingId.flatMap { meetings.meeting(id: $0) })
    }

    private func meetingPost(for item: PickyInboxItemSummary) -> PickyHubInboxMeetingPost? {
        guard item.source.kind == .meeting else { return nil }
        let meetingID = item.source.meetingId
        let summary = meetingID.flatMap { meetings.meeting(id: $0) }
        let pickles = dependencies.pickleOpener
        return PickyHubInboxMeetingPost(
            kind: PickyHubInboxPresentation.meetingPostKind(of: item, meeting: summary),
            meetingStatus: summary?.status,
            autoRecord: summary?.recordsAutomatically ?? false,
            actions: meetingID.flatMap { meetings.details[$0]?.actions } ?? [],
            canOpenPickle: { pickles.canOpen($0) },
            setActionDone: { number, done in
                guard let meetingID else { return }
                Task { @MainActor in _ = try? await meetings.setActionDone(meetingID, number: number, done: done) }
            },
            handOff: { numbers in
                guard let meetingID else { return }
                handOffMeetingActions(meetingID, numbers)
            },
            openPickle: { pickles.open($0) },
            setAutoRecord: { on in
                guard let meetingID else { return }
                Task { @MainActor in _ = try? await meetings.setAutoRecord(meetingID, on: on) }
            }
        )
    }

    private func loadMeetingDetail(of item: PickyInboxItemSummary) async {
        guard item.source.kind == .meeting, let id = item.source.meetingId, meetings.meeting(id: id) != nil else { return }
        _ = try? await meetings.get(id)
    }

    /// The meetings page hands actions to Pickles through the hand-off window when the app has one; else each gets its own.
    private func handOffMeetingActions(_ meetingID: String, _ numbers: [Int]) {
        if let onHandOff = dependencies.onHandOffMeetingActions {
            onHandOff(meetingID, numbers)
            return
        }
        Task { @MainActor in _ = try? await meetings.handOff(meetingID, numbers: numbers, mode: .each) }
    }

    /// Shown for a few seconds after a deletion; the Host removes the item when the bar goes away.
    @ViewBuilder private var undoBar: some View {
        if store.pendingRemoval != nil {
            HStack(spacing: PickyHubTheme.Spacing.field) {
                Text(verbatim: L10n.t("hub.inbox.deleted"))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                PickyHubTextLink(title: "hub.inbox.undo") { store.undoRemoval() }
            }
            .padding(.horizontal, PickyHubTheme.Spacing.field)
            .frame(minHeight: PickyHubTheme.Control.minimumHeight + 8)
            .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.surface, shadow: true)
            .padding(.bottom, PickyHubTheme.Layout.contentHorizontalPadding + PickyHubTheme.Spacing.field)
            .frame(maxWidth: 420)
            .accessibilityElement(children: .contain)
        }
    }

    // MARK: - Selection

    /// Keeps a selection that exists in the current tab. Only a visible page selects on its own, because selecting a new
    /// item opens it; an arrival while the user is elsewhere stays new.
    private func reconcileSelection() {
        guard isActive else { return }
        if let requested = navigator.pendingInboxItemID {
            if let item = store.item(id: requested) {
                tab = PickyInboxStore.Tab(state: item.state)
                navigator.consumePendingInboxItemID()
                store.select(item.id)
                return
            }
            // Wait for the first snapshot; once there is one, an item that is not in it is gone.
            guard store.usage != nil else { return }
            navigator.consumePendingInboxItemID()
        }
        let visible = store.items(in: tab)
        if let selected = store.selectedItemID, visible.contains(where: { $0.id == selected }) { return }
        store.select(visible.first?.id)
    }

    // MARK: - What the buttons do

    /// Opens an item on the same topic in the tab it is in. Selects first, so the tab change keeps it instead of picking the first row.
    private func openItem(_ id: String) {
        guard let target = store.item(id: id) else { return }
        store.select(target.id)
        tab = PickyInboxStore.Tab(state: target.state)
    }

    private func continuationRoute(for item: PickyInboxItemSummary) -> PickyHubInboxContinuation.Route {
        let sessions = dependencies.sessionListViewModel
        return PickyHubInboxContinuation.route(for: item.source) { id in sessions.sessions.contains { $0.id == id } }
    }

    private func canOpenSource(of item: PickyInboxItemSummary) -> Bool {
        switch item.source.kind {
        case .pickle:
            guard let id = item.source.sessionId else { return false }
            return dependencies.pickleOpener.canOpen(id)
        case .main, .task, .cron: return true
        case .meeting: return item.source.meetingId.map { meetings.meeting(id: $0) != nil } ?? false
        case .cli, .unknown: return false
        }
    }

    private func openSource(of item: PickyInboxItemSummary) {
        switch item.source.kind {
        case .main, .task: navigator.showConversation()
        case .pickle:
            if let id = item.source.sessionId, dependencies.pickleOpener.canOpen(id) { dependencies.pickleOpener.open(id) }
        case .cron: navigator.select(.calendar)
        case .meeting:
            guard let id = item.source.meetingId, meetings.meeting(id: id) != nil else { break }
            meetings.select(id)
            navigator.select(.meetings)
        case .cli, .unknown: break
        }
    }

    private func copyLink(of item: PickyInboxItemSummary) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString("picky://inbox/\(item.id)", forType: .string)
    }

    /// Sends the user's words to whoever left the item, then goes to that conversation.
    private func sendContinuation(for item: PickyInboxItemSummary) {
        let text = (drafts[item.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, sendingItemID == nil else { return }
        let route = continuationRoute(for: item)
        let context = PickyHubInboxContinuation.context(text: text, item: item, route: route)
        sendingItemID = item.id
        failedSendItemID = nil
        Task { @MainActor in
            defer { sendingItemID = nil }
            do {
                switch route {
                case .pickle(let sessionID):
                    try await dependencies.agentClient.send(PickyCommandEnvelope(type: .followUp, context: context, sessionId: sessionID, text: text))
                    dependencies.sessionListViewModel.recordSubmittedInput(sessionID: sessionID, text: text)
                    dependencies.pickleOpener.open(sessionID)
                case .main:
                    _ = try await dependencies.companionManager.submitToMainAgent(PickyAgentSubmission(transcript: text, context: context))
                    navigator.showConversation()
                }
                drafts[item.id] = nil
            } catch {
                failedSendItemID = item.id
            }
        }
    }
}
