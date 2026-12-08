//
//  PickyMeetingPresentationBuilder.swift
//  Picky
//
//  Turns the Host's meeting records and the recorder's live transcript into the values the meeting views draw
//  (docs/meeting-mode-implementation.md, unit S4). The views in `Picky/HUD/Meetings` and `PickyHUDDockMeetingViews`
//  only render these; the rules for which meeting the dock shows and which phase each card is in live here, in pure
//  functions, so they can be checked without a window.
//

import Foundation

/// What the recorder shows right now, copied off `PickyMeetingLiveTranscript`.
struct PickyMeetingLiveSnapshot: Equatable {
    var lines: [PickyMeetingLiveLine]
    var health: PickyMeetingLiveHealth
    var elapsed: TimeInterval
}

/// What the conversation engine shows right now for a virtual meeting, copied off `PickyConversationLive`.
struct PickyMeetingConversationSnapshot: Equatable {
    var lines: [PickyConversationLine]
    var floor: PickyConversationFloor
    /// Recorded time without the pauses, a continued conversation's earlier part included.
    var elapsed: TimeInterval
    var failure: PickyConversationFailure?
    /// The transcript's lines from before this run of a continued conversation, oldest first.
    var earlierLines: [PickyMeetingCardLine] = []
    /// The engine took the conversation and is still getting ready (`PickyConversationLive.isPreparing`).
    var isPreparing = false
}

enum PickyMeetingPresentationBuilder {
    // MARK: - Which meeting the dock shows

    struct DockChoice: Equatable {
        enum Kind: Equatable {
            /// The meeting itself: recording, being turned into notes, or ready.
            case meeting
            /// `meeting` is the one recording; `next` is the planned meeting whose time came, which the row asks about moving to.
            case handover(next: PickyMeetingSummary)
            /// `meeting` is a planned one that starts soon (or just started) while nothing records.
            case upcoming
        }

        var meeting: PickyMeetingSummary
        var kind: Kind
    }

    /// A planned meeting this close to starting (or already started, for a while) asks whether to move the recording.
    static let handoverLead: TimeInterval = 60
    static let handoverGrace: TimeInterval = 15 * 60
    /// The upcoming row shows from the briefing's lead time before the start (10 minutes unless the settings say otherwise) until
    /// ten minutes after it, when a meeting nobody recorded stops asking.
    static let upcomingGrace: TimeInterval = 10 * 60

    /// The meetings the dock and the notes banner may bring back once they finish (`observed` of `dockChoice`), after one more look at
    /// `meetings`. A meeting seen recording or on its way to its first notes joins. One whose notes are being written again (a voice was
    /// named, the user asked, or it was transcribed again) leaves: the user is looking at it in the Hub, so rewritten notes do not come
    /// back to the top of the dock or post a banner.
    static func observedMeetings(_ observed: Set<String>, after meetings: [PickyMeetingSummary]) -> Set<String> {
        var next = observed
        for meeting in meetings {
            switch meeting.status {
            case .recording, .paused:
                next.insert(meeting.id)
            case .transcribing, .waitingApp, .summarizing:
                // A continued conversation keeps its earlier notes until the new ones replace them; it is not a rewrite.
                if meeting.hasNotes != true { next.insert(meeting.id) } else if !meeting.isVirtual { next.remove(meeting.id) }
            case .planned, .ready, .failed:
                break
            }
        }
        return next
    }

    /// Virtual meetings continued after they had notes (`continueVirtualMeeting`), seen talking since the app started. Their notes are
    /// written again when the talk ends, and the Host keeps the notes' read state for a rewrite, so this set is what brings "정리하는
    /// 중" and "정리됐어요" back to the dock for them (`continuedConversations` of `dockChoice`). The controller takes a meeting out once
    /// the user saw its new notes: on its card (closed, or moved to another meeting) or in the Hub; a meeting the Host no longer lists
    /// leaves by itself.
    static func continuedConversations(_ continued: Set<String>, after meetings: [PickyMeetingSummary]) -> Set<String> {
        var next = continued.intersection(meetings.map(\.id))
        for meeting in meetings where meeting.isVirtual && meeting.hasNotes == true && (meeting.status == .recording || meeting.status == .paused) {
            next.insert(meeting.id)
        }
        return next
    }

