//
//  PickyInboxItemReferenceView.swift
//  Picky
//
//  The inbox item a user message was written about, as a reference line under the bubble: an envelope and the item's
//  title. A click opens the inbox page with that item selected, the way `picky://reminder/<id>` does.
//

import SwiftUI

struct PickyInboxItemReferenceView: View {
    let reference: PickyInboxItemReference
    var style: PickyMessageReferenceLineView.Style = .hud
    var topSpacing: CGFloat = 0
    var onOpen: (String) -> Void = { id in
        if let url = PickyDeepLink.inboxItemURL(id: id) { PickyDeepLinkDispatcher.shared.handle(url) }
    }

    var body: some View {
        PickyMessageReferenceLineView(
            systemImage: PickyHubPage.inbox.systemImage,
            title: reference.title,
            help: L10n.t("hud.inboxReference.open"),
            accessibilityLabel: L10n.t("hud.inboxReference.accessibilityLabel", reference.title),
            style: style,
            topSpacing: topSpacing,
            onOpen: { onOpen(reference.id) }
        )
    }
}
