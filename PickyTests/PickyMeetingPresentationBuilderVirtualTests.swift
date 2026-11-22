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
        startedAt: Date? = nil
    ) -> PickyMeetingSummary {
        PickyMeetingSummary(
            id: "v1", title: "가격 인상 가설 검증", source: .virtual, status: status, startedAt: startedAt, durationMs: durationMs,
            transcriber: PickyMeetingTranscriber.virtual,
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
        #expect(talk.materialsReading == 1 && talk.replyFailed)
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
}
