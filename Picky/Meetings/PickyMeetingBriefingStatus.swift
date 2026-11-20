//
//  PickyMeetingBriefingStatus.swift
//  Picky
//
//  Where a planned meeting's briefing stands, for the dock row and the meeting card. Since 2026-11-20 a briefing is written by itself
//  only when the user turned on automatic briefings (`PickyMeetingSettings.briefingAuto`, off by default); otherwise it is offered,
//  and "브리핑 준비" asks the Host for it (`PickyMeetingStore.prepareBriefing`).
//

import Foundation

enum PickyMeetingBriefingStatus: Equatable, Hashable {
    /// No briefing to show or offer: briefings are off, the settings have not arrived, or one is written by itself later.
    case off
    /// Nothing written, and nothing will be unless the user asks.
    case offered
    case preparing
    /// A post exists (scheduled or arrived); the row and the card open it.
    case ready
    /// The last run failed and there is no post: the user can ask again.
    case failed

    /// `settings` nil (not arrived yet) only holds back the offer; a briefing that exists or is being written still shows.
    static func of(_ meeting: PickyMeetingSummary, settings: PickyMeetingSettings?) -> PickyMeetingBriefingStatus {
        guard meeting.status == .planned, settings?.briefings != false else { return .off }
        if meeting.briefingWriting != nil { return .preparing }
        if meeting.briefingItemId != nil { return .ready }
        if meeting.briefingFailure != nil { return .failed }
        return settings?.briefingAuto == false ? .offered : .off
    }

    /// "브리핑 준비" or "다시 준비" is the answer this state asks for.
    var canPrepare: Bool { self == .offered || self == .failed }
}
