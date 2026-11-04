import AppKit
import SwiftUI
import Testing
@testable import Picky

/// The meeting card, its action list, the handoff sheet, and the dock's New menu entry: which copy, steps, chips, and
/// buttons each state produces, and that the views honor the widths the panel placement relies on.
@MainActor
@Suite(.serialized)
struct PickyMeetingHUDCardTests {
    private func action(
        _ number: Int, kind: PickyMeetingActionRowKind = .pickle, state: PickyMeetingActionState = .open, evidenceMs: Int? = nil
    ) -> PickyMeetingActionRow {
        PickyMeetingActionRow(number: number, title: "할 일 \(number)", kind: kind, state: state, evidenceMs: evidenceMs, quote: nil)
    }

    // MARK: Action selection

    @Test func openActionsStartSelectedExceptTheOnesTheUserDoesThemselves() {
        let rows = [action(1, kind: .draft), action(2), action(3, kind: .mine)]
        #expect(PickyMeetingActionSelectionPolicy.selectedNumbers(rows, overrides: [:]) == [1, 2])
    }

    @Test func theUsersCheckboxChoicesWinOverTheDefaults() {
        let rows = [action(1), action(2), action(3, kind: .mine)]
        let overrides = [1: false, 3: true]
        #expect(PickyMeetingActionSelectionPolicy.selectedNumbers(rows, overrides: overrides) == [2, 3])
    }

    @Test func anActionAlreadyHandedOffIsNeverSelectedEvenIfTheUserHadChecked() {
        let rows = [
            action(1, state: .handing), action(2, state: .running(pickleTitle: "환불")), action(3, state: .done(pickleTitle: nil)),
            action(4, state: .failed(reason: "폴더가 없어요")), action(5, state: .pickleDeleted), action(6),
        ]
        let overrides = Dictionary(uniqueKeysWithValues: (1...6).map { ($0, true) })
        #expect(PickyMeetingActionSelectionPolicy.selectedNumbers(rows, overrides: overrides) == [6])
    }

    // MARK: Action rows

    @Test func aFailedHandoffShowsTheHostsReasonAndOffersToHandOffAgain() {
        let row = action(2, state: .failed(reason: "폴더가 없어요"))
        #expect(PickyMeetingActionRowPolicy.reason(row)?.text == "폴더가 없어요")
        #expect(PickyMeetingActionRowPolicy.chip(row, isSelected: false).command == .retry)
        #expect(PickyMeetingActionRowPolicy.leading(row) == .attention)
    }

    @Test func aDeletedPickleBringsTheActionBackWithAnExplanationAndARetry() {
        let row = action(3, state: .pickleDeleted)
        #expect(PickyMeetingActionRowPolicy.reason(row) != nil)
        #expect(PickyMeetingActionRowPolicy.chip(row, isSelected: false).command == .retry)
    }

    @Test func aRunningOrFinishedPickleOpensItselfAndAHandingActionCannotBeClicked() {
        #expect(PickyMeetingActionRowPolicy.chip(action(1, state: .running(pickleTitle: "환불 건")), isSelected: false).command == .openPickle)
        #expect(PickyMeetingActionRowPolicy.chip(action(1, state: .done(pickleTitle: "환불 건")), isSelected: false).command == .openPickle)
        #expect(PickyMeetingActionRowPolicy.chip(action(1, state: .handing), isSelected: false).command == nil)
        // A finished action with no Pickle (the user did it) has nowhere to go.
        #expect(PickyMeetingActionRowPolicy.chip(action(1, kind: .mine, state: .done(pickleTitle: nil)), isSelected: false).command == nil)
    }

    @Test func evidenceTimeReadsAsAMeetingClock() {
        #expect(PickyMeetingActionRowPolicy.timeLabel(action(1, evidenceMs: 4 * 60_000 + 12_000)) == "04:12")
        #expect(PickyMeetingActionRowPolicy.timeLabel(action(1, evidenceMs: nil)) == nil)
    }

    // MARK: Card copy

    private func card(_ phase: PickyMeetingCardPhase, attendees: [String] = ["마야", "하르샤"]) -> PickyMeetingCardPresentation {
        PickyMeetingCardPresentation(
            meetingID: "m1", title: "11월 가격 정책 회의",
            startedAt: Date(timeIntervalSince1970: 1_777_777_000), endedAt: Date(timeIntervalSince1970: 1_777_779_520),
            attendees: attendees, elapsed: 1421, phase: phase)
    }

    private func line(_ id: Int, candidate: String? = nil) -> PickyMeetingCardLine {
        PickyMeetingCardLine(id: "l\(id)", speaker: id.isMultiple(of: 2) ? .me : .them, text: "발언 \(id)", isFinal: true, actionCandidate: candidate)
    }