    /// - Parameters:
    ///   - observed: meetings seen recording or on the way to their first notes since the app started (`observedMeetings`); a `ready`
    ///     or `failed` meeting shows only if it is one of them, so old meetings do not come back on every launch and rewritten notes
    ///     do not come back at all.
    ///   - openedFailures: failed meetings whose row the user opened (it opens the Hub's page, where the failure is explained); the
    ///     row has no dismiss button, so opening it is how it retires. Notes a later retry makes are not affected.
    ///   - handoverDeclined: planned meetings the user chose to skip.
    ///   - upcomingDismissed: planned meetings whose upcoming row the user closed.
    ///   - upcomingLead: how long before its start a planned meeting shows (the settings' briefing lead time).
    ///   - openCardMeetingID: the meeting whose card is open. Its finished notes stay in the dock until the card closes, even
    ///     though opening the card read them; any other ready meeting leaves the dock once its notes are read.
    ///   - continuedConversations: continued virtual meetings (`continuedConversations(_:after:)`): their notes being written again
    ///     and the notes once written show like first notes.
    static func dockChoice(
        meetings: [PickyMeetingSummary],
        observed: Set<String>,
        openedFailures: Set<String>,
        handoverDeclined: Set<String>,
        upcomingDismissed: Set<String> = [],
        upcomingLead: TimeInterval = TimeInterval(PickyMeetingSettings.defaultBriefingLeadMinutes * 60),
        openCardMeetingID: String? = nil,
        continuedConversations: Set<String> = [],
        now: Date
    ) -> DockChoice? {
        if let recording = meetings.first(where: { $0.status == .recording || $0.status == .paused }) {
            // The recording stays the row's subject; the next meeting is only what the second line and the buttons ask about.
            // A virtual meeting is a conversation the user chose to have now: the next meeting's time does not ask about it.
            if !recording.isVirtual, let next = nextPlanned(meetings: meetings, excluding: handoverDeclined, now: now) {
                return DockChoice(meeting: recording, kind: .handover(next: next))
            }
            return DockChoice(meeting: recording, kind: .meeting)
        }
        // A meeting that starts soon is what the user is about to need; it comes before notes or progress of earlier ones.
        if let upcoming = nextUpcoming(meetings: meetings, dismissed: upcomingDismissed, lead: upcomingLead, now: now) {
            return DockChoice(meeting: upcoming, kind: .upcoming)
        }
        let processing = meetings
            .filter { [.transcribing, .waitingApp, .summarizing].contains($0.status) && ($0.hasNotes != true || continuedConversations.contains($0.id)) }
            .max { $0.updatedAt < $1.updatedAt }
        if let processing { return DockChoice(meeting: processing, kind: .meeting) }
        // A failure asks for a retry, so it comes before notes that are only waiting to be read.
        let failed = meetings
            .filter { $0.status == .failed && observed.contains($0.id) && !openedFailures.contains($0.id) }
            .max { $0.updatedAt < $1.updatedAt }
        if let failed { return DockChoice(meeting: failed, kind: .meeting) }
        let ready = meetings
            .filter { meeting in
                meeting.status == .ready && observed.contains(meeting.id)
                    && (meeting.hasUnreadNotes || meeting.id == openCardMeetingID || continuedConversations.contains(meeting.id))
            }
            .max { $0.updatedAt < $1.updatedAt }
        return ready.map { DockChoice(meeting: $0, kind: .meeting) }
    }

    /// The planned meeting that starts within `lead` (or started less than ten minutes ago), soonest first. A meeting that is
    /// recording, or was closed, is not planned any more or is in `dismissed`.
    static func nextUpcoming(meetings: [PickyMeetingSummary], dismissed: Set<String>, lead: TimeInterval, now: Date) -> PickyMeetingSummary? {
        meetings
            .filter { meeting in
                guard meeting.status == .planned, !dismissed.contains(meeting.id), let start = meeting.event?.start else { return false }
                return start.timeIntervalSince(now) <= lead && now.timeIntervalSince(start) <= upcomingGrace
            }
            .min { ($0.event?.start ?? .distantFuture) < ($1.event?.start ?? .distantFuture) }
    }

    /// The dock's one meeting row: a meeting (see `dockChoice`) or a call the app noticed. A call is asked about only when no
    /// meeting is recording and no planned one is about to start, and it comes before notes and progress of finished meetings.
    enum DockRow: Equatable {
        case meeting(DockChoice)
        case detectedCall(PickyDetectedCall)
    }

