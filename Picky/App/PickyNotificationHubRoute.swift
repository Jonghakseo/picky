//
//  PickyNotificationHubRoute.swift
//  Picky
//
//  Which Hub page a clicked macOS banner opens: an inbox arrival its item, finished meeting notes their meeting, and a
//  device asking to pair the remote access page where the request waits for Connect. Session banners are routed
//  elsewhere (`PickyAppActivationRouter`).
//

import Foundation

nonisolated enum PickyNotificationHubRoute {
    static func deepLink(forIdentifier identifier: String) -> PickyDeepLink? {
        if let itemID = PickyInboxArrivalBanner.itemID(fromIdentifier: identifier) {
            return PickyDeepLink(tab: .hub(.inbox), inboxItemID: itemID)
        }
        if let meetingID = PickyMeetingNotesBanner.meetingID(fromIdentifier: identifier) {
            return PickyDeepLink(tab: .hub(.meetings), meeting: PickyMeetingLinkTarget(meetingID: meetingID, atMs: nil))
        }
        if identifier == PickyRemotePairingAttention.bannerIdentifier {
            return PickyDeepLink(tab: .hub(.remote))
        }
        return nil
    }
}
