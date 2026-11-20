//
//  PickyMeetingStepTwoProtocolTests.swift
//  PickyTests
//
//  The messages step 2 of meeting mode adds, as the Host's schemas (agentd/src/domain/meeting.ts, agentd/src/host/meeting-protocol.ts,
//  agentd/src/domain/inbox.ts) define them: the summary and settings fields a snapshot carries, the commands the app sends for
//  settings, calendar sync, briefings, auto-record and live text, and the `meeting` source of a mailbox post. A Host that
//  predates a field, or a post from a source this app does not know, must not break what the user already sees.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMeetingStepTwoProtocolTests {
    private func decodeEvent(_ json: String) throws -> PickyEvent {
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(json.utf8))
        return envelope.event
    }

    private func encoded(_ command: PickyCommandEnvelope) throws -> NSDictionary {
        let data = try JSONEncoder.pickyAgentProtocolEncoder().encode(command)
        return try #require(try JSONSerialization.jsonObject(with: data) as? NSDictionary)
    }

    // MARK: - Snapshot fields

    private func snapshotJSON(settings: String, meeting: String) -> String {
        """
        {"id":"e1","protocolVersion":"2026-08-25","timestamp":"2026-11-05T01:00:01.000Z","type":"meetingsSnapshot","revision":3,
         "meetings":[\(meeting)],"settings":\(settings)}
        """
    }

    private let baseMeeting = """
        "id":"m1","title":"가격 회의","source":"planned","status":"planned","interrupted":false,
        "actionCounts":{"total":0,"open":0,"handing":0,"running":0,"done":0},"bytes":0,
        "createdAt":"2026-11-05T01:00:00.000Z","updatedAt":"2026-11-05T01:00:00.000Z"
        """

    @Test func aPlannedMeetingCarriesItsBriefingAutoRecordAndLiveCandidates() throws {
        let meeting = "{\(baseMeeting),\"autoRecord\":true,\"briefingItemId\":\"inbox-9\",\"briefingWriting\":{\"since\":\"2026-11-19T08:47:51.000Z\"},\"liveCandidates\":[{\"atMs\":61000,\"title\":\"마야 님에게 가격표 메일\"}]}"
        guard case .meeting(.snapshot(let snapshot)) = try decodeEvent(snapshotJSON(
            settings: "{\"transcriber\":\"apple\",\"calendarSync\":false,\"briefings\":true,\"briefingLeadMinutes\":15,\"detectCalls\":false,\"liveCandidates\":true}",
            meeting: meeting
        )) else { Issue.record("not a snapshot"); return }
        let planned = try #require(snapshot.meetings.first)
        #expect(planned.recordsAutomatically && planned.briefingItemId == "inbox-9")
        #expect(planned.briefingWriting != nil)
        #expect(planned.liveCandidates == [PickyMeetingLiveCandidate(atMs: 61_000, title: "마야 님에게 가격표 메일")])
        // A Host without `briefingAuto` writes every briefing by itself, so the value reads as on.
        #expect(snapshot.settings == PickyMeetingSettings(transcriber: "apple", calendarSync: false, briefings: true, briefingAuto: true, briefingLeadMinutes: 15, detectCalls: false, liveCandidates: true))
    }

    @Test func aHostFromBeforeStepTwoStillDecodesAndReadsAsTheDefaults() throws {
        guard case .meeting(.snapshot(let snapshot)) = try decodeEvent(snapshotJSON(settings: "{\"transcriber\":\"groq:whisper-large-v3-turbo\"}", meeting: "{\(baseMeeting)}")) else {
            Issue.record("not a snapshot"); return
        }
        let planned = try #require(snapshot.meetings.first)
        #expect(!planned.recordsAutomatically && planned.briefingItemId == nil && planned.liveCandidates == nil)
        let settings = snapshot.settings
        #expect(settings == PickyMeetingSettings(transcriber: PickyMeetingTranscriber.groqTurbo, briefingAuto: true))
        #expect(settings.calendarSync && settings.briefings && settings.detectCalls && settings.liveCandidates && settings.briefingLeadMinutes == 10)
    }

    // MARK: - Commands

    @Test func aSettingsChangeSendsOnlyTheValuesItNames() throws {
        let command = PickyCommandEnvelope.setMeetingSettings(PickyMeetingSettingsChange(briefings: false, briefingLeadMinutes: 30), id: "meeting-cmd-1")
        let json = try encoded(command)
        #expect(json["type"] as? String == "setMeetingSettings")
        #expect(json["briefings"] as? Bool == false && json["briefingLeadMinutes"] as? Int == 30)
        for absent in ["transcriber", "calendarSync", "detectCalls", "liveCandidates"] { #expect(json[absent] == nil, "\(absent) must not be sent") }
    }

    @Test func theCalendarBriefingAndAutoRecordCommandsCarryTheirArguments() throws {
        let sync = try encoded(.syncMeetingCalendar(id: "c1"))
        #expect(sync["type"] as? String == "syncMeetingCalendar" && sync["meetingId"] == nil)

        let deliverAt = try #require(ISO8601DateFormatter().date(from: "2026-11-05T01:50:00Z"))
        let brief = try encoded(.writeMeetingBriefing("m1", deliverAt: deliverAt, id: "c2"))
        #expect(brief["type"] as? String == "writeMeetingBriefing" && brief["meetingId"] as? String == "m1")
        #expect(brief["deliverAt"] as? String == "2026-11-05T01:50:00Z")
        #expect(try encoded(.writeMeetingBriefing("m1", id: "c3"))["deliverAt"] == nil, "without a time the Host uses the lead time")

        let auto = try encoded(.setMeetingAutoRecord("m1", on: true, id: "c4"))
        #expect(auto["type"] as? String == "setMeetingAutoRecord" && auto["meetingId"] as? String == "m1" && auto["on"] as? Bool == true)
    }

    @Test func liveTextIsReportedAsObjectsNotAsPlainLines() throws {
        let lines = [PickyMeetingLiveTextLine(atMs: 61_000, speaker: .them, text: "가격표는 제가 보낼게요"), PickyMeetingLiveTextLine(atMs: 65_500, text: "네")]
        let report = try encoded(.reportMeetingLiveText("m1", generation: 4, lines: lines, id: "c5"))
        #expect(report["type"] as? String == "reportMeetingLiveText" && report["generation"] as? Int == 4)
        let sent = try #require(report["lines"] as? [NSDictionary])
        #expect(sent.count == 2)
        #expect(sent[0]["atMs"] as? Int == 61_000 && sent[0]["speaker"] as? String == "them" && sent[0]["text"] as? String == "가격표는 제가 보낼게요")
        #expect(sent[1]["speaker"] == nil)
        // The autocomplete commands still send plain text lines under the same key.
        let autocomplete = try encoded(PickyCommandEnvelope(id: "c6", type: .autocompleteQuery, lines: ["a", "b"]))
        #expect(autocomplete["lines"] as? [String] == ["a", "b"])
    }

    // MARK: - Store

    private final class Sent { var commands: [PickyCommandEnvelope] = [] }

    private func makeStore() -> (PickyMeetingStore, Sent) {
        let sent = Sent()
        let store = PickyMeetingStore(environment: .init(send: { sent.commands.append($0) }, log: { _ in }))
        store.apply(PickyMeetingsSnapshot(revision: 1, meetings: [], settings: PickyMeetingSettings(transcriber: "apple")))
        return (store, sent)
    }

    private func nextCommand(_ store: PickyMeetingStore, _ sent: Sent, after count: Int) async throws -> PickyCommandEnvelope {
        for _ in 0..<200 {
            await store.settleForTesting()
            if sent.commands.count > count { return sent.commands[count] }
            await Task.yield()
        }
        throw NothingSent()
    }

    private struct NothingSent: Error {}

    @Test func aSwitchShowsAtOnceKeepsTheOtherValuesAndComesBackWhenTheHostRefuses() async throws {
        let (store, sent) = makeStore()
        store.changeSettings(PickyMeetingSettingsChange(detectCalls: false))
        #expect(store.settings?.detectCalls == false && store.settings?.briefings == true && store.settings?.transcriber == "apple")
        let command = try await nextCommand(store, sent, after: 0)
        #expect(command.type == .setMeetingSettings && command.detectCalls == false && command.briefings == nil)
        #expect(store.handleError(commandID: command.id, code: "meetingInvalid", message: "no"))
        for _ in 0..<100 where store.settings?.detectCalls != true { await Task.yield() }
        #expect(store.settings?.detectCalls == true && store.settingsChangeFailed)
    }

    @Test func autoRecordAsksTheHostAndReturnsTheMeetingItAnswered() async throws {
        let (store, sent) = makeStore()
        let asked = Task { try await store.setAutoRecord("m1", on: true) }
        let command = try await nextCommand(store, sent, after: 0)
        #expect(command.type == .setMeetingAutoRecord && command.meetingId == "m1" && command.on == true)
        let meeting = PickyMeetingSummary(id: "m1", title: "t", source: .planned, status: .planned, autoRecord: true, createdAt: Date(timeIntervalSince1970: 0))
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: command.id, meeting: PickyMeetingDetail(summary: meeting))))
        #expect(try await asked.value.summary.recordsAutomatically)
    }

    // MARK: - Mailbox posts

    private func inboxSnapshotJSON(_ sources: [String]) -> String {
        let items = sources.enumerated().map { index, source in
            """
            {"id":"inbox-\(index)","title":"post \(index)","source":\(source),"state":"new","createdAt":"2026-11-05T01:00:00.000Z",
             "updatedAt":"2026-11-05T01:00:00.000Z","deliveredAt":"2026-11-05T01:00:00.000Z","attachmentCount":0,"updates":0}
            """
        }.joined(separator: ",")
        return """
        {"id":"e2","protocolVersion":"2026-08-25","timestamp":"2026-11-05T01:00:01.000Z","type":"inboxSnapshot","revision":1,"items":[\(items)],
         "usage":{"items":\(sources.count),"maxItems":2000,"attachmentBytes":0,"maxAttachmentBytes":2147483648}}
        """
    }

    @Test func aMeetingPostNamesItsMeeting() throws {
        guard case .inbox(.snapshot(let snapshot)) = try decodeEvent(inboxSnapshotJSON(["{\"kind\":\"meeting\",\"label\":\"가격 회의\",\"meetingId\":\"meeting-1\"}"])) else {
            Issue.record("not a snapshot"); return
        }
        #expect(snapshot.items.first?.source == PickyInboxSource(kind: .meeting, label: "가격 회의", meetingId: "meeting-1"))
    }

    @Test func aPostFromASourceThisAppDoesNotKnowDoesNotBreakTheWholeMailbox() throws {
        guard case .inbox(.snapshot(let snapshot)) = try decodeEvent(inboxSnapshotJSON([
            "{\"kind\":\"main\",\"label\":\"Picky\"}",
            "{\"kind\":\"calendar-bot\",\"label\":\"someone new\"}",
            "{\"kind\":\"cli\",\"label\":\"deploy-bot\"}",
        ])) else { Issue.record("not a snapshot"); return }
        #expect(snapshot.items.map(\.id) == ["inbox-0", "inbox-1", "inbox-2"])
        #expect(snapshot.items.map(\.source.kind) == [.main, .unknown, .cli])
        // It is shown as an ordinary post under the name it gave itself, with nowhere to go back to.
        let unknown = snapshot.items[1].source
        #expect(PickyHubInboxPresentation.sourceLabel(unknown, mainAgentName: "Picky") == "someone new")
        #expect(PickyHubInboxPresentation.openTitleKey(.unknown) == nil)
    }

    @Test func aMeetingPostSaysWhetherItIsTheMeetingsBriefing() {
        let calendar = Calendar(identifier: .gregorian)
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let source = PickyInboxSource(kind: .meeting, label: "가격 회의", meetingId: "m1")
        let brief = PickyInboxItemSummary(id: "brief", title: "가격 회의 브리핑", source: source, state: .new, createdAt: start)
        let oldBrief = PickyInboxItemSummary(id: "old-brief", title: "가격 회의 브리핑", source: source, state: .done, createdAt: start)
        let meeting = PickyMeetingSummary(
            id: "m1", title: "가격 회의", source: .recorded, status: .ready, durationMs: 42 * 60_000,
            event: PickyMeetingCalendarEvent(title: "가격 회의", start: start), briefingItemId: "brief", createdAt: start
        )
        #expect(PickyHubInboxPresentation.meetingPostKind(of: brief, meeting: meeting) == .briefing)
        #expect(PickyHubInboxPresentation.meetingPostKind(of: oldBrief, meeting: meeting) == .other, "the meeting names a newer briefing")
        #expect(PickyHubInboxPresentation.meetingPostKind(of: brief, meeting: nil) == .other, "a deleted meeting's post is still a post")
        let briefingLabel = PickyHubInboxPresentation.meetingSourceLabel(item: brief, meeting: meeting, calendar: calendar)
        #expect(briefingLabel != PickyHubInboxPresentation.sourceLabel(source, mainAgentName: "Picky"), "the briefing names its start time")
        // Any other post, or one without its meeting, falls back to the kind alone.
        #expect(PickyHubInboxPresentation.meetingSourceLabel(item: oldBrief, meeting: meeting) == PickyHubInboxPresentation.sourceLabel(source, mainAgentName: "Picky"))
        #expect(PickyHubInboxPresentation.meetingSourceLabel(item: brief, meeting: nil) == PickyHubInboxPresentation.sourceLabel(source, mainAgentName: "Picky"))
        #expect(PickyHubInboxPresentation.sourceSymbol(.meeting) == "waveform")
        #expect(PickyHubInboxPresentation.openTitleKey(.meeting) == "hub.inbox.open.meeting")
    }

    /// 2026-11-05: a briefing's header read "meeting briefing · 3:22 · today 2:10", two times with nothing to say which was which, and
    /// the briefing of a meeting that had been planned again kept a disabled "open meeting" button with nothing to say why.
    @Test func aBriefingNamesItsStartTimeAndAGoneMeetingSaysANewBriefingWillCome() {
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC")!
        let start = Date(timeIntervalSince1970: 1_800_000_000 + 7 * 3600 + 22 * 60) // 15:22 UTC
        let source = PickyInboxSource(kind: .meeting, label: "가격 회의", meetingId: "m1")
        let brief = PickyInboxItemSummary(id: "brief", title: "가격 회의 브리핑", source: source, state: .new, createdAt: start)
        let meeting = PickyMeetingSummary(
            id: "m1", title: "가격 회의", source: .planned, status: .planned,
            event: PickyMeetingCalendarEvent(title: "가격 회의", start: start), briefingItemId: "brief", createdAt: start)
        func label(_ language: PickyLanguage, locale: String) -> String {
            LocaleManager.shared.withTemporaryChoiceForTesting(language) {
                PickyHubInboxPresentation.meetingSourceLabel(item: brief, meeting: meeting, calendar: utc, locale: Locale(identifier: locale))
                    .replacingOccurrences(of: "\u{202F}", with: " ")
            }
        }
        #expect(label(.korean, locale: "ko_KR") == "회의 브리핑 · 오후 3:22 시작")
        #expect(label(.english, locale: "en_US") == "Meeting briefing · starts 3:22 PM")

        #expect(PickyHubInboxPresentation.offersOpenButton(sourceKind: .meeting, canOpenSource: true))
        #expect(!PickyHubInboxPresentation.offersOpenButton(sourceKind: .meeting, canOpenSource: false))
        #expect(PickyHubInboxPresentation.showsNoNewBriefingNote(sourceKind: .meeting, canOpenSource: false))
        #expect(!PickyHubInboxPresentation.showsNoNewBriefingNote(sourceKind: .meeting, canOpenSource: true))
        // Other posts keep their button (disabled when its target is gone) and never promise a briefing.
        #expect(PickyHubInboxPresentation.offersOpenButton(sourceKind: .pickle, canOpenSource: false))
        #expect(!PickyHubInboxPresentation.showsNoNewBriefingNote(sourceKind: .pickle, canOpenSource: false))
    }

    @Test func aBriefingOffersAutoRecordOnlyBeforeTheMeeting() {
        func post(_ kind: PickyHubInboxPresentation.MeetingPostKind, status: PickyMeetingStatus?) -> PickyHubInboxMeetingPost {
            PickyHubInboxMeetingPost(kind: kind, meetingStatus: status, autoRecord: false, setAutoRecord: { _ in })
        }
        #expect(post(.briefing, status: .planned).offersAutoRecord)
        #expect(!post(.briefing, status: .recording).offersAutoRecord, "it has started; there is nothing to switch on")
        #expect(!post(.briefing, status: nil).offersAutoRecord)
        #expect(!post(.other, status: .planned).offersAutoRecord)
    }

    // MARK: - Hub meetings page

    @Test func aPlannedMeetingsBriefingStateFollowsItsPostInTheMailbox() {
        let planned = PickyMeetingSummary(id: "m1", title: "t", source: .planned, status: .planned, briefingItemId: "brief", createdAt: Date(timeIntervalSince1970: 0))
        #expect(PickyHubMeetingsPresentation.briefingState(of: planned, postState: .scheduled) == .scheduled)
        #expect(PickyHubMeetingsPresentation.briefingState(of: planned, postState: .new) == .arrived)
        #expect(PickyHubMeetingsPresentation.briefingState(of: planned, postState: .done) == .arrived)
        #expect(PickyHubMeetingsPresentation.briefingState(of: planned, postState: nil) == .none, "the post was deleted")
        let withoutBriefing = PickyMeetingSummary(id: "m2", title: "t", source: .planned, status: .planned, createdAt: Date(timeIntervalSince1970: 0))
        #expect(PickyHubMeetingsPresentation.briefingState(of: withoutBriefing, postState: .new) == .none)
        let started = PickyMeetingSummary(id: "m3", title: "t", source: .recorded, status: .recording, briefingItemId: "brief", createdAt: Date(timeIntervalSince1970: 0))
        #expect(PickyHubMeetingsPresentation.briefingState(of: started, postState: .new) == .none, "a briefing is about the meeting before it starts")

        // Being written (a Task takes minutes) wins over the post it will replace; the earlier post can still be opened meanwhile.
        let writing = PickyMeetingBriefingWriting(since: Date(timeIntervalSince1970: 0))
        let rewriting = PickyMeetingSummary(id: "m4", title: "t", source: .planned, status: .planned, briefingItemId: "brief", briefingWriting: writing, createdAt: Date(timeIntervalSince1970: 0))
        #expect(PickyHubMeetingsPresentation.briefingState(of: rewriting, postState: .new) == .writing(hasPost: true))
        let firstWrite = PickyMeetingSummary(id: "m5", title: "t", source: .planned, status: .planned, briefingWriting: writing, createdAt: Date(timeIntervalSince1970: 0))
        #expect(PickyHubMeetingsPresentation.briefingState(of: firstWrite, postState: nil) == .writing(hasPost: false))
        #expect(!PickyHubMeetingsPresentation.BriefingState.writing(hasPost: false).canOpen)
    }

    /// Not written yet, the panel says what will happen: the dock offers it (automatic briefings off, the default), or it arrives by
    /// itself, which the Host does only for a meeting with someone else in it. A failed run with no post asks again.
    @Test func aBriefingNotWrittenYetSaysWhetherItIsOfferedOrWrittenByItself() {
        let guests = PickyMeetingCalendarEvent(title: "t", start: Date(timeIntervalSince1970: 0), attendees: [PickyMeetingAttendee(name: "나", isSelf: true), PickyMeetingAttendee(name: "마야")])
        let alone = PickyMeetingCalendarEvent(title: "t", start: Date(timeIntervalSince1970: 0), attendees: [PickyMeetingAttendee(name: "나", isSelf: true)])
        func meeting(_ event: PickyMeetingCalendarEvent, failed: Bool = false) -> PickyMeetingSummary {
            PickyMeetingSummary(
                id: "m", title: "t", source: .planned, status: .planned, event: event,
                briefingFailure: failed ? PickyMeetingBriefingFailure(at: Date(timeIntervalSince1970: 0), reason: "x") : nil, createdAt: Date(timeIntervalSince1970: 0))
        }
        let asking = PickyMeetingSettings(transcriber: "apple", briefingLeadMinutes: 15)
        let automatic = PickyMeetingSettings(transcriber: "apple", briefingAuto: true, briefingLeadMinutes: 15)
        #expect(PickyHubMeetingsPresentation.briefingState(of: meeting(guests), postState: nil, settings: asking) == .offered(leadMinutes: 15))
        #expect(PickyHubMeetingsPresentation.briefingState(of: meeting(guests), postState: nil, settings: automatic) == .automatic(leadMinutes: 15))
        #expect(PickyHubMeetingsPresentation.briefingState(of: meeting(alone), postState: nil, settings: automatic) == .offered(leadMinutes: 15))
        #expect(PickyHubMeetingsPresentation.briefingState(of: meeting(guests), postState: nil, settings: PickyMeetingSettings(transcriber: "apple", briefings: false)) == .none)
        #expect(PickyHubMeetingsPresentation.briefingState(of: meeting(guests, failed: true), postState: nil, settings: automatic) == .failed)
        // The list row adds a line only for a briefing that exists, is being written, or failed.
        #expect(PickyHubMeetingsPresentation.BriefingState.offered(leadMinutes: 15).labelKey == nil)
        #expect(PickyHubMeetingsPresentation.BriefingState.failed.labelKey != nil)
        #expect(PickyHubMeetingsPresentation.BriefingState.offered(leadMinutes: 15).canPrepare)
        #expect(!PickyHubMeetingsPresentation.BriefingState.arrived.canPrepare)
    }

    @Test func theBriefingLeadMenuListsTheHostsValueEvenWhenItIsNotAPreset() {
        #expect(PickyHubMeetingAutomationPresentation.leadOptions(current: 10) == [5, 10, 15, 30, 60])
        #expect(PickyHubMeetingAutomationPresentation.leadOptions(current: 20) == [5, 10, 15, 20, 30, 60])
    }
}