    static func dockRow(
        meetings: [PickyMeetingSummary],
        observed: Set<String>,
        openedFailures: Set<String>,
        handoverDeclined: Set<String>,
        upcomingDismissed: Set<String> = [],
        upcomingLead: TimeInterval = TimeInterval(PickyMeetingSettings.defaultBriefingLeadMinutes * 60),
        openCardMeetingID: String? = nil,
        continuedConversations: Set<String> = [],
        detectedCall: PickyDetectedCall?,
        dismissedCalls: Set<String>,
        now: Date
    ) -> DockRow? {
        let choice = dockChoice(
            meetings: meetings, observed: observed, openedFailures: openedFailures, handoverDeclined: handoverDeclined,
            upcomingDismissed: upcomingDismissed, upcomingLead: upcomingLead, openCardMeetingID: openCardMeetingID,
            continuedConversations: continuedConversations, now: now
        )
        if let choice, isLiveOrUpcoming(choice) { return .meeting(choice) }
        if let detectedCall, !dismissedCalls.contains(detectedCall.id) { return .detectedCall(detectedCall) }
        return choice.map(DockRow.meeting)
    }

    private static func isLiveOrUpcoming(_ choice: DockChoice) -> Bool {
        switch choice.kind {
        case .handover, .upcoming: true
        case .meeting: choice.meeting.status == .recording || choice.meeting.status == .paused
        }
    }

    /// The planned meeting whose time came while one records: the one the dock and the card ask about switching to.
    static func handoverCandidate(meetings: [PickyMeetingSummary], excluding declined: Set<String>, now: Date) -> PickyMeetingSummary? {
        nextPlanned(meetings: meetings, excluding: declined, now: now)
    }

    private static func nextPlanned(meetings: [PickyMeetingSummary], excluding declined: Set<String>, now: Date) -> PickyMeetingSummary? {
        meetings
            .filter { meeting in
                guard meeting.status == .planned, !declined.contains(meeting.id), let start = meeting.event?.start else { return false }
                return start.timeIntervalSince(now) <= handoverLead && now.timeIntervalSince(start) <= handoverGrace
            }
            .min { ($0.event?.start ?? .distantFuture) < ($1.event?.start ?? .distantFuture) }
    }

    // MARK: - Dock row

    static func dockPhase(
        for choice: DockChoice, live: PickyMeetingLiveSnapshot?, conversation: PickyMeetingConversationSnapshot? = nil,
        settings: PickyMeetingSettings? = nil, now: Date
    ) -> PickyHUDDockMeetingPhase? {
        let meeting = choice.meeting
        if meeting.isVirtual, let phase = virtualDockPhase(meeting, conversation: conversation, now: now) { return phase }
        if case .handover(let next) = choice.kind {
            return .handover(elapsed: elapsed(of: meeting, live: live, now: now), nextTitle: next.title)
        }
        if case .upcoming = choice.kind {
            guard let start = meeting.event?.start else { return nil }
            // Whole minutes, rounded up: "10분 뒤" until the clock reaches the start, then "곧 시작해요".
            let minutes = max(0, Int((start.timeIntervalSince(now) / 60).rounded(.up)))
            return .upcoming(
                minutes: minutes, startsAt: start, briefing: PickyMeetingBriefingStatus.of(meeting, settings: settings),
                canRecordNow: PickyMeetingRecordWindow.contains(meeting, now: now))
        }
        switch meeting.status {
        case .recording:
            let elapsed = elapsed(of: meeting, live: live, now: now)
            switch live?.health {
            case .stalled?: return .stalled(elapsed: elapsed)
            case .silent?: return .silent(elapsed: elapsed)
            default: return .recording(elapsed: elapsed, lastWords: live?.lines.last?.text)
            }
        case .paused:
            return .paused(elapsed: elapsed(of: meeting, live: live, now: now))
        case .transcribing, .waitingApp, .summarizing:
            if let wait = meeting.wait, wait.reason == .groqBudget, let resumeAt = wait.resumeAt { return .groqWait(resumeAt: resumeAt) }
            return meeting.status == .waitingApp ? .waitingApp : .summarizing
        case .ready:
            return .ready(actionCount: meeting.actionCounts.total)
        case .failed:
            return .failed
        case .planned:
            return nil
        }
    }