    @Test func theLiveCardShowsOnlyTheNewestLinesButCountsCandidatesAcrossAll() {
        let lines = (1...8).map { line($0, candidate: $0 == 1 || $0 == 7 ? "메일 보내기" : nil) }
        #expect(PickyMeetingCardPolicy.visibleLines(lines).map(\.id) == ["l4", "l5", "l6", "l7", "l8"])
        #expect(PickyMeetingCardPolicy.candidateCount(PickyMeetingCardLive(lines: lines, isPaused: false, health: .listening, showsConsentNotice: false)) == 2)
        #expect(PickyMeetingCardPolicy.visibleLines(Array(lines.prefix(2))).count == 2)
    }

    @Test func healthWarningsAppearOnlyWhenSomethingIsWrong() {
        #expect(PickyMeetingCardPolicy.healthNotice(.listening) == nil)
        #expect(PickyMeetingCardPolicy.healthNotice(.stalled) != nil)
        #expect(PickyMeetingCardPolicy.healthNotice(.silent) != nil)
        #expect(PickyMeetingCardPolicy.healthNotice(.stalled) != PickyMeetingCardPolicy.healthNotice(.silent))
    }

    @Test func theMetaLineTellsWhatMattersAtEachPhase() {
        let live = card(.live(PickyMeetingCardLive(lines: [], isPaused: false, health: .listening, showsConsentNotice: false)))
        let liveParts = PickyMeetingCardPolicy.metaParts(live)
        #expect(liveParts.first == .copy(PickyMeetingCopy("meeting.card.meta.started", .string(PickyMeetingTimeFormat.clock(live.startedAt!)))))
        #expect(liveParts.contains(.verbatim("마야, 하르샤")))
        #expect(liveParts.last == .copy(PickyMeetingCopy("meeting.card.meta.sources")))

        let noAttendees = PickyMeetingCardPolicy.metaParts(card(.liveUnavailable(isPaused: false, health: .listening), attendees: []))
        #expect(!noAttendees.contains(.verbatim("")))

        let posted = PickyMeetingCardPolicy.metaParts(card(.done(PickyMeetingCardDone(summaryMarkdown: "요약", actions: [], postedToInbox: true))))
        let notPosted = PickyMeetingCardPolicy.metaParts(card(.done(PickyMeetingCardDone(summaryMarkdown: "요약", actions: [], postedToInbox: false))))
        #expect(posted.contains(.copy(PickyMeetingCopy("meeting.card.meta.inbox"))))
        #expect(!notPosted.contains(.copy(PickyMeetingCopy("meeting.card.meta.inbox"))))
    }

    @Test func pauseAndResumeAreTheSameButtonInTwoStates() {
        #expect(PickyMeetingCardPolicy.pauseButtonTitle(isPaused: false) != PickyMeetingCardPolicy.pauseButtonTitle(isPaused: true))
    }

    // MARK: Steps

    @Test func groqTranscriptionShowsWhereTheWorkIsAndOffersAppleOnlyWhileItRuns() {
        var progress = PickyMeetingSummarizingProgress(savedMinutes: 42, savedBytes: 33_000_000, transcriber: .groq, stage: .transcribing)
        var steps = PickyMeetingCardPolicy.steps(for: progress)
        #expect(steps.map(\.state) == [.done, .running, .waiting])
        #expect(PickyMeetingCardPolicy.offersAppleShortcut(progress))

        progress.stage = .summarizing
        steps = PickyMeetingCardPolicy.steps(for: progress)
        #expect(steps.map(\.state) == [.done, .done, .running])
        #expect(!PickyMeetingCardPolicy.offersAppleShortcut(progress))
    }

    @Test func aRecordingTranscribedByAppleHasNoGroqShortcut() {
        let progress = PickyMeetingSummarizingProgress(savedMinutes: 10, savedBytes: 1_000_000, transcriber: .apple, stage: .transcribing)
        #expect(!PickyMeetingCardPolicy.offersAppleShortcut(progress))
        // The step names Apple, not Groq.
        #expect(PickyMeetingCardPolicy.steps(for: progress)[1].title.key.contains("apple"))
    }

    @Test func whenGroqsShareRunsOutTheCardSaysWhatIsDoneWhatWaitsAndUntilWhen() {
        let resume = Date(timeIntervalSince1970: 1_777_777_777)
        let steps = PickyMeetingCardPolicy.steps(for: PickyMeetingGroqWaitProgress(
            savedMinutes: 88, savedBytes: 70_000_000, doneMinutes: 80, remainingMinutes: 8, resumeAt: resume))
        #expect(steps.map(\.state) == [.done, .done, .paused, .waiting])
        #expect(steps[1].title.arguments == [.count(80)])
        #expect(steps[2].title.arguments == [.count(8), .string(PickyMeetingTimeFormat.clock(resume))])
    }

