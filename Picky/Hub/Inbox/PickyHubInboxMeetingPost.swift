//
//  PickyHubInboxMeetingPost.swift
//  Picky
//
//  What the inbox page adds to a post that came from a meeting. Meetings post only their briefing (the notes stay with the
//  meeting, 67791fec3); the body stays the Host's markdown, which the CLI and the phone read as is, and here a briefing
//  offers the auto-record switch. Layout and wording follow the approved mockup
//  (build/render-gallery/meeting-final-src/MeetingFinalMockup.swift, scene 08).
//

import SwiftUI

/// The meeting side of a post and the choice its button makes. Built by the page from `PickyMeetingStore`, so every change
/// the Host makes to a meeting reaches the open post.
struct PickyHubInboxMeetingPost {
    var kind: PickyHubInboxPresentation.MeetingPostKind
    /// Nil when the meeting is not in the Host's list (deleted, or the first snapshot has not arrived).
    var meetingStatus: PickyMeetingStatus?
    var autoRecord: Bool
    var setAutoRecord: (Bool) -> Void
    /// The meeting's event is an occurrence of a recurring event.
    var repeats = false
    /// Asks whether to stop planning this recurring event as a meeting, and does it.
    var excludeSeries: () -> Void = {}

    /// A briefing offers its auto-record switch only while the meeting has not started.
    var offersAutoRecord: Bool { kind == .briefing && meetingStatus == .planned }
    /// A briefing of a recurring event offers the way out of every later one, while its meeting is still only planned.
    var offersSeriesExclusion: Bool { kind == .briefing && meetingStatus == .planned && repeats }
}
