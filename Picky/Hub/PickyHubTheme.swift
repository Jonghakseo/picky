//
//  PickyHubTheme.swift
//  Picky
//
//  Hub-only semantic tokens. See docs/hub-component-rules.md for the shared
//  component contract. Do not use these to restyle Pickle HUD or overlays.
//

import AppKit
import Combine
import SwiftUI

enum PickyHubTheme {
    enum Colors {
        // Themable, like `DS.Colors`: these read the live theme (`PickyThemeStore`), and the values the Hub
        // draws without a theme are the `hub.*` rows of `PickyColorToken.definitions`.
        /// Action Blue for CTA fills, links, and selection. Mockup `--blue`.
        static var action: Color { .themed(.hubAction) }
        static var actionHover: Color { .themed(.hubActionHover) }
        /// Very light tint used behind hovered outline buttons and links.
        static var actionTint: Color { .themed(.hubActionTint) }
        /// Tint of a theme's template image for the wordmark and the dashboard symbol. Picky's own logo
        /// is drawn in its own colors and ignores it.
        static var brand: Color { .themed(.hubBrand) }

        /// Window canvas. Mockup `--white`.
        static var canvas: Color { .themed(.hubCanvas) }
        /// Sidebar and card fill. Mockup `--cool-gray`.
        static var surface: Color { .themed(.hubSurface) }
        /// Active/hovered navigation row fill.
        static var navHighlight: Color { .themed(.hubNavHighlight) }
        /// Elevated surface inside modals.
        static var modal: Color { .themed(.hubModal) }
        static var modalBackdrop: Color { .themed(.hubModalBackdrop) }

        static var border: Color { .themed(.hubBorder) }
        static var borderSoft: Color { .themed(.hubBorderSoft) }

        /// Mockup `--ink`.
        static var textPrimary: Color { .themed(.hubTextPrimary) }
        /// Long-form prose in Hub documents, a step softer than `textPrimary` so bold and headings stand out.
        static var textBody: Color { .themed(.hubTextBody) }
        static var textSecondary: Color { .themed(.hubTextSecondary) }
        static var textTertiary: Color { .themed(.hubTextTertiary) }
        /// Placeholder thumbnails and disabled fills. Mockup `--muted`.
        static var muted: Color { .themed(.hubMuted) }
        static var textOnAction: Color { .themed(.hubTextOnAction) }

        static var success: Color { .themed(.hubSuccess) }
        static var successBackground: Color { .themed(.hubSuccessBackground) }
        /// Foreground-grade semantic red keeps destructive settings readable in light appearance. The Hub's
        /// own color since 2026-11: it drew the dock's `destructiveText` before, which tied the two windows.
        static var danger: Color { .themed(.hubDanger) }
        static var dangerTint: Color { .themed(.hubDangerTint) }
        static var warning: Color { .themed(.hubWarning) }
        /// Code blocks and inline code in Hub documents.
        static var codeText: Color { .themed(.hubCodeText) }

        /// Neutral pill used for installed badges and neutral status chips.
        static var badgeText: Color { .themed(.hubBadgeText) }
        /// Chart bar track.
        static var barTrack: Color { .themed(.hubBarTrack) }

        // Parts with a color of their own. Each draws the general Hub color above until a theme sets it.
        static var sidebarBackground: Color { .themed(.hubSidebarBackground) }
        static var cardBackground: Color { .themed(.hubCardBackground) }
        static var link: Color { .themed(.hubLink) }
        static var buttonBackground: Color { .themed(.hubButtonBackground) }
    }

    enum Typography {
        /// Section title (20pt semibold, -1 tracking).
        static let sectionTitle: CGFloat = 20
        static let pageTitle: CGFloat = 24
        static let cardTitle: CGFloat = 18
        static let greetingTitle: CGFloat = 18
        static let modalTitle: CGFloat = 20
        static let body: CGFloat = 14
        static let bodySmall: CGFloat = 13
        static let caption: CGFloat = 12
        static let nav: CGFloat = 13
        /// An SF Symbol that is a button by itself: a toolbar button, a `...` menu.
        static let glyphButton: CGFloat = 12
        /// An SF Symbol beside body-small text.
        static let glyph: CGFloat = 11
        /// An SF Symbol beside a caption.
        static let glyphSmall: CGFloat = 10
        /// A mark that only points at something: a disclosure chevron, a remove x.
        static let glyphMark: CGFloat = 9
    }