    static func dockPhase(for call: PickyDetectedCall) -> PickyHUDDockMeetingPhase {
        .detectedCall(appName: call.appName)
    }

    /// Where in the recording a memo typed now belongs, in milliseconds: the live clock when this app records the meeting, else the
    /// time since it started. Nil when the meeting is not being recorded.
    static func memoPosition(of meeting: PickyMeetingSummary, live: PickyMeetingLiveSnapshot?, now: Date) -> Int? {
        guard meeting.status == .recording || meeting.status == .paused else { return nil }
        return Int((elapsed(of: meeting, live: live, now: now) * 1_000).rounded())
    }

    /// The live clock when this app records the meeting; otherwise the time since it started (another run is recording it).
    private static func elapsed(of meeting: PickyMeetingSummary, live: PickyMeetingLiveSnapshot?, now: Date) -> TimeInterval {
        if let live { return live.elapsed }
        return meeting.startedAt.map { max(0, now.timeIntervalSince($0)) } ?? 0
    }

    // MARK: - Virtual meetings

    /// A virtual meeting's dock phase while it talks or is paused, and "정리하는 중" from the end of the talk until the notes are written:
    /// the Host keeps it `transcribing` for a moment while it waits for the recording's files, but nothing is transcribed. A failed one
    /// says the conversation could not be finished. Nil for ready, which every meeting shares.
    static func virtualDockPhase(_ meeting: PickyMeetingSummary, conversation: PickyMeetingConversationSnapshot?, now: Date) -> PickyHUDDockMeetingPhase? {
        switch meeting.status {
        case .recording, .paused:
            let floor = virtualFloor(meeting, conversation: conversation)
            let spoken = floor == .speaking ? conversation?.lines.last(where: { $0.speaker == .persona })?.text : nil
            return .conversation(
                elapsed: virtualElapsed(meeting, conversation: conversation, now: now), mode: virtualMode(meeting), floor: floor, spokenWords: spoken)
        case .transcribing, .waitingApp, .summarizing:
            return .summarizing
        case .failed:
            // The conversation's own words: a recorded meeting's "정리하지 못했어요" does not fit a talk that could not be finished.
            return .conversationFailed
        case .planned, .ready:
            return nil
        }
    }

    static func virtualMode(_ meeting: PickyMeetingSummary) -> PickyVirtualMeetingMode {
        meeting.virtual?.mode == .handsFree ? .handsFree : .pushToTalk
    }

    /// Whose turn it is. The Host's pause wins (the engine follows it a moment later); while this app's engine is still getting ready
    /// the row says so (`isPreparing`); without the engine's state (another app runs the conversation, or it has not started yet) the
    /// row waits for the user.
    static func virtualFloor(_ meeting: PickyMeetingSummary, conversation: PickyMeetingConversationSnapshot?) -> PickyVirtualMeetingFloor {
        if meeting.status == .paused { return .paused(bySilence: meeting.virtual?.isPausedBySilence == true) }
        if isPreparing(meeting, conversation: conversation) { return .preparing }
        let waiting: PickyVirtualMeetingFloor = virtualMode(meeting) == .pushToTalk ? .waitingForKey : .listening
        switch conversation?.floor {
        case .listening?: return .listening
        case .waitingForKey?: return .waitingForKey
        case .thinking?: return .thinking
        case .speaking?: return .speaking
        case .paused?, .off?, nil: return waiting
        }
    }

    /// The one place that decides "준비하는 중이에요": the Host records the conversation and this app's engine took it but has not
    /// started talking yet (it waits for speech recognition, which downloads its model the first time hands-free is used). The engine
    /// says so itself (`isPreparing`); its floor staying `.off` while the Host records covers the moment before it does.
    static func isPreparing(_ meeting: PickyMeetingSummary, conversation: PickyMeetingConversationSnapshot?) -> Bool {
        guard meeting.status == .recording, let conversation else { return false }
        return conversation.isPreparing || conversation.floor == .off
    }

    /// The conversation's clock in whole seconds, so the dock and the card change once a second rather than on each engine tick.
    private static func virtualElapsed(_ meeting: PickyMeetingSummary, conversation: PickyMeetingConversationSnapshot?, now: Date) -> TimeInterval {
        if let conversation { return conversation.elapsed.rounded(.down) }
        return elapsed(of: meeting, live: nil, now: now).rounded(.down)
    }

