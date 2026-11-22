import AppKit
import SwiftUI
import Testing
@testable import Picky

/// The meeting row in the dock's fixed area: what each phase shows and offers, and that the rail reserves exactly the
/// length the row takes in every size and both orientations.
@MainActor
@Suite(.serialized)
struct PickyMeetingHUDDockTests {
    private func presentation(
        _ phase: PickyHUDDockMeetingPhase, title: String = "11월 가격 정책 회의",
        onOpen: @escaping () -> Void = {}, onStop: @escaping () -> Void = {}, onDecline: @escaping () -> Void = {},
        onContinue: @escaping () -> Void = {}, onSwitch: @escaping () -> Void = {}, onStart: @escaping () -> Void = {},
        onBriefing: @escaping () -> Void = {}, onPause: @escaping () -> Void = {}, onResume: @escaping () -> Void = {}
    ) -> PickyHUDDockMeetingPresentation {
        PickyHUDDockMeetingPresentation(
            meetingID: "m1", title: title, phase: phase,
            onOpen: onOpen, onStop: onStop, onDecline: onDecline, onContinue: onContinue, onSwitch: onSwitch, onStart: onStart,
            onBriefing: onBriefing, onPause: onPause, onResume: onResume)
    }

    private func content(_ phase: PickyHUDDockMeetingPhase) -> PickyHUDDockMeetingContent {
        PickyHUDDockMeetingPolicy.content(for: presentation(phase))
    }

    // MARK: Phases

    @Test func theStopActionOfARecordingNamesWhatItEnds() {
        let stop = content(.recording(elapsed: 5, lastWords: nil)).extraActions.last
        #expect(stop?.title.key == "meeting.dock.stop")
        #expect(stop?.title.text == "기록 끝내기" || stop?.title.text == "End Recording")
    }

    @Test func recordingKeepsTheTimerAndTheEndOfTheLiveWords() {
        let content = content(.recording(elapsed: 23 * 60 + 41, lastWords: "  가격표에는   20% 기준으로\n넣어 주세요 "))
        #expect(content.tone == .recording)
        // The detail line is the one that truncates at its head, so the newest words stay readable.
        #expect(content.detail == .live(timer: "23:41", words: "가격표에는 20% 기준으로 넣어 주세요"))
        // Rows without a detail line (S and M) still show the timer.
        #expect(content.compactTimer == "23:41")
        // A click on the row opens the meeting, and ending it from the row is too easy to hit by mistake: the row has no buttons while it
        // records. Open and End stay for VoiceOver; the card the row opens ends it.
        #expect(content.buttons.isEmpty)
        #expect(content.extraActions.map(\.role) == [.open, .stop])
        #expect(content.extraActions.last?.isDestructive == true)
    }

    @Test func recordingBeforeTheFirstWordsShowsListeningInsteadOfAnEmptyLine() {
        for words in [nil, "", "   \n "] as [String?] {
            let content = content(.recording(elapsed: 5, lastWords: words))
            guard case .text(let copy) = content.detail else {
                Issue.record("expected a text detail for words \(String(describing: words))")
                continue
            }
            #expect(copy.key == "meeting.dock.listening")
            #expect(copy.arguments == [.string("00:05")])
        }
    }

    @Test func aMeetingPastAnHourShowsHoursInTheTimer() {
        #expect(content(.paused(elapsed: 3600 + 2 * 60 + 41)).compactTimer == "1:02:41")
    }