    enum Spacing {
        static let related = DS.Spacing.space2
        static let field = DS.Spacing.space4
        static let group = DS.Spacing.space6
        static let cardInset = DS.Spacing.space5
        static let rowHorizontal = DS.Spacing.space4
        static let rowVertical = DS.Spacing.space3
    }

    /// Rows grouped on a `surface` fill with the control radius inside a detail pane: a meeting's info and planned panels, its
    /// materials, and the banners above them. Every row of a panel uses the same insets, so rows of text, switches, and buttons
    /// line up whichever panel they are in.
    enum Panel {
        static let inset = DS.Spacing.space3
        static let rowVertical = DS.Spacing.space2
    }

    enum Control {
        static let minimumHeight = DS.Spacing.space8
        static let horizontalInset = DS.Spacing.space3
        static let maximumFieldWidth: CGFloat = 320
        /// Disabled controls and text fields fade to the same level.
        static let disabledOpacity: Double = 0.55
    }

    enum Layout {
        static let sidebarWidth: CGFloat = 190
        static let minimumWindowSize = CGSize(width: 760, height: 560)
        /// Tall enough that the sidebar shows all thirteen rows above its footer without scrolling.
        static let defaultWindowSize = CGSize(width: 1020, height: 760)
        /// Main column measure. Content is centered and never wider than this.
        static let contentMaxWidth: CGFloat = 780
        /// Measure of a long markdown text in a wide pane (an inbox item's body): about forty Hangul
        /// syllables at the 14 pt reading body, close to the conversation's 560 pt column.
        static let readingMaxWidth: CGFloat = 600
        /// Long statistics tables scroll locally so offscreen interactive cells
        /// are not all mounted in the Hub's window responder tree.
        static let tableViewportMaxHeight: CGFloat = 480
        static let contentHorizontalPadding: CGFloat = 30
        static let contentTopPadding: CGFloat = 32
        static let contentBottomPadding: CGFloat = 60
        static let sectionSpacing = DS.Spacing.space8
        static let sectionHeadingBottom = Spacing.field
        /// Card grid breakpoints measured against the main column width.
        static let threeColumnMinWidth: CGFloat = 640
        static let twoColumnMinWidth: CGFloat = 460
        static let cardMinWidth: CGFloat = 280
        static let cardGap = Spacing.field
        static let navRowMinHeight: CGFloat = 36
    }

    enum Radius {
        static let card: CGFloat = 12
        static let cardCompact: CGFloat = 10
        static let nav: CGFloat = 9
        static let control: CGFloat = 8
        static let modal: CGFloat = 16
        static let pill: CGFloat = 999
        static let window: CGFloat = 18
    }

    enum Shadow {
        static let subtleColor = Color(hex: "#191B26").opacity(0.045)
        static let subtleRadius: CGFloat = 12
        static let subtleY: CGFloat = 8
        static let modalColor = Color(hex: "#131419").opacity(0.28)
        static let modalRadius: CGFloat = 32
        static let modalY: CGFloat = 24
    }

    enum Motion {
        static let hover = SwiftUI.Animation.easeOut(duration: DS.Animation.fast)
        static let pageDuration: TimeInterval = 0.16
        static let page = SwiftUI.Animation.easeOut(duration: pageDuration)
        static let modal = SwiftUI.Animation.spring(response: 0.26, dampingFraction: 0.9)
    }

    /// Focus ring used on custom controls: 3pt Action Blue at 45%, 3pt offset.
    static var focusRingColor: Color { Colors.action.opacity(0.45) }
    static let focusRingWidth: CGFloat = 3
    static let focusRingOffset: CGFloat = 3
    /// How far the focus ring reaches outside its control, plus a point for antialiasing.
    static let focusRingClearance: CGFloat = focusRingOffset + focusRingWidth / 2 + 1
}

