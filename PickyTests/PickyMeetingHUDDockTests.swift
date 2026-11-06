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
        onOpen: @escaping () -> Void = {}, onStop: @escaping () -> Void = {}, onDismiss: @escaping () -> Void = {},
        onContinue: @escaping () -> Void = {}, onSwitch: @escaping () -> Void = {}, onRetry: @escaping () -> Void = {}
    ) -> PickyHUDDockMeetingPresentation {
        PickyHUDDockMeetingPresentation(
            meetingID: "m1", title: title, phase: phase,
            onOpen: onOpen, onStop: onStop, onDismiss: onDismiss, onContinue: onContinue, onSwitch: onSwitch, onRetry: onRetry)
    }

    private func content(_ phase: PickyHUDDockMeetingPhase) -> PickyHUDDockMeetingContent {
        PickyHUDDockMeetingPolicy.content(for: presentation(phase))
    }

    // MARK: Phases

    @Test func recordingKeepsTheTimerAndTheEndOfTheLiveWords() {
        let content = content(.recording(elapsed: 23 * 60 + 41, lastWords: "  가격표에는   20% 기준으로\n넣어 주세요 "))
        #expect(content.tone == .recording)
        // The detail line is the one that truncates at its head, so the newest words stay readable.
        #expect(content.detail == .live(timer: "23:41", words: "가격표에는 20% 기준으로 넣어 주세요"))
        // Rows without a detail line (S and M) still show the timer.
        #expect(content.compactTimer == "23:41")
        // A click on the row opens the meeting, and ending it from the row is too easy to hit by mistake: the row has no buttons while it
        // records. Open and End stay in the context menu and for VoiceOver; the card the row opens ends it.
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
            // The recording itself is fine: the row opens on a click, and ending stays in the menu.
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

    @Test func phasesAfterRecordingOfferDismissAndOpenOnAClick() {
        let phases: [(PickyHUDDockMeetingPhase, PickyHUDDockMeetingTone)] = [
            (.summarizing, .accent),
            (.waitingApp, .caution),
            (.groqWait(resumeAt: Date(timeIntervalSince1970: 1_777_777_777)), .caution),
            (.ready(actionCount: 4), .success),
        ]
        for (phase, tone) in phases {
            let content = content(phase)
            #expect(content.tone == tone, "\(phase)")
            #expect(content.buttons.map(\.role) == [.dismiss], "\(phase)")
            #expect(content.allActions.map(\.role) == [.dismiss, .open], "\(phase)")
        }
    }

    @Test func aFailedMeetingOffersTheRetryItsFailureNeedsAndStaysInTheWarningTone() {
        for retry in [PickyHUDDockMeetingRetry.summarize, .transcribe] {
            let failed = content(.failed(retry: retry))
            #expect(failed.tone == .warning && failed.glyph == .failed, "\(retry)")
            #expect(failed.buttons.map(\.role) == [.dismiss, .retry], "\(retry)")
            #expect(failed.buttons.last?.isProminent == true && failed.buttons.last?.isDestructive == false)
        }
        let summarize = content(.failed(retry: .summarize))
        let transcribe = content(.failed(retry: .transcribe))
        // The two failures say different things and offer different retries.
        #expect(summarize.detail != transcribe.detail)
        #expect(summarize.buttons.last?.title != transcribe.buttons.last?.title)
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
            onOpen: { calls.append("open") }, onStop: { calls.append("stop") }, onDismiss: { calls.append("dismiss") },
            onContinue: { calls.append("continue") }, onSwitch: { calls.append("switch") }, onRetry: { calls.append("retry") })
        for role: PickyHUDDockMeetingButtonRole in [.open, .stop, .dismiss, .continueRecording, .switchRecording, .retry] {
            presentation.perform(role)
        }
        #expect(calls == ["open", "stop", "dismiss", "continue", "switch", "retry"])
    }

    // MARK: Rail

    /// The rail's frame is fixed from the layout policy before SwiftUI measures anything, so the stack must take exactly the
    /// length the policy reserves for it, in every size and both orientations, alone and with the other notices.
    @Test func theMeetingRowTakesExactlyTheLengthTheRailReserves() {
        let fire = Date(timeIntervalSince1970: 1_777_777_777)
        let alarm = PickyHUDDockAlarmPresentation(
            alarm: PickyAlarm(id: "alarm", message: "퇴근 10분 전이에요", label: nil, fireAt: fire,
                              state: .ringing, createdAt: fire, firedAt: fire),
            othersCount: 0, onAction: { _ in })
        let mail = PickyHUDDockMailPresentation(itemID: "mail", title: "배포 후 팔로업", sourceLabel: "피클 · 결제", othersCount: 0)
        let meeting = presentation(.recording(elapsed: 90, lastWords: "가격표는 오늘 보낼게요"))
        let list: CGFloat = 100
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
                        hasAlarm: hasAlarm, hasMail: hasMail, hasMeeting: true)
                        - PickyHUDDockRailLayoutPolicy.fixedChromeLength(
                            dockSide: side, metrics: metrics, hasDockAddUtility: false, fontScale: 1)
                    let rendered = (horizontal ? size.width : size.height) - list
                    #expect(abs(rendered - reserved) < 1, "\(preset) \(side) alarm:\(hasAlarm) mail:\(hasMail) rendered \(rendered) reserved \(reserved)")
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
