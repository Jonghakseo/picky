import SwiftUI

/// Shared geometry for every HUD notice: toasts and corner cards
/// (`PickyHUDNotice.swift`). See design/COMPONENTS.md, "HUD notice".
enum PickyHUDNoticeMetrics {
    static let horizontalInset: CGFloat = 10
    /// Vertical inset of a one-row toast.
    static let toastVerticalInset = DS.Spacing.space2
    /// Vertical inset of a card, one point taller for its stacked button row.
    static let statusVerticalInset: CGFloat = 9
    static let cornerRadius: CGFloat = 15
    static let shadowOpacity: Double = 0.18
    static let shadowRadius: CGFloat = 12
    static let shadowYOffset: CGFloat = 8

    static let iconSize: CGFloat = 22
    static let iconTextGap: CGFloat = 9
    static let iconBackgroundOpacity: Double = 0.15
    /// Leading inset that lines card content and buttons up with the text column.
    static var textColumnLeading: CGFloat { iconSize + iconTextGap }
    static let headlineLineSpacing: CGFloat = 2

    /// Width of a corner card's content (daemon health, alarm, Chrome allow).
    static let cardContentWidth: CGFloat = 272
    static let cardButtonMinHeight: CGFloat = 24

    /// Capsule beside a card title ("+N" alarms waiting, Chrome countdown),
    /// around a 10.5pt rounded label. No `DS.Spacing` step matches (the
    /// smallest, `space1`, is 4pt); a 1pt vertical inset keeps the capsule
    /// within the title's line height.
    static let countBadgeHorizontalInset: CGFloat = 5
    static let countBadgeVerticalInset: CGFloat = 1
    /// Drops the badge onto the title's first line beside the 22pt icon.
    static let badgeTopInset: CGFloat = 3
}
