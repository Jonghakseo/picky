//
//  PickyMeetingHUDController.swift
//  Picky
//
//  Connects meeting mode to the HUD (docs/meeting-mode-implementation.md, unit S4): it watches the meeting store and the
//  recorder's live transcript, writes the dock's meeting row and the New menu entry, keeps the meeting card panel in step,
//  and turns the buttons on them into store commands. What each view shows is decided by `PickyMeetingPresentationBuilder`;
//  this class owns the state the user changes (which card is open, which rows were closed) and the commands.
//
//  A virtual meeting (docs/virtual-meeting-implementation.md 6.6) reads the conversation engine's live state instead of the
//  recorder's, and its row and card have the conversation's commands: pause, go on, end, a typed sentence, and continuing a finished
//  conversation. A continued conversation's card starts with the transcript's earlier lines, which the engine does not keep.
//

import Combine
import Foundation
import Observation

/// A macOS banner for notes that finished while no dock was on screen to show the "정리됐어요" row. A click opens the meeting in the Hub.
struct PickyMeetingNotesBanner: Equatable {
    let title: String
    let subtitle: String
    let body: String
    /// `meeting-notes:<meeting id>`. Notes written again for the same meeting replace the banner; a click routes by the prefix.
    let identifier: String

    nonisolated static let identifierPrefix = "meeting-notes:"

    init(meeting: PickyMeetingSummary) {
        title = meeting.title
        subtitle = L10n.t("hub.nav.meetings")
        let count = meeting.actionCounts.total
        body = (count > 0 ? PickyMeetingCopy("meeting.dock.ready", .count(count)) : PickyMeetingCopy("meeting.dock.ready.none")).text
        identifier = Self.identifierPrefix + meeting.id
    }

    /// The meeting a banner's notification identifier stands for, or nil for notifications of other kinds.
    nonisolated static func meetingID(fromIdentifier identifier: String) -> String? {
        guard identifier.hasPrefix(identifierPrefix) else { return nil }
        let id = String(identifier.dropFirst(identifierPrefix.count))
        return id.isEmpty ? nil : id
    }
}

/// The Hub's meetings page showing a virtual meeting's finished notes. A continued conversation's notes keep their read state when
/// they are written again, so this, and not `notesUnread`, is how the dock learns the user saw them in the Hub.
enum PickyMeetingNotesSeen {
    static let hubNotification = Notification.Name("PickyMeetingNotesSeenInHub")
    private static let meetingIDKey = "meetingID"

    static func postFromHub(_ meetingID: String) {
        NotificationCenter.default.post(name: hubNotification, object: nil, userInfo: [meetingIDKey: meetingID])
    }

    static var inHub: AnyPublisher<String, Never> {
        NotificationCenter.default.publisher(for: hubNotification)
            .compactMap { $0.userInfo?[meetingIDKey] as? String }
            .eraseToAnyPublisher()
    }
}

@MainActor
final class PickyMeetingHUDController {
    struct Environment {
        /// The title of the Pickle with this session id, for an action's "피클 · ..." chip.
        var pickleTitle: (String) -> String?
        /// The dock's pinned, frequent, and recent Pickle folders, for the hand-off sheet's folder list.
        var handOffFolders: () -> PickyHubMeetingHandOffFolders? = { nil }
        var focusPickle: (String) -> Void
        /// Opens the Hub's meeting page with the meeting selected.
        var openMeetingPage: (String) -> Void
        /// Opens the mailbox with this item selected: the upcoming row's "브리핑".
        var openInboxItem: (String) -> Void = { _ in }
        /// The body of a mailbox item the app has loaded, for the briefing's preview on a planned meeting's card.
        var briefingBody: (String) -> String? = { _ in nil }
        /// Loads the item's body without selecting it or marking it opened (previewing it does not read it).
        var loadBriefing: (String) -> Void = { _ in }
        /// Fires when the mailbox's loaded bodies change.
        var briefingChanges: AnyPublisher<Void, Never> = Empty<Void, Never>(completeImmediately: false).eraseToAnyPublisher()
        /// A command the user gave failed; say so outside the card.
        var reportProblem: (String) -> Void
        /// True while some display shows its dock: visible and not minimized.
        var isDockShown: () -> Bool = { true }
        /// Notes finished while no dock is on screen.
        var postNotesBanner: (PickyMeetingNotesBanner) -> Void = { _ in }
        /// Sends a message to the main agent: the card's "이 회의에 물어보기".
        var submitToMainAgent: (PickyAgentSubmission) async throws -> Void = { _ in }
        /// The id of a meeting whose finished notes the Hub shows (`PickyMeetingNotesSeen`).
        var notesSeenInHub: AnyPublisher<String, Never> = PickyMeetingNotesSeen.inHub
        var now: () -> Date = { Date() }
    }

