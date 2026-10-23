import SwiftUI

/// Shared compact chrome for edge toasts and persistent daemon notices.
/// These component values preserve the archive-undo toast geometry; the taller
/// daemon notice adds one point of vertical inset for its stacked action row.
/// See design/COMPONENTS.md, "HUD toast".
enum PickyHUDNoticeMetrics {
    static let horizontalInset: CGFloat = 10
    static let toastVerticalInset = DS.Spacing.space2
    static let statusVerticalInset: CGFloat = 9
    static let cornerRadius: CGFloat = 15
    static let shadowOpacity: Double = 0.18
    static let shadowRadius: CGFloat = 12
    static let shadowYOffset: CGFloat = 8
    /// "+N" capsule for alarms waiting behind the shown one, around a 10pt
    /// rounded count. These keep the shipped capsule; no `DS.Spacing` step
    /// matches (the smallest, `space1`, is 4pt), and a 1pt vertical inset keeps
    /// the capsule within the status row's text height.
    static let countBadgeHorizontalInset: CGFloat = 5
    static let countBadgeVerticalInset: CGFloat = 1
}