    // MARK: Composer and button

    @Test func theCardAsksForMemosWhileRecordingAndQuestionsAfterwardsButNotInBetween() {
        let live = PickyMeetingCardPhase.live(PickyMeetingCardLive(lines: [], isPaused: false, health: .listening, showsConsentNotice: false))
        let done = PickyMeetingCardPhase.done(PickyMeetingCardDone(summaryMarkdown: "", actions: [], postedToInbox: false))
        #expect(PickyMeetingCardPolicy.composerPlaceholder(for: live)?.key == "meeting.card.composer.memo")
        #expect(PickyMeetingCardPolicy.composerPlaceholder(for: .liveUnavailable(isPaused: false, health: .listening))?.key == "meeting.card.composer.memo")
        #expect(PickyMeetingCardPolicy.composerPlaceholder(for: done)?.key == "meeting.card.composer.ask")
        #expect(PickyMeetingCardPolicy.composerPlaceholder(for: .summarizing(
            PickyMeetingSummarizingProgress(savedMinutes: 1, savedBytes: 1, transcriber: .apple, stage: .summarizing))) == nil)
    }

    @Test func theComposerConfirmsAMemoOrAQuestionButNotWhileNothingCanBeSent() {
        let live = PickyMeetingCardPhase.live(PickyMeetingCardLive(lines: [], isPaused: false, health: .listening, showsConsentNotice: false))
        let done = PickyMeetingCardPhase.done(PickyMeetingCardDone(summaryMarkdown: "", actions: [], postedToInbox: false))
        #expect(PickyMeetingCardPolicy.composerConfirmation(for: live)?.key == "meeting.card.composer.memo.done")
        #expect(PickyMeetingCardPolicy.composerConfirmation(for: done)?.key == "meeting.card.composer.ask.done")
        let waiting = PickyMeetingCardPhase.summarizing(PickyMeetingSummarizingProgress(savedMinutes: 1, savedBytes: 1, transcriber: .apple, stage: .summarizing))
        #expect(PickyMeetingCardPolicy.composerConfirmation(for: waiting) == nil)
        // Wherever the card has a field, it has something to say after a send.
        for phase in [live, done, .liveUnavailable(isPaused: true, health: .silent)] {
            #expect((PickyMeetingCardPolicy.composerPlaceholder(for: phase) == nil) == (PickyMeetingCardPolicy.composerConfirmation(for: phase) == nil))
        }
    }

    // MARK: Handoff

    private func handoff(drafts: Int, pickles: Int, suggested: PickyMeetingHandoffMode = .group) -> PickyMeetingHandoffPresentation {
        PickyMeetingHandoffPresentation(
            drafts: (0..<drafts).map { PickyMeetingHandoffItem(number: $0 + 1, title: "초안 \($0 + 1)") },
            pickles: (0..<pickles).map { PickyMeetingHandoffItem(number: $0 + 10, title: "피클 \($0 + 1)") },
            suggestedMode: suggested, pinnedFolders: [], recentFolders: [], initialFolder: nil)
    }

    @Test func theConfirmButtonCountsDraftsAndThePicklesTheChoiceStarts() {
        let both = handoff(drafts: 1, pickles: 2)
        #expect(PickyMeetingHandoffPolicy.confirmTitle(both, mode: .each) == PickyMeetingCopy("meeting.handoff.confirm.both", .count(1), .count(2)))
        // Grouping turns two Pickle items into one Pickle.
        #expect(PickyMeetingHandoffPolicy.confirmTitle(both, mode: .group) == PickyMeetingCopy("meeting.handoff.confirm.both", .count(1), .count(1)))
        #expect(PickyMeetingHandoffPolicy.confirmTitle(handoff(drafts: 2, pickles: 0), mode: .each) == PickyMeetingCopy("meeting.handoff.confirm.drafts", .count(2)))
        #expect(PickyMeetingHandoffPolicy.confirmTitle(handoff(drafts: 0, pickles: 3), mode: .each) == PickyMeetingCopy("meeting.handoff.confirm.pickles", .count(3)))
        #expect(PickyMeetingHandoffPolicy.confirmTitle(handoff(drafts: 0, pickles: 3), mode: .group) == PickyMeetingCopy("meeting.handoff.confirm.pickles", .count(1)))
    }

    @Test func withNothingToHandOffTheSheetCannotConfirm() {
        let empty = handoff(drafts: 0, pickles: 0)
        #expect(!PickyMeetingHandoffPolicy.canConfirm(empty))
        #expect(PickyMeetingHandoffPolicy.confirmTitle(empty, mode: .each) == PickyMeetingCopy("meeting.handoff.confirm.none"))
        #expect(PickyMeetingHandoffPolicy.canConfirm(handoff(drafts: 1, pickles: 0)))
    }

    @Test func theSplitIsAChoiceOnlyForTwoOrMorePickleItemsAndStartsFromTheSuggestion() {
        #expect(!PickyMeetingHandoffPolicy.offersSplitChoice(handoff(drafts: 2, pickles: 1)))
        #expect(PickyMeetingHandoffPolicy.initialMode(handoff(drafts: 0, pickles: 1, suggested: .group)) == .each)
        #expect(PickyMeetingHandoffPolicy.offersSplitChoice(handoff(drafts: 0, pickles: 2)))
        #expect(PickyMeetingHandoffPolicy.initialMode(handoff(drafts: 0, pickles: 2, suggested: .group)) == .group)
        #expect(PickyMeetingHandoffPolicy.initialMode(handoff(drafts: 0, pickles: 2, suggested: .each)) == .each)
    }

    @Test func folderChoicesListPinnedFirstAndNeverRepeatAFolder() {
        var presentation = handoff(drafts: 0, pickles: 2)
        presentation.pinnedFolders = ["/work/billing", "/work/picky"]
        presentation.recentFolders = ["/work/landing", "/work/billing"]
        #expect(PickyMeetingHandoffPolicy.folderChoices(presentation) == ["/work/billing", "/work/picky", "/work/landing"])
    }

    // MARK: New menu entry

    @Test func theNewMenuOffersAMeetingOnlyWhenGivenOneAndOnlyForNewPickles() {
        let entry = PickyNewMenuMeetingEntry(state: .idle)
        #expect(PickyNewMenuMeetingEntryPolicy.isOffered(entry, purpose: .newPickle))
        #expect(!PickyNewMenuMeetingEntryPolicy.isOffered(nil, purpose: .newPickle))
        #expect(!PickyNewMenuMeetingEntryPolicy.isOffered(entry, purpose: .continuePickle))
    }

    @Test func theNewMenuEntryStartsARecordingWhenIdleAndOpensTheRunningOneWithItsTimer() {
        let idle = PickyNewMenuMeetingEntryPolicy.row(for: .idle)
        #expect(!idle.isRecording)
        #expect(idle.elapsed == nil)
        let recording = PickyNewMenuMeetingEntryPolicy.row(for: .recording(elapsed: 23 * 60 + 41))
        #expect(recording.isRecording)
        #expect(recording.elapsed == "23:41")
        #expect(recording.title != idle.title)
    }

    // MARK: Layout

    @Test func theCardIsAsWideAsAConversationCardInEveryPhase() {
        let phases: [PickyMeetingCardPhase] = [
            .live(PickyMeetingCardLive(lines: (1...6).map { line($0, candidate: $0 == 2 ? "가격표 메일" : nil) }, isPaused: false, health: .stalled, showsConsentNotice: true)),
            .liveUnavailable(isPaused: true, health: .listening),
            .summarizing(PickyMeetingSummarizingProgress(savedMinutes: 42, savedBytes: 33_000_000, transcriber: .groq, stage: .transcribing)),
            .groqBudgetWait(PickyMeetingGroqWaitProgress(savedMinutes: 88, savedBytes: 70_000_000, doneMinutes: 80, remainingMinutes: 8, resumeAt: Date())),
            .done(PickyMeetingCardDone(
                summaryMarkdown: "연간 요금제 할인 폭을 정했어요.\n\n**정한 것**\n- 온보딩은 B안",
                actions: [action(1, kind: .draft), action(2, state: .failed(reason: "폴더가 없어요")), action(3, state: .pickleDeleted), action(4, kind: .mine)],
                postedToInbox: true)),
        ]
        for phase in phases {
            var callbacks = PickyMeetingCardCallbacks()
            callbacks.onSubmitMemo = { _ in }
            callbacks.onAsk = { _ in }
            let size = NSHostingView(rootView: PickyMeetingCardView(presentation: card(phase), callbacks: callbacks)
                .environment(\.pickyAppFontScale, 1)).fittingSize
            #expect(size.width == PickyHUDDockLayout.detailWidth, "\(phase)")
            #expect(size.height > 80, "\(phase)")
        }
    }

    @Test func theHandoffSheetKeepsItsWidthWithEveryKindOfItem() {
        var presentation = handoff(drafts: 1, pickles: 2)
        presentation.pinnedFolders = ["/work/billing"]
        presentation.initialFolder = "/work/billing"
        let size = NSHostingView(rootView: PickyMeetingHandoffSheet(presentation: presentation, onConfirm: { _ in }, onCancel: {})).fittingSize
        #expect(size.width == 360)
    }
}