    /// The card of a virtual meeting that talks or is paused.
    static func conversationCard(
        _ meeting: PickyMeetingSummary, detail: PickyMeetingDetail?, conversation: PickyMeetingConversationSnapshot?
    ) -> PickyMeetingCardConversation {
        // A getting-ready engine has not cleared what it showed for the last conversation (its lines and failure).
        let preparing = isPreparing(meeting, conversation: conversation)
        let liveLines = preparing ? [] : conversation?.lines ?? []
        let current = liveLines.map { line in
            PickyMeetingCardLine(id: "live-\(line.id)", speaker: line.speaker == .me ? .me : .them, text: line.text, isFinal: line.isFinal)
        }
        // The user did not hear an answer either way; the status line says which and asks to say it again until the next turn clears it.
        let failure: PickyMeetingCardConversationFailure? = switch preparing ? nil : conversation?.failure {
        case .replyFailed?: .reply
        case .voiceFailed?: .voice
        default: nil
        }
        return PickyMeetingCardConversation(
            personaName: meeting.virtualPersonaName ?? PickyMeetingPersonaLimits.noPersonaName,
            mode: virtualMode(meeting),
            floor: virtualFloor(meeting, conversation: conversation),
            lines: (conversation?.earlierLines ?? []) + current,
            materialsReading: detail?.materials.filter { $0.state == .reading }.count ?? 0,
            failure: failure
        )
    }

    /// The transcript's lines as the conversation card shows them: the user's words are `.me`, the persona's voice the other side.
    static func conversationLines(_ segments: [PickyMeetingSegment]) -> [PickyMeetingCardLine] {
        segments.enumerated().map { index, segment in
            PickyMeetingCardLine(
                id: "earlier-\(index)-\(segment.startMs)", speaker: segment.speaker == .me ? .me : .them, text: segment.text, isFinal: true)
        }
    }

    /// Minutes of talk without the pauses, for the done card's header: the recording's length, rounded, at least one once it has any.
    static func virtualMinutes(_ meeting: PickyMeetingSummary) -> Int {
        let milliseconds = meeting.durationMs ?? 0
        guard milliseconds > 0 else { return 0 }
        return max(1, Int((Double(milliseconds) / 60_000).rounded()))
    }

    // MARK: - Card

