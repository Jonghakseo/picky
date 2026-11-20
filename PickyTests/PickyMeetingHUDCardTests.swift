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
        _ number: Int, owner: PickyMeetingActionRowOwner = .unknown, state: PickyMeetingActionState = .open, evidenceMs: Int? = nil
    ) -> PickyMeetingActionRow {
        PickyMeetingActionRow(number: number, title: "할 일 \(number)", owner: owner, state: state, evidenceMs: evidenceMs, quote: nil)
    }

    // MARK: Which actions can be handed off

    @Test func everyOpenActionCanBeHandedOffAndAllButSomeoneElsesStartChecked() {
        let rows = [action(1, owner: .me), action(2), action(3, owner: .other(name: "kuanyu.chen")), action(4, owner: .other(name: nil))]
        #expect(PickyMeetingHandoffSelectionPolicy.defaultChecked(rows) == [1, 2])
        #expect(rows.allSatisfy(PickyMeetingHandoffSelectionPolicy.isHandable))
        #expect(PickyMeetingHandoffSelectionPolicy.offersHandoff([action(3, owner: .other(name: "kuanyu.chen"))]))
    }

    @Test func aFailedHandoffAndADeletedPickleCanGoAgainAndStartChecked() {
        let rows = [action(1, state: .failed(reason: "폴더가 없어요")), action(2, state: .pickleDeleted)]
        #expect(PickyMeetingHandoffSelectionPolicy.defaultChecked(rows) == [1, 2])
    }

    @Test func anActionAPickleIsWorkingOnOrFinishedIsNeverOffered() {
        let rows = [
            action(1, owner: .me, state: .handing), action(2, state: .running(pickleTitle: "환불")), action(3, state: .done(pickleTitle: nil)),
            action(4, owner: .me, state: .doneWithoutPickle),
        ]
        #expect(PickyMeetingHandoffSelectionPolicy.defaultChecked(rows).isEmpty)
        // Nothing to hand off: no button, and so no counter either.
        #expect(!PickyMeetingHandoffSelectionPolicy.offersHandoff(rows))
        #expect(!PickyMeetingHandoffSelectionPolicy.offersHandoff([]))
    }

    @Test func retryingOneActionChecksOnlyThatOne() {
        let rows = [action(1), action(2, state: .failed(reason: "x")), action(3)]
        #expect(PickyMeetingHandoffSelectionPolicy.checked(only: 2, in: rows) == [2])
        // An action that cannot be handed off is not checked, whatever asked.
        #expect(PickyMeetingHandoffSelectionPolicy.checked(only: 9, in: rows).isEmpty)
        #expect(PickyMeetingHandoffSelectionPolicy.checked(only: 4, in: rows + [action(4, state: .running(pickleTitle: nil))]).isEmpty)
        // Asked for by name, someone else's action is checked like any other.
        #expect(PickyMeetingHandoffSelectionPolicy.checked(only: 5, in: rows + [action(5, owner: .other(name: "민지"))]) == [5])
    }

    // MARK: Action rows

    @Test func aFailedHandoffNamesTheFolderAndOffersToHandOffAgain() {
        let row = action(2, state: .failed(reason: "Working folder does not exist: \(NSHomeDirectory())/work/billing"))
        let reason = PickyMeetingActionRowPolicy.reason(row)
        #expect(reason?.copy == PickyMeetingCopy("meeting.action.reason.folderMissing", .string("~/work/billing")))
        #expect(reason?.tone == .warning)
        #expect(PickyMeetingActionRowPolicy.trailing(row) == .retry)
        #expect(PickyMeetingActionRowPolicy.leading(row) == .attention)
    }

    @Test func anActionCanBeDeletedUnlessAPickleHasItOrIsAboutTo() {
        let removable: [PickyMeetingActionState] = [.open, .failed(reason: "x"), .pickleDeleted, .doneWithoutPickle, .done(pickleTitle: "p")]
        for state in removable { #expect(PickyMeetingActionRowPolicy.canRemove(action(1, state: state))) }
        // The Host refuses these two, so the row does not offer it.
        #expect(!PickyMeetingActionRowPolicy.canRemove(action(1, state: .handing)))
        #expect(!PickyMeetingActionRowPolicy.canRemove(action(1, state: .running(pickleTitle: "p"))))
    }

    @Test func aRestartHasItsOwnSentenceAndAnUnknownFailureKeepsTheHostsTextOutOfTheLine() {
        let restarted = action(2, state: .failed(reason: "Picky restarted before the Pickle could be created."))
        #expect(PickyMeetingActionRowPolicy.reason(restarted)?.copy == PickyMeetingCopy("meeting.action.reason.restarted"))
        let unknown = action(2, state: .failed(reason: "The Pickle's daemon did not start."))
        let line = PickyMeetingActionRowPolicy.reason(unknown)
        #expect(line?.copy == PickyMeetingCopy("meeting.action.reason.failed"))
        // The raw sentence is for the help text only.
        #expect(line?.detail == "The Pickle's daemon did not start.")
        #expect(PickyMeetingFailureCopy.actionReason("Working folder does not exist: ").copy == PickyMeetingCopy("meeting.action.reason.failed"))
    }

    @Test func aDeletedPickleIsAPlainOpenRowWithAGrayNoteAndNoRetry() {
        let row = action(3, state: .pickleDeleted)
        let reason = PickyMeetingActionRowPolicy.reason(row)
        #expect(reason?.copy == PickyMeetingCopy("meeting.action.reason.pickleDeleted"))
        #expect(reason?.tone == .note)
        #expect(PickyMeetingActionRowPolicy.leading(row) == .toggle(isDone: false))
        #expect(PickyMeetingActionRowPolicy.trailing(row) == .none)
    }

    @Test func everyOpenActionHasADoneCircleAndATagThatSaysWhoDoesItWhenThatIsKnown() {
        #expect(PickyMeetingActionRowPolicy.leading(action(1, owner: .other(name: "민지"))) == .toggle(isDone: false))
        #expect(PickyMeetingActionRowPolicy.trailing(action(1, owner: .unknown)) == .none)
        #expect(PickyMeetingActionRowPolicy.trailing(action(1, owner: .me)) == .tag(title: PickyMeetingCopy("meeting.action.owner.me"), symbol: "person"))
        #expect(PickyMeetingActionRowPolicy.trailing(action(1, owner: .other(name: " kuanyu.chen ")))
            == .tag(title: PickyMeetingCopy("meeting.action.owner.named", .string("kuanyu.chen")), symbol: "person"))
        #expect(PickyMeetingActionRowPolicy.trailing(action(1, owner: .other(name: nil))) == .tag(title: PickyMeetingCopy("meeting.action.owner.someone"), symbol: "person"))
        // A long name is cut so the tag cannot push the title aside.
        let long = String(repeating: "가", count: 40)
        #expect(PickyMeetingActionRowPolicy.ownerTag(.other(name: long)) == PickyMeetingCopy("meeting.action.owner.named", .string(String(repeating: "가", count: 19) + "…")))
        #expect(PickyMeetingActionRowPolicy.reason(action(1)) == nil)
    }

    @Test func aWorkingPickleShowsARingAndAFinishedOneALinkThatReopensTheAction() {
        let handing = action(1, state: .handing)
        #expect(PickyMeetingActionRowPolicy.leading(handing) == .progress(isFaint: true))
        #expect(PickyMeetingActionRowPolicy.trailing(handing) == .tag(title: PickyMeetingCopy("meeting.action.chip.handing"), symbol: nil))
        let running = action(2, state: .running(pickleTitle: "환불 건"))
        #expect(PickyMeetingActionRowPolicy.leading(running) == .progress(isFaint: false))
        #expect(PickyMeetingActionRowPolicy.trailing(running) == .pickleLink(title: PickyMeetingCopy("meeting.action.chip.running"), pickleTitle: "환불 건", isFinished: false))
        let done = action(3, state: .done(pickleTitle: "환불 건"))
        #expect(PickyMeetingActionRowPolicy.leading(done) == .toggle(isDone: true))
        #expect(PickyMeetingActionRowPolicy.trailing(done) == .pickleLink(title: PickyMeetingCopy("meeting.action.chip.done"), pickleTitle: "환불 건", isFinished: true))
        // The link has somewhere to go while the dock knows the Pickle.
        #expect(PickyMeetingActionRowPolicy.dockKnowsPickle(running))
        #expect(PickyMeetingActionRowPolicy.dockKnowsPickle(done))
        #expect(!PickyMeetingActionRowPolicy.dockKnowsPickle(action(4, state: .done(pickleTitle: nil))))
        // A Pickle item the user checked off without handing it says just "끝남" and has nowhere to go.
        let checkedOff = action(5, owner: .me, state: .doneWithoutPickle)
        #expect(PickyMeetingActionRowPolicy.trailing(checkedOff) == .tag(title: PickyMeetingCopy("meeting.action.chip.doneMine"), symbol: nil))
        #expect(PickyMeetingActionRowPolicy.leading(checkedOff) == .toggle(isDone: true))
        #expect(PickyMeetingActionRowPolicy.isFinished(checkedOff))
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

    @Test func theLiveCardShowsOnlyTheNewestLines() {
        let lines = (1...8).map { line($0) }
        #expect(PickyMeetingCardPolicy.visibleLines(lines).map(\.id) == ["l4", "l5", "l6", "l7", "l8"])
        #expect(PickyMeetingCardPolicy.visibleLines(Array(lines.prefix(2))).count == 2)
    }

    @Test func healthWarningsAppearOnlyWhenSomethingIsWrong() {
        #expect(PickyMeetingCardPolicy.healthNotice(.listening) == nil)
        #expect(PickyMeetingCardPolicy.healthNotice(.stalled) != nil)
        #expect(PickyMeetingCardPolicy.healthNotice(.silent) != nil)
        #expect(PickyMeetingCardPolicy.healthNotice(.stalled) != PickyMeetingCardPolicy.healthNotice(.silent))
    }

    /// 2026-11-07: an English card on a Mac set to Korean read "Started 오전 11:00"; the card's times follow the app's language.
    @Test func theCardsClockReadsInTheAppsLanguage() throws {
        let date = try #require(Calendar.current.date(bySettingHour: 11, minute: 0, second: 0, of: Date()))
        let english = LocaleManager.shared.withTemporaryChoiceForTesting(.english) { PickyMeetingTimeFormat.clock(date) }
        let korean = LocaleManager.shared.withTemporaryChoiceForTesting(.korean) { PickyMeetingTimeFormat.clock(date) }
        #expect(english.contains("AM") && !english.contains("오전"), "English clock: \(english)")
        #expect(korean.contains("오전"), "Korean clock: \(korean)")
    }

    @Test func theMetaLineTellsWhatMattersAtEachPhase() {
        let live = card(.live(PickyMeetingCardLive(lines: [], isPaused: false, health: .listening)))
        let liveParts = PickyMeetingCardPolicy.metaParts(live)
        // Start time and attendees only: which tracks are recorded is not something to read on every card.
        #expect(liveParts == [.copy(PickyMeetingCopy("meeting.card.meta.started", .string(PickyMeetingTimeFormat.clock(live.startedAt!)))), .verbatim("마야, 하르샤")])

        let noAttendees = PickyMeetingCardPolicy.metaParts(card(.liveUnavailable(isPaused: false, health: .listening), attendees: []))
        #expect(!noAttendees.contains(.verbatim("")))

    }

    @Test func pauseAndResumeAreTheSameButtonInTwoStates() {
        #expect(PickyMeetingCardPolicy.pauseButtonTitle(isPaused: false) != PickyMeetingCardPolicy.pauseButtonTitle(isPaused: true))
    }

    // MARK: Steps

    @Test func groqTranscriptionShowsWhereTheWorkIs() {
        var progress = PickyMeetingSummarizingProgress(savedMinutes: 42, transcriber: .groq, stage: .transcribing)
        var steps = PickyMeetingCardPolicy.steps(for: progress)
        #expect(steps.map(\.state) == [.done, .running, .waiting])
        // The header already says how long the recording is, so the saved step says nothing more.
        #expect(steps[0].detail == nil)

        progress.stage = .summarizing
        steps = PickyMeetingCardPolicy.steps(for: progress)
        #expect(steps.map(\.state) == [.done, .done, .running])
    }

    @Test func theWayAroundGroqAppearsOnlyOnceItsTranscriptionRanForThirtySeconds() throws {
        let started = Date(timeIntervalSince1970: 50_000)
        var progress = PickyMeetingSummarizingProgress(savedMinutes: 42, transcriber: .groq, stage: .transcribing, groqStartedAt: started)
        let shortcut = try #require(PickyMeetingCardPolicy.shortcut(for: progress))
        #expect(shortcut.title.key == "meeting.card.shortcut.all" && shortcut.detail.key == "meeting.card.shortcut.all.detail")
        #expect(!shortcut.isVisible(at: started))
        #expect(!shortcut.isVisible(at: started.addingTimeInterval(29)))
        #expect(shortcut.isVisible(at: started.addingTimeInterval(30)))

        // Not while the start is unknown, once the run moved on to the summary, or when Apple does the work.
        progress.groqStartedAt = nil
        #expect(PickyMeetingCardPolicy.shortcut(for: progress) == nil)
        progress.groqStartedAt = started
        progress.stage = .summarizing
        #expect(PickyMeetingCardPolicy.shortcut(for: progress) == nil)
        #expect(PickyMeetingCardPolicy.shortcut(for: PickyMeetingSummarizingProgress(
            savedMinutes: 10, transcriber: .apple, stage: .transcribing, groqStartedAt: started)) == nil)
    }

    @Test func theTranscriptionRunTheShortcutWaitsForIsTheNewestActiveGroqOne() {
        func run(_ id: String, _ transcriber: String, _ state: PickyMeetingRunState, at seconds: TimeInterval) -> PickyMeetingTranscriptRun {
            PickyMeetingTranscriptRun(id: id, meetingId: "m", transcriber: transcriber, state: state, createdAt: Date(timeIntervalSince1970: seconds))
        }
        let summary = PickyMeetingSummary(id: "m", title: "m", source: .recorded, status: .transcribing, createdAt: Date(timeIntervalSince1970: 0))
        let detail = PickyMeetingDetail(summary: summary, runs: [
            run("old", PickyMeetingTranscriber.groqTurbo, .done, at: 100),
            run("apple", PickyMeetingTranscriber.apple, .running, at: 300),
            run("now", PickyMeetingTranscriber.groqTurbo, .running, at: 200),
        ])
        #expect(PickyMeetingPresentationBuilder.activeGroqRunStart(in: detail) == Date(timeIntervalSince1970: 200))
        #expect(PickyMeetingPresentationBuilder.activeGroqRunStart(in: PickyMeetingDetail(summary: summary)) == nil)
        #expect(PickyMeetingPresentationBuilder.activeGroqRunStart(in: nil) == nil)
    }

    @Test func aRecordingTranscribedByAppleHasNoGroqShortcut() {
        let progress = PickyMeetingSummarizingProgress(savedMinutes: 10, transcriber: .apple, stage: .transcribing)
        #expect(PickyMeetingCardPolicy.shortcut(for: progress) == nil)
        // The step names Apple, not Groq.
        #expect(PickyMeetingCardPolicy.steps(for: progress)[1].title.key.contains("apple"))
    }

    @Test func whenGroqsShareRunsOutTheCardSaysWhatIsDoneWhatWaitsAndUntilWhen() {
        let resume = Date(timeIntervalSince1970: 1_777_777_777)
        let wait = PickyMeetingGroqWaitProgress(savedMinutes: 88, doneMinutes: 80, remainingMinutes: 8, resumeAt: resume)
        let steps = PickyMeetingCardPolicy.steps(for: wait)
        #expect(steps.map(\.state) == [.done, .done, .paused, .waiting])
        #expect(steps[0].detail == nil)
        #expect(steps[1].title.arguments == [.count(80)])
        #expect(steps[2].title.arguments == [.count(8), .string(PickyMeetingTimeFormat.clock(resume))])
        #expect(steps[2].detail?.key == "meeting.card.step.groq.waiting.detail")
        // Nothing is running, so the way around the wait is there at once, and says how much this Mac would do.
        let shortcut = PickyMeetingCardPolicy.shortcut(for: wait)
        #expect(shortcut.isVisible(at: .distantPast))
        #expect(shortcut.detail.arguments == [.count(8)])
    }

    // MARK: Composer and button

    @Test func theCardAsksForMemosWhileRecordingAndQuestionsAfterwardsButNotInBetween() {
        let live = PickyMeetingCardPhase.live(PickyMeetingCardLive(lines: [], isPaused: false, health: .listening))
        let done = PickyMeetingCardPhase.done(PickyMeetingCardDone(summaryMarkdown: "", actions: []))
        #expect(PickyMeetingCardPolicy.composerPlaceholder(for: live)?.key == "meeting.card.composer.memo")
        #expect(PickyMeetingCardPolicy.composerPlaceholder(for: .liveUnavailable(isPaused: false, health: .listening))?.key == "meeting.card.composer.memo")
        #expect(PickyMeetingCardPolicy.composerPlaceholder(for: done)?.key == "meeting.card.composer.ask")
        #expect(PickyMeetingCardPolicy.composerPlaceholder(for: .summarizing(
            PickyMeetingSummarizingProgress(savedMinutes: 1, transcriber: .apple, stage: .summarizing))) == nil)
    }

    @Test func theComposerConfirmsAMemoOrAQuestionButNotWhileNothingCanBeSent() {
        let live = PickyMeetingCardPhase.live(PickyMeetingCardLive(lines: [], isPaused: false, health: .listening))
        let done = PickyMeetingCardPhase.done(PickyMeetingCardDone(summaryMarkdown: "", actions: []))
        #expect(PickyMeetingCardPolicy.composerConfirmation(for: live)?.key == "meeting.card.composer.memo.done")
        #expect(PickyMeetingCardPolicy.composerConfirmation(for: done)?.key == "meeting.card.composer.ask.done")
        let waiting = PickyMeetingCardPhase.summarizing(PickyMeetingSummarizingProgress(savedMinutes: 1, transcriber: .apple, stage: .summarizing))
        #expect(PickyMeetingCardPolicy.composerConfirmation(for: waiting) == nil)
        // Wherever the card has a field, it has something to say after a send.
        for phase in [live, done, .liveUnavailable(isPaused: true, health: .silent)] {
            #expect((PickyMeetingCardPolicy.composerPlaceholder(for: phase) == nil) == (PickyMeetingCardPolicy.composerConfirmation(for: phase) == nil))
        }
    }

    // MARK: Handoff

    private func handoff(drafts: Int, pickles: Int, checked: Set<Int>? = nil, folder: String? = nil) -> PickyMeetingHandoffPresentation {
        let items = (0..<drafts).map { PickyMeetingHandoffItem(number: $0 + 1, title: "초안 \($0 + 1)", owner: .other(name: "민지")) }
            + (0..<pickles).map { PickyMeetingHandoffItem(number: $0 + 10, title: "피클 \($0 + 1)", owner: .me) }
        return PickyMeetingHandoffPresentation(items: items, initiallyChecked: checked ?? Set(items.map(\.number)), initialFolder: folder)
    }

    @Test func theConfirmButtonCountsWhatIsCheckedAndStartsOnePickleForAll() {
        let all = handoff(drafts: 1, pickles: 2)
        let count = PickyMeetingHandoffPolicy.checkedNumbers(all, checked: all.initiallyChecked).count
        #expect(count == 3)
        #expect(PickyMeetingHandoffPolicy.confirmTitle(checkedCount: count) == PickyMeetingCopy("meeting.handoff.confirm.pickles", .count(3)))
        #expect(PickyMeetingHandoffPolicy.canConfirm(checkedCount: count))
        #expect(PickyMeetingHandoffPolicy.confirmTitle(checkedCount: 1) == PickyMeetingCopy("meeting.handoff.confirm.pickles", .count(1)))
    }

    @Test func withNothingCheckedTheConfirmButtonSaysSoAndIsOff() {
        let none = handoff(drafts: 1, pickles: 1, checked: [])
        #expect(PickyMeetingHandoffPolicy.checkedNumbers(none, checked: []).isEmpty)
        #expect(!PickyMeetingHandoffPolicy.canConfirm(checkedCount: 0))
        #expect(PickyMeetingHandoffPolicy.confirmTitle(checkedCount: 0) == PickyMeetingCopy("meeting.handoff.confirm.none"))
        #expect(PickyMeetingHandoffPolicy.choice(none, checked: [], folder: "/work") == nil)
    }

    @Test func theSheetReportsExactlyTheCheckedNumbersAndTheFolder() {
        let presentation = handoff(drafts: 1, pickles: 2)
        // Checking only the Pickle work leaves the draft out; a number the sheet does not list counts for nothing.
        let choice = PickyMeetingHandoffPolicy.choice(presentation, checked: [11, 10, 99], folder: "/work/billing")
        #expect(choice == PickyMeetingHandoffChoice(numbers: [10, 11], folder: "/work/billing"))
        #expect(PickyMeetingHandoffPolicy.choice(presentation, checked: [1], folder: nil) == PickyMeetingHandoffChoice(numbers: [1], folder: nil))
    }

    // MARK: Handoff placement

    private let screen = CGRect(x: 0, y: 0, width: 1440, height: 900)
    private let sheetSize = CGSize(width: 360, height: 284)

    @Test func theSheetOpensBesideTheCardOnTheSideFacingTheMiddleOfTheScreen() {
        // A dock on the right edge puts the card near it: the sheet goes to the card's left, top lines up.
        let rightCard = CGRect(x: 940, y: 300, width: 446, height: 560)
        let left = PickyMeetingHandoffPlacement.frame(sheetSize: sheetSize, card: rightCard, visibleFrame: screen)
        #expect(left.maxX == rightCard.minX - PickyMeetingHandoffPlacement.gap)
        #expect(left.maxY == rightCard.maxY)
        // A dock on the left edge: the other way round, so the sheet never lands on the dock.
        let leftCard = CGRect(x: 60, y: 300, width: 446, height: 560)
        let right = PickyMeetingHandoffPlacement.frame(sheetSize: sheetSize, card: leftCard, visibleFrame: screen)
        #expect(right.minX == leftCard.maxX + PickyMeetingHandoffPlacement.gap)
    }

    @Test func theSheetStaysOnTheCardsScreenWhateverTheCardsPlace() {
        // A second display to the right: coordinates start past the first one.
        let second = CGRect(x: 1440, y: 100, width: 1920, height: 1000)
        let card = CGRect(x: 2800, y: 700, width: 446, height: 560)
        let frame = PickyMeetingHandoffPlacement.frame(sheetSize: sheetSize, card: card, visibleFrame: second)
        #expect(second.contains(frame))
        // The card hangs near the top of the screen: the sheet's top lines up with it but is pulled down to stay inside.
        let high = CGRect(x: 940, y: 600, width: 446, height: 300)
        let clamped = PickyMeetingHandoffPlacement.frame(sheetSize: sheetSize, card: high, visibleFrame: screen)
        #expect(screen.contains(clamped))
        // Neither side has room: the sheet still stays on the screen.
        let wide = CGRect(x: 300, y: 100, width: 800, height: 600)
        let overlapping = PickyMeetingHandoffPlacement.frame(sheetSize: sheetSize, card: wide, visibleFrame: CGRect(x: 0, y: 0, width: 1100, height: 800))
        #expect(CGRect(x: 0, y: 0, width: 1100, height: 800).contains(overlapping))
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
            .upcoming(PickyMeetingCardUpcoming(
                startsAt: Date(), minutes: 10, briefing: .ready, briefingPreview: "지난 회의에서 정한 것:\n- 할인 15%", canRecordNow: true, autoRecord: false)),
            .upcoming(PickyMeetingCardUpcoming(startsAt: Date(), minutes: 30, briefing: .off, canRecordNow: false, autoRecord: true)),
            .upcoming(PickyMeetingCardUpcoming(startsAt: Date(), minutes: 15, briefing: .offered, canRecordNow: false, autoRecord: false)),
            .upcoming(PickyMeetingCardUpcoming(startsAt: Date(), minutes: 9, briefing: .preparing, canRecordNow: true, autoRecord: false)),
            .upcoming(PickyMeetingCardUpcoming(startsAt: Date(), minutes: 6, briefing: .failed, canRecordNow: true, autoRecord: false)),
            .detectedCall,
            .live(PickyMeetingCardLive(lines: (1...6).map { line($0, candidate: $0 == 2 ? "가격표 메일" : nil) }, isPaused: false, health: .stalled)),
            .liveUnavailable(isPaused: true, health: .listening),
            .summarizing(PickyMeetingSummarizingProgress(savedMinutes: 42, transcriber: .groq, stage: .transcribing)),
            .groqBudgetWait(PickyMeetingGroqWaitProgress(savedMinutes: 88, doneMinutes: 80, remainingMinutes: 8, resumeAt: Date())),
            .done(PickyMeetingCardDone(
                summaryMarkdown: "연간 요금제 할인 폭을 정했어요.\n\n**정한 것**\n- 온보딩은 B안",
                actions: [action(1, owner: .me), action(2, state: .failed(reason: "폴더가 없어요")), action(3, state: .pickleDeleted), action(4, owner: .other(name: "민지"))])),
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
        for presentation in [handoff(drafts: 1, pickles: 2, folder: "/work/billing"), handoff(drafts: 0, pickles: 0)] {
            let size = NSHostingView(rootView: PickyMeetingHandoffSheet(presentation: presentation, onConfirm: { _ in }, onCancel: {})).fittingSize
            #expect(size.width == 360)
        }
    }
}
