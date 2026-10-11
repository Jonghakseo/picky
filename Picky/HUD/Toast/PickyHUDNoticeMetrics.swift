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
}
