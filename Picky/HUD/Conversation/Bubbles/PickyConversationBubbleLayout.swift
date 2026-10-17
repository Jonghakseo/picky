//
//  PickyConversationBubbleLayout.swift
//  Picky
//
//  Shared width policy for conversation bubbles.
//

import CoreGraphics
import SwiftUI

enum PickyConversationBubbleLayout {
    enum BubbleSide {
        case agent
        case user
    }

    static let bubbleRadius: CGFloat = DS.CornerRadius.extraLarge
    static let bubbleAnchorRadius: CGFloat = 4
    static let defaultMaxWidthFraction: CGFloat = 0.96
    /// A 720pt cap keeps 13pt prose near a 90–100 character measure on wide
    /// cards. Code blocks and tables preserve overflow inside their dedicated
    /// renderers, so they do not need to widen the surrounding bubble.
    static let narrativeMaxWidth: CGFloat = 720
    static let oppositeSideReserve: CGFloat = 16
    static let horizontalStackSpacing: CGFloat = 0
    /// Bubble caps snap down to this grid. Markdown measurement is cached per
    /// exact width, so an unquantized cap makes every pixel of a card-resize
    /// drag re-measure every bubble in the card. Snapping keeps the cache warm
    /// for a whole grid step; the bubble still hugs its content, so the only
    /// visible effect is that re-wrapping happens in 8pt increments.
    static let widthQuantum: CGFloat = 8

    static func bubbleShape(side: BubbleSide) -> UnevenRoundedRectangle {
        switch side {
        case .agent:
            UnevenRoundedRectangle(
                topLeadingRadius: bubbleRadius,
                bottomLeadingRadius: bubbleAnchorRadius,
                bottomTrailingRadius: bubbleRadius,
                topTrailingRadius: bubbleRadius,
                style: .continuous
            )
        case .user:
            UnevenRoundedRectangle(
                topLeadingRadius: bubbleRadius,
                bottomLeadingRadius: bubbleRadius,
                bottomTrailingRadius: bubbleAnchorRadius,
                topTrailingRadius: bubbleRadius,
                style: .continuous
            )
        }
    }

    static func contentWidth(forDetailWidth detailWidth: CGFloat) -> CGFloat {
        PickyHUDDockLayout.detailContentWidth(for: detailWidth)
    }

    static func maxBubbleWidth(
        forDetailWidth detailWidth: CGFloat,
        fraction: CGFloat = defaultMaxWidthFraction,
        oppositeSideReserve: CGFloat = oppositeSideReserve
    ) -> CGFloat {
        let contentWidth = contentWidth(forDetailWidth: detailWidth)
        let fractionalWidth = contentWidth * max(0, fraction)
        let reserveWidth = max(0, oppositeSideReserve + horizontalStackSpacing)
        let widthAfterReserve = max(0, contentWidth - reserveWidth)
        let relativeWidth = max(0, min(fractionalWidth, widthAfterReserve))
        return quantized(min(relativeWidth, narrativeMaxWidth))
    }

    /// LLM replies carry most of the reading in a card, so they skip the relative
    /// fraction and the opposite-side reserve and use the whole content column.
    /// The surface still keeps its own hover-time strip, and the user bubble's
    /// leading reserve keeps the two sides distinguishable.
    static func agentMaxBubbleWidth(forDetailWidth detailWidth: CGFloat) -> CGFloat {
        maxBubbleWidth(forDetailWidth: detailWidth, fraction: 1, oppositeSideReserve: 0)
    }

    /// Snaps down so a quantized cap never exceeds the width the caller offered.
    static func quantized(_ width: CGFloat, quantum: CGFloat = widthQuantum) -> CGFloat {
        guard quantum > 0, width > quantum else { return width }
        return (width / quantum).rounded(.down) * quantum
    }
}
