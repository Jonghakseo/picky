//
//  PickyMeetingAsk.swift
//  Picky
//
//  "이 회의에 물어보기": a question about one meeting, asked from the Hub's notes tab or the finished meeting's card. It goes to
//  the main agent as typed text. The context packet has no field for a meeting (agentd owns that contract), so the question
//  names the meeting and its id, and the agent reads the meeting itself with `picky meeting-show`. The conversation shows a
//  shorter line: the meeting's title and the question, without the id.
//

import Foundation

enum PickyMeetingAsk {
    /// The conversation's bubble is limited to this many characters (`PickyContextPacket.displayTranscript`).
    static let displayLimit = 200

    /// What the main agent reads: "회의 <title>(<id>)에 대해: <question>".
    static func transcript(question: String, meetingTitle: String, meetingID: String) -> String {
        L10n.t("meeting.ask.prompt", meetingTitle as NSString, meetingID as NSString, question as NSString)
    }

    /// What the conversation shows as the user's line: the meeting's title and the question, kept short.
    static func displayLine(question: String, meetingTitle: String) -> String {
        let line = L10n.t("meeting.ask.display", meetingTitle as NSString, question as NSString)
        guard line.count > displayLimit else { return line }
        return String(line.prefix(displayLimit - 1)) + "…"
    }

    /// A neutral context packet: the user's words and the meeting they ask about, nothing captured from the screen.
    static func submission(question: String, meetingTitle: String, meetingID: String, now: Date = Date()) -> PickyAgentSubmission {
        let text = question.trimmingCharacters(in: .whitespacesAndNewlines)
        let transcript = transcript(question: text, meetingTitle: meetingTitle, meetingID: meetingID)
        let context = PickyContextPacket(
            id: "context-\(UUID().uuidString)",
            source: "text",
            capturedAt: now,
            transcript: transcript,
            selectedText: nil,
            cwd: nil,
            activeApp: nil,
            activeWindow: nil,
            browser: nil,
            screenshots: [],
            warnings: [],
            displayTranscript: displayLine(question: text, meetingTitle: meetingTitle)
        )
        return PickyAgentSubmission(transcript: transcript, context: context)
    }
}