    @Test func warningsKeepRecordingControlsAndUseTheirOwnTone() {
        let stalled = content(.stalled(elapsed: 90))
        let silent = content(.silent(elapsed: 90))
        #expect(stalled.tone == .caution)
        #expect(silent.tone == .warning)
        #expect(stalled.glyph == .attention && silent.glyph == .attention)
        for warning in [stalled, silent] {
            // The recording itself is fine: the row opens on a click, and ending stays with the card and VoiceOver.
            #expect(warning.buttons.isEmpty)
            #expect(warning.extraActions.map(\.role) == [.open, .stop])
            #expect(warning.compactTimer == "01:30")
        }
        if case .text(let copy) = stalled.detail { #expect(copy.key == "meeting.dock.stalled") } else { Issue.record("stalled detail") }
        if case .text(let copy) = silent.detail { #expect(copy.key == "meeting.dock.silent") } else { Issue.record("silent detail") }
    }

    @Test func aPausedRecordingIsNeutralAndStillEndable() {
        let paused = content(.paused(elapsed: 60))
        #expect(paused.tone == .neutral)
        #expect(paused.buttons.isEmpty && paused.allActions.map(\.role) == [.open, .stop])
    }

    @Test func handoverKeepsTheRecordingAsTheSubjectAndNamesTheNextMeetingOnTheSecondLine() {
        let content = PickyHUDDockMeetingPolicy.content(for: presentation(
            .handover(elapsed: 23 * 60 + 41, nextTitle: "디자인 리뷰"), title: "11월 가격 정책 회의"))
        #expect(content.title == "11월 가격 정책 회의")
        #expect(content.tone == .recording && content.glyph == .recording)
        // The timer is on the title line at every size, since the second line is taken by the next meeting.
        #expect(content.alwaysTimer == "23:41")
        #expect(content.detail == .text(PickyMeetingCopy("meeting.dock.handover", .string("디자인 리뷰"))))
        #expect(content.buttons.map(\.role) == [.continueRecording, .switchRecording])
        #expect(content.buttons.map(\.isProminent) == [false, true])
    }

    @Test func handoverWithoutATitleForTheNextMeetingStillSaysItIsStarting() {
        let content = content(.handover(elapsed: 5, nextTitle: ""))
        #expect(content.detail == .text(PickyMeetingCopy("meeting.dock.handover.noTime")))
    }

    /// 0-6: a row that only reports where the meeting is has no button; a click opens what handles it, and VoiceOver can open it too.
    @Test func rowsThatOnlyReportStateHaveNoButtons() {
        let phases: [(PickyHUDDockMeetingPhase, PickyHUDDockMeetingTone)] = [
            (.summarizing, .accent),
            (.waitingApp, .caution),
            (.groqWait(resumeAt: Date(timeIntervalSince1970: 1_777_777_777)), .caution),
            (.ready(actionCount: 4), .success),
            (.failed, .warning),
        ]
        for (phase, tone) in phases {
            let content = content(phase)
            #expect(content.tone == tone, "\(phase)")
            #expect(content.buttons.isEmpty, "\(phase)")
            #expect(content.allActions.map(\.role) == [.open], "\(phase)")
        }
    }

    @Test func aFailedMeetingHasOneSecondLineWhateverStepFailed() {
        let failed = content(.failed)
        #expect(failed.glyph == .failed)
        #expect(failed.detail == .text(PickyMeetingCopy("meeting.dock.failed")))
    }

    @Test func onlyTheRowsThatNeedAnAnswerShowTheirSecondLineAtEverySize() {
        let start = Date(timeIntervalSince1970: 1_777_777_800)
        let asking: [PickyHUDDockMeetingPhase] = [
            .handover(elapsed: 60, nextTitle: "디자인 리뷰"),
            .upcoming(minutes: 3, startsAt: start, briefing: .off, canRecordNow: true),
            .upcoming(minutes: 20, startsAt: start, briefing: .ready, canRecordNow: false),
            .detectedCall(appName: "Zoom"),
            .failed,
        ]
        let quiet: [PickyHUDDockMeetingPhase] = [
            .recording(elapsed: 5, lastWords: nil), .paused(elapsed: 5), .stalled(elapsed: 5), .silent(elapsed: 5),
            .summarizing, .waitingApp, .groqWait(resumeAt: start), .ready(actionCount: 2),
        ]
        for phase in asking { #expect(content(phase).needsDetailLine, "\(phase)") }
        for phase in quiet { #expect(!content(phase).needsDetailLine, "\(phase)") }
    }

    @Test func theMeetingAboutToStartOffersTheBriefingAndRecordingOnlyInsideTheRecordWindow() {
        let start = Date(timeIntervalSince1970: 1_777_777_800)
        func buttons(briefing: PickyMeetingBriefingStatus, canRecordNow: Bool) -> [PickyHUDDockMeetingButtonRole] {
            content(.upcoming(minutes: 12, startsAt: start, briefing: briefing, canRecordNow: canRecordNow)).buttons.map(\.role)
        }
        #expect(buttons(briefing: .ready, canRecordNow: true) == [.briefing, .decline, .start])
        #expect(buttons(briefing: .off, canRecordNow: true) == [.decline, .start])
        // Before the window "기록 시작" would attach the recording to a meeting that has not begun; the row can still be closed.
        #expect(buttons(briefing: .ready, canRecordNow: false) == [.briefing, .decline])
        #expect(buttons(briefing: .off, canRecordNow: false) == [.decline])
        let plain = content(.upcoming(minutes: 3, startsAt: start, briefing: .off, canRecordNow: true))
        #expect(plain.buttons.map(\.title.key) == ["meeting.dock.decline", "meeting.dock.startRecording"])
        #expect(plain.buttons.map(\.isProminent) == [false, true])
    }

    @Test func everyButtonHasAnIconForTheNarrowSteps() {
        let start = Date(timeIntervalSince1970: 1_777_777_800)
        let phases: [PickyHUDDockMeetingPhase] = [
            .handover(elapsed: 5, nextTitle: "x"), .detectedCall(appName: "Zoom"),
            .upcoming(minutes: 3, startsAt: start, briefing: .off, canRecordNow: true),
            .upcoming(minutes: 3, startsAt: start, briefing: .ready, canRecordNow: true),
            .upcoming(minutes: 3, startsAt: start, briefing: .offered, canRecordNow: true),
            .upcoming(minutes: 3, startsAt: start, briefing: .failed, canRecordNow: true),
        ]
        for phase in phases {
            let buttons = content(phase).buttons
            // The primary button is the one that records; the others say no, open the briefing, or prepare it.
            #expect(buttons.last?.symbol == "mic.fill", "\(phase)")
            #expect(buttons.dropLast().allSatisfy { ["xmark", "doc.text", "sparkles", "arrow.clockwise"].contains($0.symbol) }, "\(phase)")
        }
    }

    @Test func readyShowsTheActionCountOnlyWhenThereAreActions() {
        func key(_ count: Int) -> String? {
            if case .text(let copy) = content(.ready(actionCount: count)).detail { copy.key } else { nil }
        }
        #expect(key(4) == "meeting.dock.ready")
        #expect(key(0) == "meeting.dock.ready.none")
    }

    @Test func eachButtonCallsItsOwnClosure() {
        var calls: [String] = []
        let presentation = presentation(
            .recording(elapsed: 1, lastWords: nil),
            onOpen: { calls.append("open") }, onStop: { calls.append("stop") }, onDecline: { calls.append("decline") },
            onContinue: { calls.append("continue") }, onSwitch: { calls.append("switch") }, onStart: { calls.append("start") },
            onBriefing: { calls.append("briefing") }, onPause: { calls.append("pause") }, onResume: { calls.append("resume") })
        for role: PickyHUDDockMeetingButtonRole in [.open, .stop, .decline, .continueRecording, .switchRecording, .start, .briefing, .pause, .resume] {
            presentation.perform(role)
        }
        #expect(calls == ["open", "stop", "decline", "continue", "switch", "start", "briefing", "pause", "resume"])
    }

    // MARK: Virtual meeting

    private func talk(
        _ floor: PickyVirtualMeetingFloor, mode: PickyVirtualMeetingMode = .handsFree, words: String? = nil, elapsed: TimeInterval = 12 * 60 + 41
    ) -> PickyHUDDockMeetingContent {
        content(.conversation(elapsed: elapsed, mode: mode, floor: floor, spokenWords: words))
    }

    /// The row is red exactly while the microphone is open: all along in hands-free, only while the key is held in push to talk.
    @Test func aConversationRowIsRedOnlyWhileTheMicrophoneIsOpen() {
        let running: [PickyVirtualMeetingFloor] = [.listening, .speaking, .thinking]
        for floor in running {
            #expect(talk(floor, mode: .handsFree).tone == .recording, "\(floor) hands-free")
        }
        #expect(talk(.listening, mode: .pushToTalk).tone == .recording)
        #expect(talk(.speaking, mode: .pushToTalk).tone == .neutral)
        #expect(talk(.thinking, mode: .pushToTalk).tone == .neutral)
        #expect(talk(.waitingForKey, mode: .pushToTalk).tone == .neutral)
        #expect(talk(.paused(bySilence: false)).tone == .neutral)
        // Stopping by itself is something to notice, not an open microphone.
        #expect(talk(.paused(bySilence: true)).tone == .caution)
    }

    /// In hands-free the color stays while the turn moves, so the glyph is what says whose turn it is.
    @Test func theConversationGlyphSaysWhoseTurnItIs() {
        #expect(talk(.listening).glyph == .listening)
        #expect(talk(.speaking).glyph == .speaking)
        #expect(talk(.thinking).glyph == .thinking)
        #expect(talk(.waitingForKey, mode: .pushToTalk).glyph == .waitingForKey)
        #expect(talk(.paused(bySilence: false)).glyph == .paused)
        #expect(talk(.paused(bySilence: true)).glyph == .paused)
    }

    @Test func theConversationsSecondLineTellsTheFloorAndShowsWhatTheOtherSideSays() {
        #expect(talk(.listening).detail == .text(PickyMeetingCopy("meeting.dock.listening", .string("12:41"))))
        #expect(talk(.thinking).detail == .text(PickyMeetingCopy("meeting.virtual.dock.thinking", .string("12:41"))))
        #expect(talk(.waitingForKey, mode: .pushToTalk).detail == .text(PickyMeetingCopy("meeting.virtual.dock.waitingForKey", .string("12:41"))))
        // The other side's words give up their start, like a recording's; the timer is not red for them.
        #expect(talk(.speaking, words: " 응하지 않은 고객은\n 어떻게 볼 건가요? ").detail
            == .said(timer: "12:41", words: "응하지 않은 고객은 어떻게 볼 건가요?"))
        #expect(talk(.speaking, words: "  ").detail == .text(PickyMeetingCopy("meeting.virtual.dock.speaking", .string("12:41"))))
        // Words only show while the other side speaks.
        #expect(talk(.listening, words: "남은 말").detail == .text(PickyMeetingCopy("meeting.dock.listening", .string("12:41"))))
        #expect(talk(.paused(bySilence: false)).detail == .text(PickyMeetingCopy("meeting.dock.paused", .string("12:41"))))
    }

    @Test func aConversationThatPausedByItselfSaysSoFirstAtEverySize() {
        let auto = talk(.paused(bySilence: true))
        // "잠시 멈춤" leads, so a cut S row still says it stopped; the line shows at every size, and has no timer to make room for.
        #expect(auto.detail == .text(PickyMeetingCopy("meeting.virtual.dock.pausedBySilence")))
        #expect(auto.needsDetailLine)
        #expect(auto.compactTimer == nil)
        for floor: PickyVirtualMeetingFloor in [.listening, .speaking, .thinking, .waitingForKey, .paused(bySilence: false)] {
            #expect(!talk(floor).needsDetailLine, "\(floor)")
            #expect(talk(floor).compactTimer == "12:41", "\(floor)")
        }
    }

    /// The exception to "a recording row has no buttons": while the voice shortcut goes to the conversation, the user pauses it here to
    /// talk to the main Picky, and an ended one can be continued.
    @Test func aConversationRowOffersEndAndPauseThenEndAndKeepTalking() {
        for floor: PickyVirtualMeetingFloor in [.listening, .speaking, .thinking, .waitingForKey] {
            let row = talk(floor, mode: floor == .waitingForKey ? .pushToTalk : .handsFree)
            #expect(row.buttons.map(\.role) == [.stop, .pause], "\(floor)")
            #expect(row.buttons.map(\.title.key) == ["meeting.virtual.end", "meeting.virtual.pause"], "\(floor)")
            // Both neutral: neither is the answer the row waits for, and ending is not drawn red where a stray click lands.
            #expect(row.buttons.allSatisfy { !$0.isProminent && !$0.isDestructive }, "\(floor)")
        }
        for floor: PickyVirtualMeetingFloor in [.paused(bySilence: false), .paused(bySilence: true)] {
            let row = talk(floor)
            #expect(row.buttons.map(\.role) == [.stop, .resume], "\(floor)")
            #expect(row.buttons.map(\.title.key) == ["meeting.virtual.end", "meeting.virtual.resume"], "\(floor)")
            #expect(row.buttons.map(\.isProminent) == [false, true], "\(floor)")
        }
    }

    /// Before the engine listens (the first hands-free talk downloads speech recognition), the row is gray with a clock and says it is
    /// getting ready; ending and pausing are already there.
    @Test func aConversationGettingReadyIsGrayAndSaysSo() {
        for mode: PickyVirtualMeetingMode in [.handsFree, .pushToTalk] {
            let row = talk(.preparing, mode: mode)
            #expect(row.tone == .neutral, "\(mode)")
            #expect(row.glyph == .waiting, "\(mode)")
            #expect(row.detail == .text(PickyMeetingCopy("meeting.virtual.dock.preparing", .string("12:41"))), "\(mode)")
            #expect(row.buttons.map(\.role) == [.stop, .pause], "\(mode)")
        }
    }

    @Test func aFailedConversationsRowSpeaksOfTheConversation() {
        let row = content(.conversationFailed)
        #expect(row.detail == .text(PickyMeetingCopy("meeting.virtual.dock.failed")))
        #expect(row.tone == content(.failed).tone && row.glyph == .failed)
        #expect(row.buttons.isEmpty && row.allActions.map(\.role) == [.open])
    }

    @Test func voiceOverGetsTheConversationButtonsAndOpenWithTheirIcons() {
        let running = talk(.speaking, words: "근거가 뭔가요?")
        #expect(running.allActions.map(\.role) == [.stop, .pause, .open])
        #expect(running.buttons.map(\.symbol) == ["stop.fill", "pause.fill"])
        #expect(talk(.paused(bySilence: false)).allActions.map(\.role) == [.stop, .resume, .open])
        #expect(talk(.paused(bySilence: false)).buttons.last?.symbol == "play.fill")
        // The label reads the title and the words the row shows.
        let label = PickyHUDDockMeetingPolicy.accessibilityLabel(presentation(
            .conversation(elapsed: 761, mode: .handsFree, floor: .speaking, spokenWords: "근거가 뭔가요?"), title: "가격 인상 가설 검증"))
        #expect(label.contains("가격 인상 가설 검증") && label.contains("12:41 · 근거가 뭔가요?"))
    }

    // MARK: Rail

    /// The rail's frame is fixed from the layout policy before SwiftUI measures anything, so the stack must take exactly the
    /// length the policy reserves for it, in every size and both orientations, alone and with the other notices. A row that asks for
    /// an answer is taller at S and M (two lines), and the reserved length must follow it.
    @Test func theMeetingRowTakesExactlyTheLengthTheRailReserves() {
        let fire = Date(timeIntervalSince1970: 1_777_777_777)
        let alarm = PickyHUDDockAlarmPresentation(
            alarm: PickyAlarm(id: "alarm", message: "퇴근 10분 전이에요", label: nil, fireAt: fire,
                              state: .ringing, createdAt: fire, firedAt: fire),
            othersCount: 0, onAction: { _ in })
        let mail = PickyHUDDockMailPresentation(itemID: "mail", title: "배포 후 팔로업", sourceLabel: "피클 · 결제", othersCount: 0)
        let meetings = [
            presentation(.recording(elapsed: 90, lastWords: "가격표는 오늘 보낼게요")),
            presentation(.handover(elapsed: 90, nextTitle: "디자인 리뷰")),
            presentation(.failed),
            presentation(.conversation(elapsed: 90, mode: .handsFree, floor: .speaking, spokenWords: "근거가 뭔가요?")),
            presentation(.conversation(elapsed: 90, mode: .handsFree, floor: .paused(bySilence: true), spokenWords: nil)),
        ]
        let list: CGFloat = 100
        for meeting in meetings {
        for preset in PickyHUDDockSizePreset.allCases {
            let metrics = PickyHUDDockMetrics(preset: preset)
            for (hasAlarm, hasMail) in [(false, false), (true, true)] {
                for side: PickyHUDDockSide in [.right, .bottom] {
                    let horizontal = side.orientation == .horizontal
                    let cell = metrics.horizontalCompactCellSide(fontScale: 1)
                    let view = PickyHUDDockNoticeLead(
                        orientation: side.orientation, metrics: metrics, cellSide: cell, crossSize: metrics.listWidth,
                        onCellHover: { _, _ in }
                    ) { Color.clear.frame(width: horizontal ? list : metrics.listWidth, height: horizontal ? cell : list) }
                        .environment(\.pickyDockAlarm, hasAlarm ? alarm : nil)
                        .environment(\.pickyDockMail, hasMail ? mail : nil)
                        .environment(\.pickyDockMeeting, meeting)
                        .environment(\.pickyAppFontScale, 1)
                    let size = NSHostingView(rootView: view).fittingSize
                    let reserved = PickyHUDDockRailLayoutPolicy.fixedChromeLength(
                        dockSide: side, metrics: metrics, hasDockAddUtility: false, fontScale: 1,
                        hasAlarm: hasAlarm, hasMail: hasMail, hasMeeting: true,
                        meetingNeedsDetailLine: meeting.needsDetailLine)
                        - PickyHUDDockRailLayoutPolicy.fixedChromeLength(
                            dockSide: side, metrics: metrics, hasDockAddUtility: false, fontScale: 1)
                    let rendered = (horizontal ? size.width : size.height) - list
                    #expect(abs(rendered - reserved) < 1, "\(meeting.phase) \(preset) \(side) alarm:\(hasAlarm) mail:\(hasMail) rendered \(rendered) reserved \(reserved)")
                }
            }
        }
        }
    }

    /// A recording lasts for hours; it must not keep the open Pickle's name off the horizontal name row. The alarm and the
    /// mailbox notice are short-lived and still win.
    @Test func horizontalNameRowKeepsTheOpenPickleOverTheMeeting() {
        func target(alarm: Bool = false, mail: Bool = false, meeting: Bool = true, active: String? = "a",
                    hovered: Bool = false, hoveredTarget: PickyHUDDockPreviewTarget? = nil) -> PickyHUDDockPreviewTarget {
            PickyHUDDockPreviewTargetPolicy.resolve(
                isDockHovered: hovered, hasAlarm: alarm, hasMail: mail, hasMeeting: meeting,
                activeSessionID: active, hovered: hoveredTarget)
        }
        #expect(target() == .session("a"))
        #expect(target(alarm: true) == .alarm)
        #expect(target(mail: true) == .mail)
        // Nothing else to show: the meeting takes the row instead of the empty "new" label.
        #expect(target(active: nil) == .meeting)
        #expect(target(meeting: false, active: nil) == .newPickle)
        // Pointing at the meeting cell lends it the row even while a Pickle is open.
        #expect(target(hovered: true, hoveredTarget: .meeting) == .meeting)
    }
}