extension View {
    /// Mockup `:focus-visible` treatment for keyboard focus on custom controls: the ring shows
    /// only while the user moves focus with the keyboard (`PickyHubKeyboardFocusVisibility`).
    /// A text input passes `always: true`, because a field shows where typing goes however it
    /// got focus.
    func pickyHubFocusRing(isFocused: Bool, cornerRadius: CGFloat, always: Bool = false) -> some View {
        modifier(PickyHubFocusRingModifier(isFocused: isFocused, cornerRadius: cornerRadius, always: always))
    }

    /// Room inside a `ScrollView` for the focus ring of a field at its edge. A ScrollView clips its content to its own bounds, and
    /// the ring is drawn outside the field (offset plus half its width), so a field flush with the scroll edge lost the ring's
    /// sides. Apply this to the scroll content and `pickyHubFocusRingClearanceOutset()` to the ScrollView: the content stays where
    /// it was and the ring has room.
    func pickyHubFocusRingClearance() -> some View {
        padding(.horizontal, PickyHubTheme.focusRingClearance)
    }

    /// The ScrollView half of `pickyHubFocusRingClearance()`.
    func pickyHubFocusRingClearanceOutset() -> some View {
        padding(.horizontal, -PickyHubTheme.focusRingClearance)
    }

    func pickyHubSubtleShadow() -> some View {
        shadow(
            color: PickyHubTheme.Shadow.subtleColor,
            radius: PickyHubTheme.Shadow.subtleRadius,
            x: 0,
            y: PickyHubTheme.Shadow.subtleY
        )
    }
}

private struct PickyHubFocusRingModifier: ViewModifier {
    let isFocused: Bool
    let cornerRadius: CGFloat
    let always: Bool
    @ObservedObject private var visibility = PickyHubKeyboardFocusVisibility.shared

    func body(content: Content) -> some View {
        content.overlay {
            if isFocused, always || visibility.isKeyboardNavigating {
                RoundedRectangle(cornerRadius: cornerRadius + PickyHubTheme.focusRingOffset, style: .continuous)
                    .stroke(PickyHubTheme.focusRingColor, lineWidth: PickyHubTheme.focusRingWidth)
                    .padding(-PickyHubTheme.focusRingOffset)
            }
        }
    }
}

/// Whether the user is moving focus with the keyboard, like the web's `:focus-visible`.
///
/// Focus state alone cannot decide when to draw a ring. On macOS 27, while the Hub's hosting view
/// itself is first responder (after a click on empty space, or when a dialog closes and the page
/// is enabled again), every `.focused($bool)` binding in the window reads true at once: closing a
/// guide left a ring on the logo and on every sidebar row (logged in a macOS 27.0 guest on
/// 2026-11-11). A ring was also drawn on whatever control a mouse click or a window opening had
/// focused. Tab and the arrow keys turn the rings on; any mouse press turns them off.
@MainActor
final class PickyHubKeyboardFocusVisibility: ObservableObject {
    static let shared = PickyHubKeyboardFocusVisibility()

    @Published private(set) var isKeyboardNavigating = false
    private var monitor: Any?

    private init() { installMonitor() }

    /// Tests never watch the developer's keyboard and mouse; rings then stay off unless `always` asks for one.
    private func installMonitor() {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        let mask: NSEvent.EventTypeMask = [.keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown]
        monitor = NSEvent.addLocalMonitorForEvents(matching: mask) { [weak self] event in
            MainActor.assumeIsolated { self?.note(event) }
            return event
        }
    }

    private func note(_ event: NSEvent) {
        let next: Bool
        if event.type == .keyDown {
            guard Self.focusMovingKeyCodes.contains(event.keyCode) else { return }
            next = true
        } else {
            next = false
        }
        // Publish only a change: every ring in the window observes this.
        if next != isKeyboardNavigating { isKeyboardNavigating = next }
    }

    /// Tab, and the four arrow keys.
    private static let focusMovingKeyCodes: Set<UInt16> = [48, 123, 124, 125, 126]
}