    private let store: PickyMeetingStore
    private let coordinator: PickyMeetingCoordinator
    private let dockState: PickyHUDDockMeetingState
    private let cardPanel: PickyMeetingCardPanelController
    private let handoffWindow: PickyMeetingHandoffWindowController
    private let callDetector: PickyMeetingCallDetector?
    private let environment: Environment
    private var cancellables: Set<AnyCancellable> = []

    /// Meetings seen recording or processing since the app started; only these show "정리됨" in the dock.
    private var observed: Set<String> = []
    /// Virtual meetings continued after they had notes, until the user saw the new notes on the card or in the Hub
    /// (`PickyMeetingPresentationBuilder.continuedConversations`).
    private var continuedConversations: Set<String> = []
    /// Finished conversations whose "이어서 대화" the Host has not answered yet: the card's button waits and takes no second press.
    private var continuingMeetingIDs: Set<String> = []
    /// Failed meetings whose dock row the user opened: the row has no dismiss button, so opening it retires it.
    private var openedFailures: Set<String> = []
    private var handoverDeclined: Set<String> = []
    /// Planned meetings whose "곧 시작" row the user closed, and calls the user said no to ("괜찮아요"), by call id.
    private var upcomingDismissed: Set<String> = []
    private var dismissedCalls: Set<String> = []
    private var openCardMeetingID: String?
    private var isRefreshing = false
    private var detailRequests: [String: Date] = [:]
    private var lastDockKey: DockKey?
    private var lastNewMenuState: PickyNewMenuMeetingEntry.State?
    private var lastCard: PickyMeetingCardPresentation?
    /// Each meeting's status at the last refresh, to see notes that just finished.
    private var lastStatuses: [String: PickyMeetingStatus] = [:]
    /// A continued conversation's transcript before the run that is going on now, by meeting id, with the offset it was read up to.
    private var earlierLines: [String: (offset: Int, lines: [PickyMeetingCardLine])] = [:]
    private var earlierLinesRequests: [String: Int] = [:]
    /// The listening or audio failure last said outside the card, so it is said once.
    private var reportedConversationFailure: PickyConversationFailure?

    private struct DockKey: Equatable {
        var meetingID: String
        var title: String
        var phase: PickyHUDDockMeetingPhase
    }

    init(
        store: PickyMeetingStore,
        coordinator: PickyMeetingCoordinator,
        dockState: PickyHUDDockMeetingState,
        cardPanel: PickyMeetingCardPanelController,
        handoffWindow: PickyMeetingHandoffWindowController,
        callDetector: PickyMeetingCallDetector? = nil,
        environment: Environment
    ) {
        self.store = store
        self.coordinator = coordinator
        self.dockState = dockState
        self.cardPanel = cardPanel
        self.handoffWindow = handoffWindow
        self.callDetector = callDetector
        self.environment = environment
        cardPanel.onClose = { [weak self] in self?.closeCard() }
        cardPanel.model.callbacks = cardCallbacks()
        observe()
        refresh()
    }

    // MARK: - Observing

