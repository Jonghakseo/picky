//
//  PickyMeetingAsk.swift
//  Picky
//
//  "이 회의에 물어보기": a question about one meeting, asked from the Hub's notes tab or the finished meeting's card. It goes to
//  the main agent as the user's words alone. The context packet names the meeting (`meeting`): agentd tells the agent to read
//  it with `picky meeting-show`, and the conversation draws the meeting's title as a line under the bubble.
//

import Foundation

enum PickyMeetingAsk {
    /// A neutral context packet: the user's words and the meeting they ask about, nothing captured from the screen.
    static func submission(question: String, meetingTitle: String, meetingID: String, now: Date = Date()) -> PickyAgentSubmission {
        let text = question.trimmingCharacters(in: .whitespacesAndNewlines)
        let context = PickyContextPacket(
            id: "context-\(UUID().uuidString)",
            source: "text",
            capturedAt: now,
            transcript: text,
            selectedText: nil,
            cwd: nil,
            activeApp: nil,
            activeWindow: nil,
            browser: nil,
            screenshots: [],
            warnings: [],
            meeting: PickyMeetingReference(id: meetingID, title: meetingTitle)
        )
        return PickyAgentSubmission(transcript: text, context: context)
    }
}
