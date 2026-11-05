//
//  PickyMeetingReferenceView.swift
//  Picky
//

import SwiftUI

/// The meeting a user message asked about, as a reference line under the bubble: a waveform, the Hub's mark for meetings,
/// and the meeting's title. A click opens the meeting page with that meeting selected, the way `picky://meeting/<id>` does.
struct PickyMeetingReferenceView: View {
    let reference: PickyMeetingReference
    var style: PickyMessageReferenceLineView.Style = .hud
    var topSpacing: CGFloat = 0
    var onOpen: (String) -> Void = { id in
        if let url = PickyDeepLink.meetingURL(id: id) { PickyDeepLinkDispatcher.shared.handle(url) }
    }

    var body: some View {
        PickyMessageReferenceLineView(
            systemImage: "waveform",
            title: reference.title,
            help: L10n.t("hud.meetingReference.open"),
            accessibilityLabel: L10n.t("hud.meetingReference.accessibilityLabel", reference.title),
            style: style,
            topSpacing: topSpacing,
            onOpen: { onOpen(reference.id) }
        )
    }
}