    static func card(
        for meeting: PickyMeetingSummary,
        detail: PickyMeetingDetail?,
        live: PickyMeetingLiveSnapshot?,
        groqFinishedMilliseconds: Int?,
        pickleTitle: (String) -> String?,
        handoverNext: PickyMeetingSummary? = nil,
        briefingBody: String? = nil,
        settings: PickyMeetingSettings? = nil,
        conversation: PickyMeetingConversationSnapshot? = nil,
        isContinuing: Bool = false,
        now: Date
    ) -> PickyMeetingCardPresentation? {
        let attendees = (detail?.summary.event ?? meeting.event)?.attendees.map { $0.name.isEmpty ? ($0.email ?? "") : $0.name }.filter { !$0.isEmpty } ?? []
        let elapsed = elapsed(of: meeting, live: live, now: now)
        func make(_ phase: PickyMeetingCardPhase, handover: PickyMeetingCardHandover? = nil) -> PickyMeetingCardPresentation {
            PickyMeetingCardPresentation(
                meetingID: meeting.id, title: meeting.title, startedAt: meeting.startedAt, endedAt: meeting.endedAt,
                attendees: attendees, elapsed: elapsed, phase: phase, handover: handover
            )
        }
        let handover = handoverNext.map { PickyMeetingCardHandover(nextMeetingID: $0.id, nextTitle: $0.title) }
        if meeting.isVirtual {
            switch meeting.status {
            case .recording, .paused:
                return PickyMeetingCardPresentation(
                    meetingID: meeting.id, title: meeting.title, startedAt: meeting.startedAt, endedAt: meeting.endedAt, attendees: [],
                    elapsed: virtualElapsed(meeting, conversation: conversation, now: now),
                    phase: .conversation(conversationCard(meeting, detail: detail, conversation: conversation)))
            case .transcribing, .waitingApp, .summarizing:
                // Nothing is transcribed: from the end of the talk until the notes are written, the card says it is summarizing.
                return make(.summarizing(PickyMeetingSummarizingProgress(
                    savedMinutes: (meeting.durationMs ?? 0) / 60_000, transcriber: .apple, stage: .summarizing, hasTranscriptAlready: true)))
            case .ready, .planned, .failed:
                break
            }
        }
        switch meeting.status {
        case .recording, .paused:
            let isPaused = meeting.status == .paused
            guard let live, !isUnavailable(live.health) else {
                return make(.liveUnavailable(isPaused: isPaused, health: cardHealth(live?.health)), handover: handover)
            }
            // The promises the Host found sit under their nearest line; those whose line scrolled off the card are listed apart.
            let placement = PickyMeetingCandidatePlacement.place(
                meeting.liveCandidates ?? [], lines: live.lines, visibleLineLimit: PickyMeetingCardPolicy.visibleLiveLineLimit
            )
            return make(.live(PickyMeetingCardLive(
                lines: live.lines.map { cardLine($0, candidates: placement.byLineID[$0.id] ?? []) },
                isPaused: isPaused, health: cardHealth(live.health),
                strayCandidates: placement.stray
            )), handover: handover)
        case .transcribing, .waitingApp, .summarizing:
            let minutes = (meeting.durationMs ?? 0) / 60_000
            if let wait = meeting.wait, wait.reason == .groqBudget, let resumeAt = wait.resumeAt,
               let finished = groqFinishedMilliseconds.map({ $0 / 60_000 }), finished > 0, finished < minutes {
                return make(.groqBudgetWait(PickyMeetingGroqWaitProgress(
                    savedMinutes: minutes, doneMinutes: finished, remainingMinutes: minutes - finished, resumeAt: resumeAt
                )))
            }
            return make(.summarizing(PickyMeetingSummarizingProgress(
                savedMinutes: minutes,
                transcriber: PickyMeetingTranscriber.isGroq(meeting.transcriber ?? "") ? .groq : .apple,
                stage: meeting.status == .summarizing ? .summarizing : .transcribing,
                groqStartedAt: activeGroqRunStart(in: detail)
            )))
        case .ready:
            guard let detail else { return nil }
            let virtual = meeting.isVirtual ? PickyMeetingCardVirtualDone(
                personaName: meeting.virtualPersonaName ?? PickyMeetingPersonaLimits.noPersonaName,
                minutes: virtualMinutes(meeting),
                feedbackMarkdown: detail.notes?.shownFeedback,
                hasNotes: detail.notes != nil,
                isContinuing: isContinuing
            ) : nil
            return make(.done(PickyMeetingCardDone(
                summaryMarkdown: summaryMarkdown(detail.notes),
                actions: detail.actions.map { actionRow($0, pickleTitle: pickleTitle) },
                virtual: virtual
            )))
        case .planned:
            guard let start = (detail?.summary.event ?? meeting.event)?.start else { return nil }
            return make(.upcoming(PickyMeetingCardUpcoming(
                startsAt: start,
                // Whole minutes, rounded up, as the dock's row counts: "10분 뒤" until the clock reaches the start.
                minutes: max(0, Int((start.timeIntervalSince(now) / 60).rounded(.up))),
                briefing: PickyMeetingBriefingStatus.of(meeting, settings: settings),
                briefingPreview: briefingBody.flatMap { PickyMeetingCardPolicy.briefingPreview(of: $0) },
                canRecordNow: PickyMeetingRecordWindow.contains(meeting, now: now),
                autoRecord: meeting.recordsAutomatically
            )))
        case .failed:
            return nil
        }
    }

    /// The card for a call Picky noticed. There is no meeting yet, so it is keyed by `callCardID`.
    static func callCard(for call: PickyDetectedCall) -> PickyMeetingCardPresentation {
        PickyMeetingCardPresentation(
            meetingID: callCardID(call), title: PickyMeetingCopy("meeting.dock.detected.title", .string(call.appName)).text,
            startedAt: nil, endedAt: nil, attendees: [], elapsed: 0, phase: .detectedCall
        )
    }

    /// The id the card panel keeps for a call's card; a meeting's id never starts with it.
    static let callCardPrefix = "call:"
    static func callCardID(_ call: PickyDetectedCall) -> String { callCardPrefix + call.id }
    static func callID(ofCardID id: String) -> String? {
        id.hasPrefix(callCardPrefix) ? String(id.dropFirst(callCardPrefix.count)) : nil
    }

