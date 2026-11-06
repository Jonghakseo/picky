//
//  PickyMeetingCallDetectionTests.swift
//  PickyTests
//
//  When Picky asks "기록할까요?" about a call. The rules the user feels: only a call app that keeps the microphone for a while counts,
//  Picky's own capture and dictation never do, a "괜찮아요" closes that call and not the next one, and the question never
//  pushes aside a recording or a meeting that is about to start. The microphone users are played by the test; Core Audio itself
//  needs real audio processes, so its listeners are checked with `tools/meeting-spike`-style probes, not here.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMeetingCallDetectionTests {
    private let own = "com.jonghakseo.picky"

    private func processes(_ ids: String...) -> [PickyAudioInputProcess] {
        ids.enumerated().map { PickyAudioInputProcess(pid: Int32($0.offset + 100), bundleID: $0.element) }
    }

    // MARK: - Which processes count

    @Test func aCallAppsHelperProcessCountsAsTheApp() {
        let call = PickyCallDetectionPolicy.callApp(in: processes("us.zoom.xos"), ownBundleID: own)
        #expect(call?.name == "Zoom")
        let helper = PickyCallDetectionPolicy.callApp(in: processes("com.microsoft.teams2.helper"), ownBundleID: own)
        #expect(helper?.name == "Teams")
        #expect(PickyCallDetectionPolicy.callApp(in: processes("com.tinyspeck.slackmacgap.helper"), ownBundleID: own)?.name == "Slack")
    }

    @Test func aBrowsersMicrophoneUseCountsBecauseItsTabCannotBeKnown() {
        #expect(PickyCallDetectionPolicy.callApp(in: processes("com.google.Chrome.helper"), ownBundleID: own)?.name == "Chrome")
        #expect(PickyCallDetectionPolicy.callApp(in: processes("com.apple.Safari"), ownBundleID: own)?.name == "Safari")
        #expect(PickyCallDetectionPolicy.callApp(in: processes("company.thebrowser.Browser.helper"), ownBundleID: own)?.name == "Arc")
    }

    @Test func pickysOwnCaptureAndDictationAreNeverACall() {
        // While a meeting records, Picky's screen capture shows up as replayd; dictation and the microphone track are Picky itself.
        #expect(PickyCallDetectionPolicy.callApp(in: processes("com.apple.replayd", own, "\(own).helper"), ownBundleID: own) == nil)
        // A call app next to them is still found.
        #expect(PickyCallDetectionPolicy.callApp(in: processes("com.apple.replayd", "us.zoom.xos"), ownBundleID: own)?.name == "Zoom")
    }

    @Test func otherAppsUsingTheMicrophoneAreNotCalls() {
        #expect(PickyCallDetectionPolicy.callApp(in: processes("com.apple.voicememos", "com.apple.SpeechRecognitionCore.speechrecognitiond"), ownBundleID: own) == nil)
        #expect(PickyCallDetectionPolicy.callApp(in: [PickyAudioInputProcess(pid: 1, bundleID: nil), PickyAudioInputProcess(pid: 2, bundleID: "")], ownBundleID: own) == nil)
    }

    @Test func anAppMadeForCallsBeatsABrowserWhateverTheOrderCoreAudioListsThem() {
        #expect(PickyCallDetectionPolicy.callApp(in: processes("com.google.Chrome.helper", "com.hnc.Discord"), ownBundleID: own)?.name == "Discord")
        #expect(PickyCallDetectionPolicy.callApp(in: processes("com.hnc.Discord", "com.google.Chrome.helper"), ownBundleID: own)?.name == "Discord")
    }

    // MARK: - Over time

    @MainActor
    private final class FakeSource: PickyAudioInputProcessSource {
        var users: [PickyAudioInputProcess] = []
        private(set) var isListening = false
        private var onChange: (@MainActor () -> Void)?

        func start(onChange: @escaping @MainActor () -> Void) {
            isListening = true
            self.onChange = onChange
        }

        func stop() {
            isListening = false
            onChange = nil
        }

        func currentProcesses() -> [PickyAudioInputProcess] { users }

        /// Core Audio telling the detector that the microphone users changed.
        func change(_ users: [PickyAudioInputProcess]) {
            self.users = users
            onChange?()
        }
    }

    private final class Clock {
        var now = Date(timeIntervalSince1970: 1_000_000)
        func advance(_ seconds: TimeInterval) { now.addTimeInterval(seconds) }
    }

    private func makeDetector(minimumDuration: TimeInterval = 5) -> (PickyMeetingCallDetector, FakeSource, Clock) {
        let source = FakeSource()
        let clock = Clock()
        let detector = PickyMeetingCallDetector(source: source, ownBundleID: own, minimumDuration: minimumDuration, now: { clock.now })
        return (detector, source, clock)
    }

    @Test func aCallIsAskedAboutOnlyAfterTheAppHeldTheMicrophoneForAWhile() {
        let (detector, source, clock) = makeDetector()
        detector.setEnabled(true)
        source.change(processes("us.zoom.xos"))
        #expect(detector.call == nil, "a moment of microphone use is not a call")
        clock.advance(6)
        detector.refresh()
        #expect(detector.call?.appName == "Zoom")
    }

    @Test func aBriefTapOnTheMicrophoneNeverBecomesACall() {
        let (detector, source, clock) = makeDetector()
        detector.setEnabled(true)
        source.change(processes("com.tinyspeck.slackmacgap"))
        clock.advance(2)
        source.change([])
        clock.advance(10)
        detector.refresh()
        #expect(detector.call == nil)
    }

    @Test func theCallEndsWhenTheAppReleasesTheMicrophone() {
        let (detector, source, clock) = makeDetector()
        detector.setEnabled(true)
        source.change(processes("us.zoom.xos"))
        clock.advance(6)
        detector.refresh()
        #expect(detector.call != nil)
        source.change([])
        #expect(detector.call == nil)
    }

    @Test func aLaterCallOfTheSameAppIsANewCallSoAnEarlierNoDoesNotCoverIt() {
        let (detector, source, clock) = makeDetector()
        detector.setEnabled(true)
        source.change(processes("us.zoom.xos"))
        clock.advance(6)
        detector.refresh()
        let first = detector.call
        source.change([])
        clock.advance(60)
        source.change(processes("us.zoom.xos"))
        clock.advance(6)
        detector.refresh()
        let second = detector.call
        #expect(first != nil && second != nil && first?.id != second?.id)
    }

    @Test func turningDetectionOffStopsListeningAndForgetsTheCall() {
        let (detector, source, clock) = makeDetector()
        detector.setEnabled(true)
        #expect(source.isListening)
        source.change(processes("us.zoom.xos"))
        clock.advance(6)
        detector.refresh()
        #expect(detector.call != nil)
        detector.setEnabled(false)
        #expect(!source.isListening && detector.call == nil)
        source.users = processes("us.zoom.xos")
        detector.refresh()
        #expect(detector.call == nil, "a disabled detector does not read the microphone users")
    }

    // MARK: - What the dock shows

    private let now = Date(timeIntervalSince1970: 10_000)
    private let zoom = PickyDetectedCall(id: "us.zoom.xos#1", appName: "Zoom", bundleID: "us.zoom.xos")

    private func meeting(_ id: String, _ status: PickyMeetingStatus, startsIn: TimeInterval? = nil, notesUnread: Bool? = nil) -> PickyMeetingSummary {
        let event = startsIn.map { PickyMeetingCalendarEvent(title: "Meeting \(id)", start: now.addingTimeInterval($0)) }
        return PickyMeetingSummary(
            id: id, title: "Meeting \(id)", source: status == .planned ? .planned : .recorded, status: status, event: event,
            notesUnread: notesUnread, createdAt: Date(timeIntervalSince1970: 0), updatedAt: Date(timeIntervalSince1970: 100)
        )
    }

    private func row(_ meetings: [PickyMeetingSummary], call: PickyDetectedCall?, dismissedCalls: Set<String> = [], observed: Set<String> = []) -> PickyMeetingPresentationBuilder.DockRow? {
        PickyMeetingPresentationBuilder.dockRow(
            meetings: meetings, observed: observed, openedFailures: [], handoverDeclined: [], detectedCall: call, dismissedCalls: dismissedCalls, now: now
        )
    }

    @Test func aDetectedCallIsAskedAboutWhenNothingElseNeedsTheRow() {
        #expect(row([], call: zoom) == .detectedCall(zoom))
        #expect(row([], call: nil) == nil)
    }

    @Test func aCallIsNeverAskedAboutWhileAMeetingRecords() {
        guard case .meeting(let choice)? = row([meeting("live", .recording)], call: zoom) else { Issue.record("expected the recording"); return }
        #expect(choice.meeting.id == "live")
    }

    @Test func aMeetingThatIsAboutToStartComesBeforeACall() {
        guard case .meeting(let choice)? = row([meeting("soon", .planned, startsIn: 300)], call: zoom) else { Issue.record("expected the upcoming meeting"); return }
        #expect(choice.meeting.id == "soon" && choice.kind == .upcoming)
    }

    @Test func aCallComesBeforeTheNotesOfAMeetingThatAlreadyEnded() {
        #expect(row([meeting("done", .ready, notesUnread: true)], call: zoom, observed: ["done"]) == .detectedCall(zoom))
    }

    @Test func sayingNoClosesThatCallOnly() {
        #expect(row([], call: zoom, dismissedCalls: [zoom.id]) == nil)
        let next = PickyDetectedCall(id: "us.zoom.xos#2", appName: "Zoom", bundleID: "us.zoom.xos")
        #expect(row([], call: next, dismissedCalls: [zoom.id]) == .detectedCall(next))
    }

    @Test func theCallRowNamesTheAppAndOffersNoThanksOrRecord() {
        let presentation = PickyHUDDockMeetingPresentation(meetingID: "call:x", title: "Zoom", phase: PickyMeetingPresentationBuilder.dockPhase(for: zoom))
        let content = PickyHUDDockMeetingPolicy.content(for: presentation)
        #expect(content.glyph == .call)
        #expect(content.buttons.map(\.role) == [.decline, .start])
        #expect(content.buttons.map(\.title.key) == ["meeting.dock.decline", "meeting.dock.startRecording"])
        #expect(content.needsDetailLine)
        #expect(content.buttons.last?.isProminent == true)
        if case .text(let copy) = content.detail { #expect(copy.key == "meeting.dock.detected") } else { Issue.record("detail") }
    }
}