    private func observe() {
        let live = coordinator.capture.live
        let triggers: [AnyPublisher<Void, Never>] = [
            store.$meetings.map { _ in }.eraseToAnyPublisher(),
            store.$details.map { _ in }.eraseToAnyPublisher(),
            coordinator.$groqFinishedMilliseconds.map { _ in }.eraseToAnyPublisher(),
            live.$lines.map { _ in }.eraseToAnyPublisher(),
            live.$health.map { _ in }.eraseToAnyPublisher(),
            live.$elapsed.map { _ in }.eraseToAnyPublisher(),
            coordinator.$conversationOffsets.map { _ in }.eraseToAnyPublisher(),
            // The settings say whether to listen for calls and how early the upcoming row shows.
            store.$settings.map { _ in }.eraseToAnyPublisher(),
            // A planned meeting's card shows its briefing once the mailbox has loaded the body.
            environment.briefingChanges,
            // A planned meeting's time comes without any event, so the handover check also runs on a slow clock.
            Timer.publish(every: 20, on: .main, in: .common).autoconnect().map { _ in }.eraseToAnyPublisher(),
        ]
        if let callDetector { triggersFromDetector(callDetector) }
        // `@Published` emits before it stores; hop to the next turn so `refresh` reads the new values.
        Publishers.MergeMany(triggers)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] in self?.refresh() }
            .store(in: &cancellables)
        // Posted from a view update; the next turn changes the dock.
        environment.notesSeenInHub
            .receive(on: DispatchQueue.main)
            .sink { [weak self] id in self?.retireContinuedNotes(of: id) }
            .store(in: &cancellables)
        observeConversation()
    }

    /// The conversation engine's live state is `@Observable`; each change refreshes once and watches again.
    private func observeConversation() {
        let live = coordinator.conversation.live
        withObservationTracking {
            _ = live.lines
            _ = live.floor
            _ = live.elapsed
            _ = live.failure
        } onChange: { [weak self] in
            Task { @MainActor [weak self] in
                self?.refresh()
                self?.observeConversation()
            }
        }
    }

    private var detectorCancellable: AnyCancellable?

    private func triggersFromDetector(_ detector: PickyMeetingCallDetector) {
        detectorCancellable = detector.$call
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in self?.refresh() }
    }

    /// Re-derives everything the HUD shows. Cheap and idempotent: each target only changes when its value does.
    func refresh() {
        isRefreshing = true
        defer { isRefreshing = false }
        let now = environment.now()
        let meetings = store.meetings
        observed = PickyMeetingPresentationBuilder.observedMeetings(observed, after: meetings)
        continuedConversations = PickyMeetingPresentationBuilder.continuedConversations(continuedConversations, after: meetings)
        let recording = meetings.first { $0.status == .recording || $0.status == .paused }
        // Listening for calls waits for the Host's settings: before them nothing says whether the user turned it off.
        callDetector?.setEnabled(store.settings?.detectCalls == true)
        announceFinishedNotes(meetings)
        reportConversationFailure()
        // The card first: closing it changes what the dock keeps (finished notes stay while their card is open).
        refreshCard(meetings: meetings, now: now)
        refreshDock(meetings: meetings, now: now)
        refreshNewMenu(recording: recording)
    }

    /// The recording time of a meeting this app is recording: the capture's clock, which the dock and the card show. Nil when this
    /// app does not capture it.
    func liveElapsed(for meetingID: String) -> TimeInterval? {
        liveSnapshot(for: meetingID)?.elapsed
    }

    private func liveSnapshot(for meetingID: String) -> PickyMeetingLiveSnapshot? {
        if let conversation = conversationSnapshot(for: meetingID) {
            // The Hub's banner and a memo's position read the conversation's clock.
            return PickyMeetingLiveSnapshot(lines: [], health: .listening, elapsed: conversation.elapsed)
        }
        guard coordinator.capture.activeMeetingID == meetingID else { return nil }
        let live = coordinator.capture.live
        return PickyMeetingLiveSnapshot(lines: live.lines, health: live.health, elapsed: live.elapsed)
    }

    /// The conversation this app runs for the meeting, with a continued conversation's earlier lines once they are read.
    private func conversationSnapshot(for meetingID: String) -> PickyMeetingConversationSnapshot? {
        guard coordinator.conversation.activeMeetingID == meetingID else { return nil }
        let live = coordinator.conversation.live
        let offset = coordinator.conversationOffsets[meetingID] ?? 0
        var earlier: [PickyMeetingCardLine] = []
        if offset > 0 {
            if let held = earlierLines[meetingID], held.offset == offset { earlier = held.lines } else { loadEarlierLines(meetingID, before: offset) }
        }
        return PickyMeetingConversationSnapshot(
            lines: live.lines, floor: live.floor, elapsed: live.elapsed, failure: live.failure, earlierLines: earlier, isPreparing: live.isPreparing)
    }

    /// Reads the transcript up to where the continued conversation began, once per run.
    private func loadEarlierLines(_ meetingID: String, before offset: Int) {
        guard earlierLinesRequests[meetingID] != offset else { return }
        earlierLinesRequests[meetingID] = offset
        Task { @MainActor [weak self, store] in
            do {
                let segments = try await store.transcript(meetingID, toMs: offset)
                let lines = PickyMeetingPresentationBuilder.conversationLines(segments.filter { $0.startMs < offset })
                self?.earlierLines[meetingID] = (offset, Array(lines.suffix(PickyConversationLive.maximumLines)))
                self?.refresh()
            } catch {
                self?.earlierLinesRequests[meetingID] = nil
                self?.environment.reportProblem(Self.describe(error))
            }
        }
    }

    /// A listening failure, or the audio device stopping, has no place on the card's status line; it is said outside the card once.
    /// The engine keeps its failure until the next conversation starts, so one that ended the conversation is still said when the
    /// stop finished before this looked (the audio stopping ends the conversation at once).
    private func reportConversationFailure() {
        let failure = coordinator.conversation.live.failure
        guard failure != reportedConversationFailure else { return }
        reportedConversationFailure = failure
        switch failure {
        case .listeningFailed?, .audioStopped?:
            if let failure { environment.reportProblem(failure.copy.text) }
        case .replyFailed?, .voiceFailed?, nil:
            break
        }
    }

    /// The dock's row says the notes are ready. With every dock hidden or minimized it has nowhere to show, so a banner stands in.
    /// Only a change seen here counts: notes that were ready before the app connected are not announced again.
    private func announceFinishedNotes(_ meetings: [PickyMeetingSummary]) {
        var statuses: [String: PickyMeetingStatus] = [:]
        for meeting in meetings {
            statuses[meeting.id] = meeting.status
            // Only first notes: rewritten ones belong to a meeting the user is already looking at (`observedMeetings`).
            let isNew = meeting.hasUnreadNotes || (meeting.status == .ready && continuedConversations.contains(meeting.id))
            guard isNew, observed.contains(meeting.id), let before = lastStatuses[meeting.id], before != .ready else { continue }
            if !environment.isDockShown() { environment.postNotesBanner(PickyMeetingNotesBanner(meeting: meeting)) }
        }
        lastStatuses = statuses
    }

    // MARK: - Dock row

    private func refreshDock(meetings: [PickyMeetingSummary], now: Date) {
        let lead = TimeInterval((store.settings?.briefingLeadMinutes ?? PickyMeetingSettings.defaultBriefingLeadMinutes) * 60)
        guard let row = PickyMeetingPresentationBuilder.dockRow(
            meetings: meetings, observed: observed, openedFailures: openedFailures, handoverDeclined: handoverDeclined,
            upcomingDismissed: upcomingDismissed, upcomingLead: lead, openCardMeetingID: openCardMeetingID,
            continuedConversations: continuedConversations, detectedCall: callDetector?.call, dismissedCalls: dismissedCalls, now: now
        ) else {
            clearDock()
            return
        }
        switch row {
        case .meeting(let choice):
            guard let phase = PickyMeetingPresentationBuilder.dockPhase(
                for: choice, live: liveSnapshot(for: choice.meeting.id), conversation: conversationSnapshot(for: choice.meeting.id),
                settings: store.settings, now: now) else {
                clearDock()
                return
            }
            presentDock(meetingID: choice.meeting.id, title: choice.meeting.title, phase: phase) { [self] in
                meetingPresentation(choice, phase: phase)
            }
        case .detectedCall(let call):
            presentDock(meetingID: PickyMeetingPresentationBuilder.callCardID(call), title: call.appName, phase: PickyMeetingPresentationBuilder.dockPhase(for: call)) { [self] in
                callPresentation(call)
            }
        }
    }

    private func clearDock() {
        if dockState.presentation != nil { dockState.presentation = nil }
        lastDockKey = nil
    }

    /// Writes the row only when what it shows changed; `make` builds the row with its buttons.
    private func presentDock(meetingID: String, title: String, phase: PickyHUDDockMeetingPhase, make: () -> PickyHUDDockMeetingPresentation) {
        let key = DockKey(meetingID: meetingID, title: title, phase: phase)
        guard key != lastDockKey else { return }
        lastDockKey = key
        dockState.presentation = make()
    }

    private func meetingPresentation(_ choice: PickyMeetingPresentationBuilder.DockChoice, phase: PickyHUDDockMeetingPhase) -> PickyHUDDockMeetingPresentation {
        let id = choice.meeting.id
        let status = choice.meeting.status
        let briefingItemID = choice.meeting.briefingItemId
        let handoverNextID: String? = if case .handover(let next) = choice.kind { next.id } else { nil }
        return PickyHUDDockMeetingPresentation(
            meetingID: id, title: choice.meeting.title, phase: phase,
            // A failed meeting has no card (nothing to read yet): its row opens the Hub's page, where the failure is explained, and
            // is done with: it has no dismiss button.
            // The row that asks about switching is the recording's own, so it opens the recording's card, where the same question
            // stands at the top; a planned meeting's card is the one before its recording.
            onOpen: { [weak self] in
                if status == .failed { self?.openFailure(id) } else { self?.toggleCard(id) }
            },
            onStop: { [weak self] in self?.stop(id) },
            onDecline: { [weak self] in self?.declinePlanned(id) },
            onContinue: { [weak self] in if let handoverNextID { self?.declineHandover(handoverNextID) } },
            onSwitch: { [weak self] in if let handoverNextID { self?.switchRecording(to: handoverNextID) } },
            onStart: { [weak self] in self?.startPlanned(id) },
            onBriefing: { [weak self] in
                guard let briefingItemID else { return }
                self?.environment.openInboxItem(briefingItemID)
            },
            onPrepareBriefing: { [weak self] in self?.prepareBriefing(id) },
            onPause: { [weak self] in self?.run { _ = try await $0.pauseRecording(id) } },
            onResume: { [weak self] in self?.run { _ = try await $0.resumeRecording(id) } }
        )
    }

    private func callPresentation(_ call: PickyDetectedCall) -> PickyHUDDockMeetingPresentation {
        PickyHUDDockMeetingPresentation(
            meetingID: PickyMeetingPresentationBuilder.callCardID(call), title: call.appName, phase: PickyMeetingPresentationBuilder.dockPhase(for: call),
            onOpen: { [weak self] in self?.toggleCard(PickyMeetingPresentationBuilder.callCardID(call)) },
            onDecline: { [weak self] in self?.dismissCall(call) },
            onStart: { [weak self] in self?.startRecording(call: call) }
        )
    }

    private func openFailure(_ id: String) {
        openedFailures.insert(id)
        environment.openMeetingPage(id)
        refresh()
    }

    private func dismissUpcoming(_ id: String) {
        upcomingDismissed.insert(id)
        lastDockKey = nil
        refresh()
    }

    /// "기록 안 함" on a call: it is not asked about again; a later call of the same app is a new one.
    private func dismissCall(_ call: PickyDetectedCall) {
        dismissedCalls.insert(call.id)
        lastDockKey = nil
        refresh()
    }

    private func declineHandover(_ plannedID: String) {
        handoverDeclined.insert(plannedID)
        lastDockKey = nil
        refresh()
    }

    // MARK: - New menu

    private func refreshNewMenu(recording: PickyMeetingSummary?) {
        let state: PickyNewMenuMeetingEntry.State
        if let recording {
            state = .recording(elapsed: liveSnapshot(for: recording.id)?.elapsed ?? recording.startedAt.map { max(0, environment.now().timeIntervalSince($0)) } ?? 0)
        } else {
            state = .idle
        }
        guard state != lastNewMenuState else { return }
        lastNewMenuState = state
        let recordingID = recording?.id
        dockState.newMenuEntry = PickyNewMenuMeetingEntry(
            state: state,
            onStart: { [weak self] in self?.startRecording() },
            onOpenRecording: { [weak self] in
                guard let recordingID else { return }
                self?.openCard(recordingID)
            }
        )
    }

    // MARK: - Card

    func openCard(_ meetingID: String) {
        // The card moves to another meeting: the one it showed was seen, as if its card had closed.
        if let shown = openCardMeetingID, shown != meetingID { retireContinuedNotes(of: shown, refreshing: false) }
        let wasPresented = cardPanel.isPresented
        openCardMeetingID = meetingID
        refresh()
        // The New menu asks for a card that may be open already, on a Space the user cannot see.
        if wasPresented { cardPanel.showAgainIfUnseen() }
        cardPanel.logEvent("open requested")
    }

    /// A continued conversation's new notes were seen (on its card, or in the Hub): its "정리됐어요" row retires as first notes' does
    /// once read. Notes still being written are not seen yet.
    private func retireContinuedNotes(of meetingID: String, refreshing: Bool = true) {
        guard store.meeting(id: meetingID)?.status == .ready, continuedConversations.remove(meetingID) != nil else { return }
        if refreshing, !isRefreshing { refresh() }
    }

    /// The dock row's open button. The card belongs to the display it was opened on, so the row on another display's dock
    /// brings it there instead of closing it. A card that is open but not on the Space the user is looking at is shown again, since
    /// the user asked to see it.
    private func toggleCard(_ meetingID: String) {
        guard openCardMeetingID == meetingID else { return openCard(meetingID) }
        cardPanel.logEvent("toggled while open")
        if cardPanel.moveToOpeningDisplay() || cardPanel.showAgainIfUnseen() { return }
        closeCard()
    }

    private func closeCard() {
        if let id = openCardMeetingID { retireContinuedNotes(of: id, refreshing: false) }
        openCardMeetingID = nil
        lastCard = nil
        cardPanel.model.presentation = nil
        cardPanel.dismiss()
        // The dock row of notes that were kept for the open card retires now; a refresh in progress gets to the dock itself.
        if !isRefreshing { refresh() }
    }

    private func refreshCard(meetings: [PickyMeetingSummary], now: Date) {
        guard let id = openCardMeetingID else { return }
        if let callID = PickyMeetingPresentationBuilder.callID(ofCardID: id) {
            // The call's card goes when the call ends or the user said no to it.
            guard let call = callDetector?.call, call.id == callID, !dismissedCalls.contains(callID) else { return closeCard() }
            return show(PickyMeetingPresentationBuilder.callCard(for: call))
        }
        guard let meeting = meetings.first(where: { $0.id == id }) else {
            closeCard()
            return
        }
        ensureDetail(of: meeting)
        // Finished notes on a card the user can see count as read, the way opening them in the Hub does.
        defer { if meeting.hasUnreadNotes, cardPanel.isVisible { store.markNotesRead(id) } }
        // While this meeting records, a planned one whose time came is offered as the next recording (the dock's question). A
        // virtual meeting is not asked about.
        let recording = !meeting.isVirtual && (meeting.status == .recording || meeting.status == .paused)
        let handoverNext = recording
            ? PickyMeetingPresentationBuilder.handoverCandidate(meetings: meetings, excluding: handoverDeclined, now: now) : nil
        var briefingBody: String?
        if meeting.status == .planned, let briefingID = meeting.briefingItemId {
            briefingBody = environment.briefingBody(briefingID)
            // The store skips a body it holds or is already asking for.
            if briefingBody == nil { environment.loadBriefing(briefingID) }
        }
        let presentation = PickyMeetingPresentationBuilder.card(
            for: meeting, detail: store.details[id], live: liveSnapshot(for: id),
            groqFinishedMilliseconds: coordinator.groqFinishedMilliseconds[id],
            pickleTitle: environment.pickleTitle, handoverNext: handoverNext, briefingBody: briefingBody, settings: store.settings,
            conversation: conversationSnapshot(for: id), isContinuing: continuingMeetingIDs.contains(id), now: now
        )
        guard let presentation else {
            // Failed meetings, or a finished one whose notes are still loading, have no card to show yet.
            if meeting.status != .ready { closeCard() }
            return
        }
        show(presentation)
    }

    private func show(_ presentation: PickyMeetingCardPresentation) {
        guard presentation != lastCard else { return }
        lastCard = presentation
        cardPanel.model.presentation = presentation
        if cardPanel.isPresented { cardPanel.refreshPlacement() } else { cardPanel.present() }
    }

    /// The done card needs the notes and actions, and a Groq transcription's card the run's start time, which only a full
    /// `getMeeting` carries.
    private func ensureDetail(of meeting: PickyMeetingSummary) {
        let needsRuns = meeting.status == .transcribing && PickyMeetingTranscriber.isGroq(meeting.transcriber ?? "")
        // A conversation's card counts the materials still being read.
        let needsMaterials = meeting.isVirtual && (meeting.status == .recording || meeting.status == .paused)
        guard meeting.status == .ready || needsRuns || needsMaterials else { return }
        if let held = store.details[meeting.id], held.summary.updatedAt >= meeting.updatedAt { return }
        guard detailRequests[meeting.id] != meeting.updatedAt else { return }
        detailRequests[meeting.id] = meeting.updatedAt
        Task { @MainActor [store, environment] in
            do { _ = try await store.get(meeting.id) } catch { environment.reportProblem(Self.describe(error)) }
        }
    }

    private func cardCallbacks() -> PickyMeetingCardCallbacks {
        var callbacks = PickyMeetingCardCallbacks()
        callbacks.onTogglePause = { [weak self] in self?.togglePause() }
        callbacks.onStop = { [weak self] in
            guard let id = self?.openCardMeetingID else { return }
            self?.stop(id)
        }
        callbacks.onOpenMeetingPage = { [weak self] in
            guard let id = self?.openCardMeetingID else { return }
            self?.environment.openMeetingPage(id)
        }
        callbacks.onFinishWithApple = { [weak self] in
            guard let id = self?.openCardMeetingID else { return }
            self?.run { _ = try await $0.retranscribe(id, transcriber: PickyMeetingTranscriber.apple) }
        }
        callbacks.onFinishRestWithApple = { [weak self] in
            guard let id = self?.openCardMeetingID else { return }
            self?.run { _ = try await $0.finishTranscriptWithApple(id) }
        }
        callbacks.onSubmitMemo = { [weak self] text in self?.addMemo(text) }
        callbacks.onAsk = { [weak self] question in self?.ask(question) }
        callbacks.onHandOff = { [weak self] in
            guard let id = self?.openCardMeetingID else { return }
            self?.beginHandoff(meetingID: id, only: nil)
        }
        callbacks.onRetryAction = { [weak self] number in
            guard let id = self?.openCardMeetingID else { return }
            self?.beginHandoff(meetingID: id, only: number)
        }
        callbacks.onSetActionDone = { [weak self] number, done in
            guard let id = self?.openCardMeetingID else { return }
            self?.run { _ = try await $0.setActionDone(id, number: number, done: done) }
        }
        callbacks.onRemoveAction = { [weak self] number in
            guard let id = self?.openCardMeetingID else { return }
            self?.run { _ = try await $0.removeAction(id, number: number) }
        }
        callbacks.onOpenPickle = { [weak self] number in self?.openPickle(actionNumber: number) }
        callbacks.onStartRecording = { [weak self] in self?.startFromCard() }
        callbacks.onDeclineRecording = { [weak self] in self?.declineFromCard() }
        callbacks.onSetAutoRecord = { [weak self] on in
            guard let id = self?.openCardMeetingID else { return }
            self?.run { _ = try await $0.setAutoRecord(id, on: on) }
        }
        callbacks.onOpenBriefing = { [weak self] in
            guard let id = self?.openCardMeetingID, let briefingID = self?.store.meeting(id: id)?.briefingItemId else { return }
            self?.environment.openInboxItem(briefingID)
        }
        callbacks.onPrepareBriefing = { [weak self] in
            guard let id = self?.openCardMeetingID else { return }
            self?.prepareBriefing(id)
        }
        callbacks.onSubmitTyped = { [weak self] text in
            guard let self, let id = openCardMeetingID else { return }
            coordinator.submitTyped(meetingID: id, text: text)
        }
        callbacks.onContinueConversation = { [weak self] in
            guard let id = self?.openCardMeetingID else { return }
            self?.continueConversation(id)
        }
        callbacks.onKeepRecording = { [weak self] nextID in self?.declineHandover(nextID) }
        callbacks.onSwitchRecording = { [weak self] nextID in self?.switchRecording(to: nextID) }
        return callbacks
    }

    // MARK: - Commands

    func startRecording() {
        run { [weak self] store in
            let meeting = try await store.startRecording()
            self?.openCard(meeting.id)
        }
    }

    /// "브리핑 준비" or "다시 준비" on the upcoming row or the card: the Host writes it now; the row and the card follow the meeting's
    /// `briefingWriting`, then its post (or `briefingFailure`).
    private func prepareBriefing(_ id: String) {
        run { try await $0.prepareBriefing(id) }
    }

    /// "기록 시작" on the upcoming row: records the planned meeting itself, so its notes and actions land on it.
    private func startPlanned(_ plannedID: String) {
        run { [weak self] store in
            let meeting = try await store.startRecording(meetingID: plannedID)
            self?.openCard(meeting.id)
        }
    }

    /// "기록 시작" on a detected call: a new meeting titled after the app, with no event.
    private func startRecording(call: PickyDetectedCall) {
        let title = PickyMeetingCopy("meeting.dock.detected.title", .string(call.appName)).text
        run { [weak self] store in
            let meeting = try await store.startRecording(title: title)
            self?.openCard(meeting.id)
        }
    }

    /// "기록 시작" on the card before a recording: the planned meeting itself, or the call. The card then turns into the live card.
    private func startFromCard() {
        guard let id = openCardMeetingID else { return }
        if let callID = PickyMeetingPresentationBuilder.callID(ofCardID: id) {
            guard let call = callDetector?.call, call.id == callID else { return }
            startRecording(call: call)
        } else {
            startPlanned(id)
        }
    }

    /// "기록 안 함": closes the card and the dock row. A planned meeting that records by itself stops doing so, or the answer would be
    /// overruled when it starts; a call is not asked about again.
    private func declineFromCard() {
        guard let id = openCardMeetingID else { return }
        if let callID = PickyMeetingPresentationBuilder.callID(ofCardID: id) {
            let call = callDetector?.call.flatMap { $0.id == callID ? $0 : nil }
            closeCard()
            if let call { dismissCall(call) }
            return
        }
        declinePlanned(id)
    }

    /// "기록 안 함" on a planned meeting, from its dock row or its card: its row and card go, and one that records by itself stops
    /// doing so, or the answer would be overruled when it starts.
    private func declinePlanned(_ id: String) {
        if store.meeting(id: id)?.recordsAutomatically == true {
            run { _ = try await $0.setAutoRecord(id, on: false) }
        }
        if openCardMeetingID == id { closeCard() }
        dismissUpcoming(id)
    }

    private func switchRecording(to plannedID: String) {
        run { [weak self] store in
            let meeting = try await store.startRecording(meetingID: plannedID, switchRecording: true)
            self?.handoverDeclined.insert(plannedID)
            self?.openCard(meeting.id)
        }
    }

    /// "이어서 대화" on a finished conversation's card. One press at a time; a refusal is said in the app's words, not the Host's.
    private func continueConversation(_ id: String) {
        guard !continuingMeetingIDs.contains(id) else { return }
        continuingMeetingIDs.insert(id)
        refresh()
        Task { @MainActor [weak self, store, environment] in
            do {
                _ = try await store.continueVirtual(id)
            } catch {
                environment.reportProblem(PickyHubMeetingsPresentation.errorMessage(error))
            }
            self?.continuingMeetingIDs.remove(id)
            self?.refresh()
        }
    }

    func stop(_ meetingID: String) {
        run { _ = try await $0.stopRecording(meetingID) }
    }

    /// Saves a note on the open card's meeting, at the recording's clock.
    private func addMemo(_ text: String) {
        guard let id = openCardMeetingID, let meeting = store.meeting(id: id) else { return }
        let atMs = PickyMeetingPresentationBuilder.memoPosition(of: meeting, live: liveSnapshot(for: id), now: environment.now())
        run { _ = try await $0.addMemo(id, text: text, atMs: atMs) }
    }

    /// Sends a question about the open card's meeting to the main agent.
    private func ask(_ question: String) {
        guard let id = openCardMeetingID, let meeting = store.meeting(id: id) else { return }
        let submission = PickyMeetingAsk.submission(question: question, meetingTitle: meeting.title, meetingID: id)
        Task { @MainActor [environment] in
            do { try await environment.submitToMainAgent(submission) } catch { environment.reportProblem(Self.describe(error)) }
        }
    }

    private func togglePause() {
        guard let id = openCardMeetingID, let meeting = store.meetings.first(where: { $0.id == id }) else { return }
        let resume = meeting.status == .paused
        run { _ = resume ? try await $0.resumeRecording(id) : try await $0.pauseRecording(id) }
    }

    private func openPickle(actionNumber: Int) {
        guard let id = openCardMeetingID,
              let sessionID = store.details[id]?.actions.first(where: { $0.number == actionNumber })?.pickleSessionId else { return }
        environment.focusPickle(sessionID)
    }

    /// Runs one store command; a refusal is shown outside the card, because the card may not be on screen.
    private func run(_ command: @escaping @MainActor (PickyMeetingStore) async throws -> Void) {
        Task { @MainActor [store, environment] in
            do { try await command(store) } catch { environment.reportProblem(Self.describe(error)) }
        }
    }

    private static func describe(_ error: Error) -> String {
        if case PickyMeetingCommandError.refused(_, let message) = error { return message }
        return String(describing: error)
    }

    // MARK: - Hand-off

    /// Opens the confirmation for the card's "피클에 맡기기…", beside the card. `only` is the action a "다시 맡기기" asked for: the
    /// sheet then starts with just that one checked.
    func beginHandoff(meetingID: String, only number: Int?) {
        Task { @MainActor [self] in
            do {
                let detail: PickyMeetingDetail
                if let held = store.details[meetingID] { detail = held } else { detail = try await store.get(meetingID) }
                let folders = environment.handOffFolders()
                let presentation = PickyMeetingPresentationBuilder.handoff(
                    actions: detail.actions, only: number,
                    pinnedFolders: folders?.pinned() ?? [], recentFolders: folders?.recent() ?? []
                )
                guard !presentation.items.isEmpty else { return }
                let anchor = cardPanel.screenAnchor.map { PickyMeetingHandoffWindowController.CardAnchor(card: $0.card, visibleFrame: $0.visibleFrame) }
                handoffWindow.present(presentation, folders: folders, anchor: anchor) { [weak self] choice in
                    self?.confirmHandoff(meetingID: meetingID, choice: choice)
                }
            } catch {
                environment.reportProblem(Self.describe(error))
            }
        }
    }

    /// One Pickle takes every checked action, drafts included: the sheet's button promises one hand-off, and a Pickle given related
    /// work keeps one thread. The command gets exactly the numbers the user left checked.
    private func confirmHandoff(meetingID: String, choice: PickyMeetingHandoffChoice) {
        guard !choice.numbers.isEmpty else { return }
        Task { @MainActor [store, environment] in
            do { _ = try await store.handOff(meetingID, numbers: choice.numbers, mode: .group, cwd: choice.folder) } catch { environment.reportProblem(Self.describe(error)) }
        }
    }
}