    /// When the Groq transcription that is running was handed to the transcriber: the `createdAt` of the newest queued or running Groq
    /// run (the Host's "active run" is the newest of those). The app starts a run as soon as the Host creates it, so this is the
    /// closest start time the Host keeps; nil while the meeting's detail, which carries the runs, has not arrived.
    static func activeGroqRunStart(in detail: PickyMeetingDetail?) -> Date? {
        detail?.runs
            .filter { ($0.state == .queued || $0.state == .running) && PickyMeetingTranscriber.isGroq($0.transcriber) }
            .map(\.createdAt)
            .max()
    }

    private static func isUnavailable(_ health: PickyMeetingLiveHealth) -> Bool {
        if case .unavailable = health { true } else { false }
    }

    private static func cardHealth(_ health: PickyMeetingLiveHealth?) -> PickyMeetingCardHealth {
        switch health {
        case .stalled?: .stalled
        case .silent?: .silent
        default: .listening
        }
    }

    private static func cardLine(_ line: PickyMeetingLiveLine, candidates: [String]) -> PickyMeetingCardLine {
        PickyMeetingCardLine(
            id: String(line.id),
            speaker: line.speaker.map { $0 == .me ? PickyMeetingCardSpeaker.me : .them },
            text: line.text, isFinal: line.isFinal, actionCandidates: candidates
        )
    }

    /// The summary, then the decisions as a list. The card has no heading for them, so a bold word starts the list.
    private static func summaryMarkdown(_ notes: PickyMeetingNotes?) -> String {
        guard let notes else { return "" }
        guard !notes.decisions.isEmpty else { return notes.summary }
        let decisions = notes.decisions.map { "- \($0)" }.joined(separator: "\n")
        return notes.summary + "\n\n**" + L10n.t("hub.meetings.decisions") + "**\n" + decisions
    }

    // MARK: - Actions

    static func actionRow(_ action: PickyMeetingAction, pickleTitle: (String) -> String?) -> PickyMeetingActionRow {
        let title = action.pickleSessionId.flatMap(pickleTitle)
        let state: PickyMeetingActionState
        switch action.status {
        case .open:
            if let reason = action.reason, !reason.isEmpty {
                state = reason == PickyMeetingFailureCopy.pickleDeletedReason ? .pickleDeleted : .failed(reason: reason)
            } else {
                state = .open
            }
        case .handing: state = .handing
        case .running: state = .running(pickleTitle: title)
        case .done: state = action.pickleSessionId == nil ? .doneWithoutPickle : .done(pickleTitle: title)
        }
        let owner: PickyMeetingActionRowOwner = switch action.owner {
        case .me: .me
        case .other: .other(name: action.ownerName)
        case .unknown: .unknown
        }
        return PickyMeetingActionRow(number: action.number, title: action.title, owner: owner, state: state, evidenceMs: action.evidenceMs, quote: action.quote)
    }

    // MARK: - Hand-off

    /// The confirmation's content: every action that can be handed off (`PickyMeetingHandoffSelectionPolicy`), checked by default, or
    /// only `only` after "다시 맡기기". The folder starts as the first pinned or recent one that still exists, so a hand-off does not
    /// start by naming a folder that is gone; with none the Host picks its default.
    static func handoff(
        actions: [PickyMeetingAction],
        only number: Int? = nil,
        pinnedFolders: [String],
        recentFolders: [String],
        folderExists: (String) -> Bool = { path in
            var isDirectory: ObjCBool = false
            return FileManager.default.fileExists(atPath: path, isDirectory: &isDirectory) && isDirectory.boolValue
        }
    ) -> PickyMeetingHandoffPresentation {
        let rows = actions.map { actionRow($0, pickleTitle: { _ in nil }) }
        let items = rows.filter { PickyMeetingHandoffSelectionPolicy.isHandable($0) }
            .map { PickyMeetingHandoffItem(number: $0.number, title: $0.title, owner: $0.owner) }
        return PickyMeetingHandoffPresentation(
            items: items,
            initiallyChecked: number.map { PickyMeetingHandoffSelectionPolicy.checked(only: $0, in: rows) } ?? PickyMeetingHandoffSelectionPolicy.defaultChecked(rows),
            initialFolder: (pinnedFolders + recentFolders).first(where: folderExists)
        )
    }
}
