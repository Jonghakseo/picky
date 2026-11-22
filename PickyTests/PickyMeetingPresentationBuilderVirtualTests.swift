//
//  PickyMeetingPresentationBuilderVirtualTests.swift
//  PickyTests
//
//  What the dock row and the meeting card show for a virtual meeting, from the Host's summary and the conversation engine's live
//  state: whose turn it is, the other side's last words, the end of the talk read as "정리하는 중", the conversation lines of a
//  continued meeting, and the done card's persona, length, and feedback.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMeetingPresentationBuilderVirtualTests {
    private typealias Builder = PickyMeetingPresentationBuilder
    private let now = Date(timeIntervalSince1970: 10_000)

    private func virtual(
        _ status: PickyMeetingStatus, mode: PickyMeetingTalkMode = .handsFree, bySilence: Bool = false, durationMs: Int? = nil,
        startedAt: Date? = nil, hasNotes: Bool? = nil
    ) -> PickyMeetingSummary {
        PickyMeetingSummary(
            id: "v1", title: "가격 인상 가설 검증", source: .virtual, status: status, startedAt: startedAt, durationMs: durationMs,
            transcriber: PickyMeetingTranscriber.virtual, notesUnread: false, hasNotes: hasNotes,
            virtual: PickyMeetingVirtual(personaName: "악마의 대변인", mode: mode, pausedBySilence: bySilence),
            createdAt: Date(timeIntervalSince1970: 0), updatedAt: Date(timeIntervalSince1970: 100))
    }

    private func line(_ id: Int, _ speaker: PickyConversationSpeaker, _ text: String, final: Bool = true) -> PickyConversationLine {
        PickyConversationLine(id: id, speaker: speaker, name: speaker == .persona ? "악마의 대변인" : "", text: text, isFinal: final, turn: 1)
    }

    private func phase(_ meeting: PickyMeetingSummary, _ conversation: PickyMeetingConversationSnapshot? = nil) -> PickyHUDDockMeetingPhase? {
        Builder.dockPhase(for: .init(meeting: meeting, kind: .meeting), live: nil, conversation: conversation, now: now)
    }

    // MARK: - Dock

    @Test func theRowFollowsTheEnginesFloorAndShowsWhatTheOtherSideIsSaying() {
        let speaking = PickyMeetingConversationSnapshot(
            lines: [line(0, .me, "20% 올리면요?"), line(1, .persona, "이탈이 늘 수 있어요.")], floor: .speaking, elapsed: 61.8, failure: nil)
        #expect(phase(virtual(.recording), speaking) == .conversation(elapsed: 61, mode: .handsFree, floor: .speaking, spokenWords: "이탈이 늘 수 있어요."))
        let thinking = PickyMeetingConversationSnapshot(lines: speaking.lines, floor: .thinking, elapsed: 70, failure: nil)
        #expect(phase(virtual(.recording), thinking) == .conversation(elapsed: 70, mode: .handsFree, floor: .thinking, spokenWords: nil))
    }

    @Test func theHostsPauseWinsAndARowWithoutTheEngineWaitsForTheUser() {
        let listening = PickyMeetingConversationSnapshot(lines: [], floor: .listening, elapsed: 30, failure: nil)
        #expect(phase(virtual(.paused, bySilence: true), listening) == .conversation(elapsed: 30, mode: .handsFree, floor: .paused(bySilence: true), spokenWords: nil))
        // Another run of the app talks, or the engine has not started yet: push to talk waits for the key.
        let started = now.addingTimeInterval(-90)
        #expect(phase(virtual(.recording, mode: .pushToTalk, startedAt: started)) == .conversation(elapsed: 90, mode: .pushToTalk, floor: .waitingForKey, spokenWords: nil))
    }

    @Test func fromTheEndOfTheTalkUntilTheNotesTheRowSaysItIsSummarizing() {
        // The Host stays `transcribing` while it waits for the recording's files; nothing is transcribed.
        #expect(phase(virtual(.transcribing)) == .summarizing)
        #expect(phase(virtual(.summarizing)) == .summarizing)
        #expect(phase(virtual(.ready)) == .ready(actionCount: 0))
    }

    /// The Host records the conversation while this app's engine is still getting ready (the first hands-free talk downloads speech
    /// recognition): the row says so instead of "듣는 중", and the card does not show what the engine kept from the last talk.
    @Test func aConversationTheEngineIsStillGettingReadyForSaysSo() throws {
        let stale = PickyMeetingConversationSnapshot(
            lines: [line(0, .persona, "지난 대화의 마지막 말")], floor: .off, elapsed: 0, failure: .replyFailed(reason: nil))
        for mode: PickyMeetingTalkMode in [.handsFree, .pushToTalk] {
            #expect(phase(virtual(.recording, mode: mode), stale)
                == .conversation(elapsed: 0, mode: mode == .handsFree ? .handsFree : .pushToTalk, floor: .preparing, spokenWords: nil))
        }
        let card = try #require(Builder.card(
            for: virtual(.recording), detail: nil, live: nil, groqFinishedMilliseconds: nil, pickleTitle: { _ in nil },
            conversation: stale, now: now))
        guard case .conversation(let talk) = card.phase else { Issue.record("not a conversation card"); return }
        #expect(talk.floor == .preparing && talk.lines.isEmpty && talk.failure == nil)
        // The Host's pause still wins, and an engine that runs follows its own floor.
        #expect(phase(virtual(.paused), stale) == .conversation(elapsed: 0, mode: .handsFree, floor: .paused(bySilence: false), spokenWords: nil))
        let running = PickyMeetingConversationSnapshot(lines: [], floor: .listening, elapsed: 3, failure: nil)
        #expect(phase(virtual(.recording), running) == .conversation(elapsed: 3, mode: .handsFree, floor: .listening, spokenWords: nil))
    }

    @Test func aFailedConversationsRowSaysTheConversationCouldNotBeFinished() {
        #expect(phase(virtual(.failed)) == .conversationFailed)
    }

    @Test func theNextMeetingsTimeDoesNotAskAboutAVirtualMeeting() {
        let event = PickyMeetingCalendarEvent(title: "Next", start: now.addingTimeInterval(30))
        let planned = PickyMeetingSummary(id: "next", title: "Next", source: .planned, status: .planned, event: event, createdAt: Date(timeIntervalSince1970: 0))
        let choice = Builder.dockChoice(meetings: [virtual(.recording), planned], observed: [], openedFailures: [], handoverDeclined: [], now: now)
        #expect(choice?.meeting.id == "v1" && choice?.kind == .meeting)
    }

    // MARK: - Card

    @Test func aContinuedConversationsCardShowsTheEarlierTranscriptThenTheLiveLines() throws {
        let earlier = Builder.conversationLines([
            PickyMeetingSegment(startMs: 0, endMs: 2_000, voice: PickyMeetingPersonaLimits.personaVoice, text: "근거가 뭔가요?"),
            PickyMeetingSegment(startMs: 3_000, endMs: 5_000, speaker: .me, text: "인터뷰 열 건이요."),
        ])
        let conversation = PickyMeetingConversationSnapshot(
            lines: [line(0, .me, "다시 이어서요", final: false)], floor: .listening, elapsed: 400, failure: .replyFailed(reason: nil), earlierLines: earlier)
        let detail = PickyMeetingDetail(summary: virtual(.recording), materials: [
            PickyMeetingMaterial(id: "a", origin: .added, url: "https://example.com", title: "덱", state: .reading),
            PickyMeetingMaterial(id: "b", origin: .context, url: "https://example.com/b", title: "공고", state: .read),
        ])
        let card = try #require(Builder.card(
            for: virtual(.recording), detail: detail, live: nil, groqFinishedMilliseconds: nil, pickleTitle: { _ in nil },
            conversation: conversation, now: now))
        guard case .conversation(let talk) = card.phase else { Issue.record("not a conversation card"); return }
        #expect(talk.lines.map(\.text) == ["근거가 뭔가요?", "인터뷰 열 건이요.", "다시 이어서요"])
        #expect(talk.lines.map(\.speaker) == [.them, .me, .me])
        #expect(talk.lines.last?.isFinal == false)
        #expect(talk.personaName == "악마의 대변인" && talk.mode == .handsFree && talk.floor == .listening)
        #expect(talk.materialsReading == 1 && talk.failure == .reply)
        #expect(card.elapsed == 400)
    }

    @Test func aFinishedConversationsCardNamesThePersonaTheLengthAndTheFeedback() throws {
        let summary = virtual(.ready, durationMs: 1_085_000)
        let notes = PickyMeetingNotes(summary: "반대 입장에서 따져 봤어요.", decisions: [], feedback: "- 버틴 논점: 연동", runId: "r", createdAt: now)
        let card = try #require(Builder.card(
            for: summary, detail: PickyMeetingDetail(summary: summary, notes: notes), live: nil, groqFinishedMilliseconds: nil,
            pickleTitle: { _ in nil }, now: now))
        guard case .done(let done) = card.phase else { Issue.record("not a done card"); return }
        #expect(done.virtual == PickyMeetingCardVirtualDone(personaName: "악마의 대변인", minutes: 18, feedbackMarkdown: "- 버틴 논점: 연동"))
    }

    @Test func aConversationThatEndedIsSummarizedWithoutATranscriptionStep() throws {
        let card = try #require(Builder.card(
            for: virtual(.transcribing, durationMs: 600_000), detail: nil, live: nil, groqFinishedMilliseconds: nil, pickleTitle: { _ in nil }, now: now))
        guard case .summarizing(let progress) = card.phase else { Issue.record("not summarizing"); return }
        let steps = PickyMeetingCardPolicy.steps(for: progress)
        #expect(steps.count == 2 && steps.last?.state == .running)
        #expect(steps.last?.title == PickyMeetingCopy("meeting.card.step.summarize.running"))
    }

    /// The Host keeps a continued conversation's earlier notes and their read state until the new ones are written: the dock reads the
    /// meetings it saw talking again as notes on their way, then as notes to read.
    @Test func aContinuedConversationIsSummarizedAndReadyInTheDockLikeItsFirstNotes() {
        func choose(_ meeting: PickyMeetingSummary, observed: inout Set<String>, continued: inout Set<String>) -> Builder.DockChoice? {
            observed = Builder.observedMeetings(observed, after: [meeting])
            continued = Builder.continuedConversations(continued, after: [meeting])
            return Builder.dockChoice(
                meetings: [meeting], observed: observed, openedFailures: [], handoverDeclined: [], continuedConversations: continued, now: now)
        }
        var observed: Set<String> = []
        var continued: Set<String> = []
        #expect(choose(virtual(.ready, hasNotes: true), observed: &observed, continued: &continued) == nil)
        #expect(choose(virtual(.recording, hasNotes: true), observed: &observed, continued: &continued)?.meeting.status == .recording)

        let summarizing = choose(virtual(.summarizing, hasNotes: true), observed: &observed, continued: &continued)
        #expect(summarizing.flatMap { phase($0.meeting) } == .summarizing)
        let ready = choose(virtual(.ready, hasNotes: true), observed: &observed, continued: &continued)
        #expect(ready.flatMap { phase($0.meeting) } == .ready(actionCount: 0))

        // Notes written again from the Hub for a conversation that did not talk in this run stay out of the dock.
        var fresh: Set<String> = []
        var none: Set<String> = []
        #expect(choose(virtual(.summarizing, hasNotes: true), observed: &fresh, continued: &none) == nil)
    }

    /// An answer that came but could not be spoken is not "no answer came back": the status line says the voice failed.
    @Test func theStatusLineSaysWhetherTheAnswerOrItsVoiceFailed() throws {
        func status(_ failure: PickyConversationFailure) throws -> PickyVirtualMeetingStatus {
            let conversation = PickyMeetingConversationSnapshot(lines: [], floor: .listening, elapsed: 10, failure: failure)
            let card = try #require(Builder.card(
                for: virtual(.recording), detail: nil, live: nil, groqFinishedMilliseconds: nil, pickleTitle: { _ in nil },
                conversation: conversation, now: now))
            guard case .conversation(let talk) = card.phase else { throw CardError.notAConversation }
            return PickyVirtualMeetingPolicy.status(talk)
        }
        #expect(try status(.replyFailed(reason: "timeout")).copy.key == "meeting.virtual.failure.reply")
        #expect(try status(.voiceFailed).copy.key == "meeting.virtual.failure.voice")
        #expect(try status(.listeningFailed("x")).copy.key == "meeting.virtual.status.listening")
    }

    private enum CardError: Error { case notAConversation }

    /// A conversation the user ended without a word has no notes: the done card says so instead of an empty body.
    @Test func aConversationWithoutNotesSaysSoOnItsDoneCard() throws {
        let summary = virtual(.ready, durationMs: 60_000)
        let card = try #require(Builder.card(
            for: summary, detail: PickyMeetingDetail(summary: summary), live: nil, groqFinishedMilliseconds: nil, pickleTitle: { _ in nil }, now: now))
        guard case .done(let done) = card.phase else { Issue.record("not a done card"); return }
        #expect(done.virtual?.hasNotes == false)
    }
}
