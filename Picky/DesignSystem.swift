//
//  DesignSystem.swift
//  Picky
//
//  Centralized design system using a blue accent palette on dark surfaces,
//  with a unified button style system. All colors, button styles, and
//  interaction states are defined here as the single source of truth.
//

import SwiftUI
import AppKit

// MARK: - Design System Namespace

/// The top-level namespace for all design system tokens.
/// Usage: `DS.Colors.background`, `DS.Colors.accent`, etc.
enum DS {

    // MARK: - Color Tokens

    enum Colors {

        // The semantic colors below are themable: they read the live theme (`PickyThemeStore`), and
        // the values Picky draws without a theme are in `PickyColorToken.definitions`. Read them where
        // they are drawn. A SwiftUI `Color` kept in a `static let` stays at the theme it was read in.

        // ── Backgrounds ──────────────────────────────────────────────
        // Layered surfaces from deepest to most elevated.
        // Higher surfaces are lighter, creating a sense of depth.

        // Light variants follow a neutral white→gray ladder so depth still reads
        // with shadow + 1px borders on a bright canvas. Adjust together with the
        // dark values to keep the elevation story consistent.

        /// The deepest background — used for the main app window fill.
        static var background: Color { .themed(.background) }

        /// First elevation layer — used for cards, sidebar, top bar backgrounds.
        static var surface1: Color { .themed(.surface1) }

        /// Second elevation layer — used for input fields, elevated cards, chat bubbles.
        static var surface2: Color { .themed(.surface2) }

        /// Third elevation layer — used for hover backgrounds on interactive elements.
        static var surface3: Color { .themed(.surface3) }

        /// Fourth elevation layer — used for active/pressed states on interactive elements.
        static var surface4: Color { .themed(.surface4) }

        // ── Borders ──────────────────────────────────────────────────

        /// Subtle border — used for card outlines, dividers, input field borders.
        static var borderSubtle: Color { .themed(.borderSubtle) }

        /// Strong border — used for focused inputs, hovered card outlines.
        static var borderStrong: Color { .themed(.borderStrong) }

        // ── Text ─────────────────────────────────────────────────────

        /// Primary text — main body text, titles, headings.
        static var textPrimary: Color { .themed(.textPrimary) }

        /// Long-form body copy — markdown prose inside conversation bubbles and
        /// reports. Deliberately one step below `textPrimary` so inline bold can
        /// step *up* to `textPrimary` and read as emphasis through brightness as
        /// well as weight. Without this middle stop, prose that leans on bold
        /// (which LLM replies do heavily) loses all emphasis contrast, and pure
        /// `textPrimary` prose glares on dark surfaces.
        /// Dark #D4D8D6 keeps ~10.5:1 on the assistant bubble fill; light
        /// #333836 keeps ~11:1 on white.
        static var textBody: Color { .themed(.textBody) }

        /// Secondary text — descriptions, hints, muted labels.
        static var textSecondary: Color { .themed(.textSecondary) }

        /// Tertiary text — very muted, used for section labels, timestamps, disabled text.
        static var textTertiary: Color { .themed(.textTertiary) }

        /// Text used on top of the accent fill (#2563eb blue), like the primary button label.
        /// White on #2563eb achieves ~5.1:1 contrast — WCAG AA compliant.
        /// White on #1d4ed8 hover achieves ~6.5:1 — also WCAG AA compliant.
        static var textOnAccent: Color { .themed(.textOnAccent) }

        // ── Tailwind Blue Scale ─────────────────────────────────────
        // Full Tailwind CSS v4 blue palette for consistent blue usage.
        //
        // Usage guide:
        //   50–100  → Very subtle tinted backgrounds (selected rows, hover fills on dark surfaces)
        //   200–300 → Light text/icons on dark backgrounds, disabled states
        //   400     → Bright accent text, links, icons, chat user bubbles
        //   500     → Mid-tone fills, badges, secondary buttons
        //   600     → Primary action fills (buttons, toggles) — main accent
        //   700     → Hover/pressed state for primary actions
        //   800–900 → Deep backgrounds, dark overlays, header bars
        //   950     → Deepest blue — near-black tinted backgrounds

        static let blue50  = Color(hex: "#eff6ff")
        static let blue100 = Color(hex: "#dbeafe")
        static let blue200 = Color(hex: "#bfdbfe")
        static let blue300 = Color(hex: "#93c5fd")
        static let blue400 = Color(hex: "#60a5fa")
        static let blue500 = Color(hex: "#3b82f6")
        static let blue600 = Color(hex: "#2563eb")
        static let blue700 = Color(hex: "#1d4ed8")
        static let blue800 = Color(hex: "#1e40af")
        static let blue900 = Color(hex: "#1e3a8a")
        static let blue950 = Color(hex: "#172554")

        // ── Accent (derived from blue scale) ───────────────────────
        // The primary fill is Blue 600; hover darkens to Blue 700.

        /// Accent fill — used for solid button backgrounds.
        /// #2563eb → ~5.1:1 contrast with white text (WCAG AA).
        static var accent: Color { .themed(.accent) }

        /// Accent hover — slightly darker blue for hover state.
        /// #1d4ed8 → ~6.5:1 contrast with white text (WCAG AA+).
        static var accentHover: Color { .themed(.accentHover) }

        /// Accent text — bright blue used for accent-colored text and icons.
        /// Light: blue700 keeps ~7:1 contrast on white. Dark: blue400 keeps the previous bright tone.
        static var accentText: Color { .themed(.accentText) }

        /// Very subtle accent tint — used for selected item backgrounds (e.g. current step
        /// in the sidebar). Light bumps opacity slightly so the tint stays readable on white.
        static var accentSubtle: Color { .themed(.accentSubtle) }

        /// Near-solid layer over the Dock shell material. The HUD panel is transparent, so the
        /// material alone lets the desktop color through (a light Dock turns gray on a black
        /// wallpaper). This layer keeps the shell close to `surface1` on any backdrop.
        static var dockShellScrim: Color { .themed(.dockShellScrim) }

        // ── Semantic Colors ──────────────────────────────────────────

        /// Destructive/error actions — delete buttons, error messages, close button hover.
        static var destructive: Color { .themed(.destructive) }  // Radix Red 9

        /// Destructive used for text — darker on light surfaces, brighter on dark.
        static var destructiveText: Color { .themed(.destructiveText) }  // Radix Red 11

        /// Success — checkmarks, granted status, completion indicators.
        /// Independent green so success states are visually distinct from the blue accent.
        static var success: Color { .themed(.success) }  // Tailwind Emerald 400

        /// Success text — darker on light surfaces, brighter on dark for contrast.
        static var successText: Color { .themed(.successText) }

        /// Review window diff rows: added and removed lines. Low-opacity status
        /// tints keep code readable on both surfaces (design/TOKENS.md, Diff review).
        static var diffAdditionBackground: Color { .themed(.diffAdditionBackground) }
        static var diffDeletionBackground: Color { .themed(.diffDeletionBackground) }
        /// The changed words inside a paired removed/added line, drawn over the row tint.
        static var diffAdditionEmphasis: Color { .themed(.diffAdditionEmphasis) }
        static var diffDeletionEmphasis: Color { .themed(.diffDeletionEmphasis) }

        /// Warning — caution messages, manual verification failure explanations.
        static var warning: Color { .themed(.warning) }  // Radix Amber 9

        /// Warning text — darker on light surfaces, brighter on dark for contrast.
        static var warningText: Color { .themed(.warningText) }  // Radix Amber 11

        /// Caution — one step below `warning` on the ramp neutral → caution →
        /// warning → destructive. Used by the context-usage meter's 50-69% band.
        /// Dark keeps a dimmer yellow than `warning` so the ramp escalates in
        /// brightness instead of peaking at the caution band.
        static var caution: Color { .themed(.caution) }  // Radix Yellow 9 / dimmed

        /// Caution text — darker on light surfaces, brighter on dark.
        static var cautionText: Color { .themed(.cautionText) }  // Radix Yellow 11 / dimmed

        /// Info/feature highlight — used for prompt card headers, code highlights.
        /// Lighter than accentText so informational elements are visually distinct
        /// from interactive accent-colored elements.
        static var info: Color { .themed(.info) }  // Radix Blue 9

        /// Inline code text color — slightly brighter blue for monospace code snippets.
        static var codeText: Color { .themed(.codeText) }  // Radix Blue 11 variant

        /// Links in messages and reports. Draws `accentText` until a theme gives links a color of their own.
        static var link: Color { .themed(.link) }

        // ── Notification / Unread ────────────────────────────────────

        /// Unread / notification indicator (dock unread dot, unread count chip).
        /// Kept distinct from Action Blue so "unread" reads as a status signal,
        /// not a clickable/selected affordance. Always paired with a count or dot shape.
        static var notification: Color { .themed(.notification) }

        /// Text/number drawn on top of `notification`. Light uses white on the deep
        /// blue fill; dark uses near-black on the brighter blue fill for legibility.
        static var notificationText: Color { .themed(.notificationText) }

        // ── Overlay Cursor ───────────────────────────────────────────

        /// The blue cursor/bubble color used in OverlayWindow.
        /// Kept distinct from the accent since it serves a different purpose
        /// (screen overlay vs in-app UI).
        static let overlayCursorBlue = Color(hex: "#3380FF")
        /// The sentence the voice is reading inside the blue cursor bubble, and the rest
        /// of the reply dimmed around it. Fixed in both appearances because the bubble is
        /// always blue.
        static let overlayCursorReadingText = Color.white
        static let overlayCursorUnreadText = Color.white.opacity(0.6)

        // ── Subagent / Memory Accent ─────────────────────────────────

        /// Purple from the original floating session button gradient. It marks
        /// subagent and memory tool rows, so it stays apart from the blue palette.
        static var floatingGradientPurple: Color { .themed(.floatingGradientPurple) }

        // ── Disabled State ───────────────────────────────────────────
        // Following Material Design 3's disabled pattern:
        // Container: onSurface at 12% opacity
        // Content: onSurface at 38% opacity

        /// Disabled button/container background.
        static var disabledBackground: Color {
            textPrimary.opacity(0.12)
        }

        /// Disabled text/icon color.
        static var disabledText: Color {
            textPrimary.opacity(0.38)
        }

        // ── Component colors ─────────────────────────────────────────
        // A part with a color of its own. Each draws a general color above until a theme sets its key,
        // at the opacity the part used to apply itself (`PickyColorToken.definitions`), so a theme can
        // recolor one part without the others that share the general color.

        /// The message field of a conversation.
        enum Composer {
            /// The field while typing lands in it: white in light appearance, where `surface3` would sink
            /// it into a disabled-looking grey, and `surface3` in dark.
            static var background: Color { .themed(.composerBackground) }
            /// The field at rest: `surface2` at 55%.
            static var backgroundIdle: Color { .themed(.composerBackgroundIdle) }
            static var border: Color { .themed(.composerBorder) }
            static var borderFocused: Color { .themed(.composerBorderFocused) }
            /// What is typed. Until 2026-11 this was the system label color, which no theme could change.
            static var text: Color { .themed(.composerText) }
            static var placeholder: Color { .themed(.composerPlaceholder) }
        }

        /// The user's own messages. Each color draws its general counterpart until a theme sets it.
        enum UserBubble {
            static var background: Color { .themed(.userBubbleBackground) }
            static var text: Color { .themed(.userBubbleText) }
            static var textStrong: Color { .themed(.userBubbleTextStrong) }
            static var textQuiet: Color { .themed(.userBubbleTextQuiet) }
            static var link: Color { .themed(.userBubbleLink) }
            static var code: Color { .themed(.userBubbleCode) }
        }

        /// The agent's messages. Their text keeps the general text colors.
        enum AgentBubble {
            static var background: Color { .themed(.agentBubbleBackground) }
            static var border: Color { .themed(.agentBubbleBorder) }
        }

        /// Rows and group headers of the dock list.
        enum DockRow {
            static var hover: Color { .themed(.dockRowHover) }
            static var selected: Color { .themed(.dockRowSelected) }
            static var dragging: Color { .themed(.dockRowDragging) }
        }

        /// The conversation card.
        enum Card {
            /// The card's fill at rest; the preview of a card draws it fainter.
            static var background: Color { .themed(.cardBackground) }
        }

        /// What a Pickle is doing, in the dock, on the card, and in its header. One table for all three.
        enum PickleStatus {
            static var running: Color { .themed(.statusRunning) }
            static var waiting: Color { .themed(.statusWaiting) }
            static var blocked: Color { .themed(.statusBlocked) }
            static var completed: Color { .themed(.statusCompleted) }
            static var failed: Color { .themed(.statusFailed) }
        }

        /// Code blocks in messages and reports.
        enum CodeBlock {
            static var background: Color { .themed(.codeBlockBackground) }
            static var border: Color { .themed(.codeBlockBorder) }
            static var text: Color { .themed(.codeBlockText) }
            static var footer: Color { .themed(.codeBlockFooter) }
        }
    }

    // MARK: - Group Accent Palette
    // Accent colors for user-created dock groups: header swatch, folder glyph,
    // and the faint group-card tint. These are graphics, not text, so they do
    // not borrow the semantic `*Text` tokens: those darken to brown/maroon in
    // light mode for text contrast, which made amber and red read as one hue.
    // Every hue flips together on one ramp: light uses the 600 step (>=3:1
    // graphic contrast on light surfaces), dark keeps the brighter 400 step.

    enum GroupAccent {
        static var teal: Color { .themed(.groupAccentTeal) }  // Emerald 600 / 400
        static var amber: Color { .themed(.groupAccentAmber) }  // Amber 600 / Radix Amber 11
        static var blue: Color { .themed(.groupAccentBlue) }  // Blue 600 / Radix Blue 9
        static var red: Color { .themed(.groupAccentRed) }  // Red 600 / Radix Red 11
        static var pink: Color { .themed(.groupAccentPink) }  // Pink 600 / 500
        static var purple: Color { .themed(.groupAccentPurple) }  // Violet 600 / 400
        static var gray: Color { .themed(.groupAccentGray) }  // Zinc 500 / neutral
    }

    // MARK: - Integration Colors

    /// External GitHub Primer and Sentry brand values. These explicit exceptions
    /// are not for product semantic reuse; see `design/TOKENS.md`.
    /// Code colors in the review window's diff and file viewers. They color
    /// rendered source, not UI state, so they follow the GitHub Primer code
    /// palette, which stays legible on the diff row tints
    /// (design/TOKENS.md, Diff review).
    enum Syntax {
        static var keyword: Color { .themed(.syntaxKeyword) }
        static var string: Color { .themed(.syntaxString) }
        static var comment: Color { .themed(.syntaxComment) }
        static var constant: Color { .themed(.syntaxConstant) }
        static var type: Color { .themed(.syntaxType) }
        static var function: Color { .themed(.syntaxFunction) }
        static var tag: Color { .themed(.syntaxTag) }
    }

    enum Integration {
        enum GitHub {
            // Light values use Primer's fg-grade palette (not the brighter emphasis
            // fills) so 10.5pt chip text keeps >=4.5:1 over the 5% tinted chip
            // background; dark values are Primer dark fg over a 10% tint.
            static let prOpen = Color(light: Color(hex: "#1A7F37"), dark: Color(hex: "#3FB950"))
            static let prMerged = Color(light: Color(hex: "#8250DF"), dark: Color(hex: "#A371F7"))
            static let prClosed = Color(light: Color(hex: "#CF222E"), dark: Color(hex: "#F85149"))
            static let prDraft = Color(light: Color(hex: "#59636E"), dark: Color(hex: "#8B949E"))
        }

        enum Sentry {
            static let logo = Color(light: Color(hex: "#181225"), dark: .white)
        }
    }

    // MARK: - Spacing

    enum Spacing {
        /// `space.1`: icon-label gaps and tight metadata.
        static let space1: CGFloat = 4
        /// `space.2`: adjacent controls and compact internal padding.
        static let space2: CGFloat = 8
        /// `space.3`: small groups and minimum card padding.
        static let space3: CGFloat = 12
        /// `space.4`: standard section and group spacing.
        static let space4: CGFloat = 16
        /// `space.5`: wide control and content padding.
        static let space5: CGFloat = 20
        /// `space.6`: panel sections.
        static let space6: CGFloat = 24
        /// `space.8`: major separation and large empty states.
        static let space8: CGFloat = 32

        // Compatibility aliases. New UI code should prefer the semantic
        // `spaceN` names that map directly to design/TOKENS.md.
        static let xs = space1
        static let sm = space2
        static let md = space3
        static let lg = space4
        static let xl = space5
        static let xxl = space6
        static let xxxl = space8
    }

    // MARK: - Corner Radii

    enum CornerRadius {
        /// `radius.compact`: tags, badges, and compact controls.
        static let compact: CGFloat = 6
        /// `radius.control`: buttons, input fields, and small cards.
        static let control: CGFloat = 8
        /// `radius.surface`: bubbles, content cards, and transient panels.
        static let surface: CGFloat = 12
        /// `radius.panel`: signature floating shells such as the Dock.
        static let panel: CGFloat = 14
        /// `radius.pill`: short actions, selection, and status chips.
        static let pill: CGFloat = .infinity
        /// `radius.circle`: icon-only circular controls.
        static let circle: CGFloat = .infinity

        // Compatibility aliases. New UI code should prefer the semantic roles.
        static let small = compact
        static let medium = control
        static let extraLarge = surface
    }

    // MARK: - Elevation

    enum Elevation {
        /// Component elevation for panels that float over the conversation
        /// transcript, such as the scheduled-messages list.
        static let floatingPanelShadowOpacity: Double = 0.28
        static let floatingPanelShadowRadius: CGFloat = 12
        static let floatingPanelShadowYOffset: CGFloat = 4
    }

    // MARK: - Animation Durations

    enum Animation {
        /// Quick state changes — hover in/out, press feedback.
        static let fast: Double = 0.15
        /// Standard transitions — content reveal, button state changes.
        static let normal: Double = 0.25
        /// Slower, more dramatic — fade-ins, celebration screen elements.
        static let slow: Double = 0.4
    }

    // MARK: - State Layer Opacities
    // Based on Material Design 3's state layer system.
    // A "state layer" overlays the button's content color at these opacities.

    enum StateLayer {
        /// Hover: subtle highlight to indicate interactivity.
        static let hover: Double = 0.08
        /// Focus: keyboard navigation indicator (slightly stronger than hover).
        static let focus: Double = 0.12
        /// Pressed: active press feedback (same strength as focus).
        static let pressed: Double = 0.12
        /// Dragged: strongest overlay (rarely used).
        static let dragged: Double = 0.16
    }
}

// MARK: - Convenience View Extensions

extension View {
    /// Subtle hover affordance for clickable controls that have no built-in hover
    /// state — plain `Button`s and `.onTapGesture` targets. Communicates
    /// "clickable" via a rest→hover brightness lift instead of a pointing-hand
    /// cursor swap, per PRINCIPLES §4 (Cursor는 macOS 관습을 따른다) and §7
    /// (hover confirms interactability). Layout-neutral: no scale or shape change.
    /// Mirrors the existing dock badge/group hover idiom (`.brightness` on hover).
    func hoverAffordance(brightness amount: Double = 0.06) -> some View {
        modifier(HoverAffordanceModifier(brightness: amount))
    }
}

/// Backing modifier for `View.hoverAffordance()`.
private struct HoverAffordanceModifier: ViewModifier {
    let brightness: Double
    @State private var isHovered = false

    func body(content: Content) -> some View {
        content
            .brightness(isHovered ? brightness : 0)
            .animation(.easeOut(duration: DS.Animation.fast), value: isHovered)
            .onHover { isHovered = $0 }
    }
}

// MARK: - Native Tooltip

/// Uses AppKit's `NSView.toolTip` to show a tooltip on hover.
/// SwiftUI's `.help()` conflicts with `.onHover` tracking areas, so
/// this bridges directly to AppKit's tooltip system which works independently.
private struct NativeTooltipView: NSViewRepresentable {
    let tooltip: String

    func makeNSView(context: Context) -> ClickThroughTooltipNSView {
        let view = ClickThroughTooltipNSView()
        view.toolTip = tooltip
        return view
    }

    func updateNSView(_ nsView: ClickThroughTooltipNSView, context: Context) {
        nsView.toolTip = tooltip
    }
}

/// Empty NSView that hosts a `toolTip` for AppKit's tooltip manager but
/// returns `nil` from `hitTest(_:)` so it never intercepts clicks from the
/// SwiftUI views below it. Tooltips still display because AppKit drives them
/// via tracking rects registered when `toolTip` is set, independent of
/// mouseDown hit testing.
final class ClickThroughTooltipNSView: NSView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

extension View {
    /// Attaches a native macOS tooltip that works even alongside `.onHover`.
    func nativeTooltip(_ text: String?) -> some View {
        if let text = text, !text.isEmpty {
            return AnyView(self.overlay(NativeTooltipView(tooltip: text)))
        } else {
            return AnyView(self)
        }
    }
}

// MARK: - Accessibility-adaptive material

/// Replaces translucent HUD materials with a semantic solid surface when the
/// user enables Reduce Transparency, preserving the surface's shape and role.
struct PickyHUDMaterialFill<FillShape: Shape>: View {
    let shape: FillShape
    let fallback: Color
    let material: Material
    @Environment(\.accessibilityReduceTransparency) private var accessibilityReduceTransparency

    init(shape: FillShape, fallback: Color, material: Material = .ultraThinMaterial) {
        self.shape = shape
        self.fallback = fallback
        self.material = material
    }

    @ViewBuilder
    var body: some View {
        if accessibilityReduceTransparency {
            shape.fill(fallback)
        } else {
            shape.fill(material)
        }
    }
}

/// Shared semantic state layer for compact HUD controls. Centralizing the
/// alpha keeps hover/pressed contrast consistent across chips and segmented
/// controls while each component retains its own shape and hit geometry.
enum PickyHUDInteractionStateLayer {
    private static let pointerFillOpacity = 0.62
    private static let keyboardFocusFillOpacity = 0.42

    static func fill(isHovered: Bool, isPressed: Bool, isFocused: Bool = false) -> Color {
        if isPressed { return DS.Colors.surface4.opacity(pointerFillOpacity) }
        if isHovered { return DS.Colors.surface3.opacity(pointerFillOpacity) }
        return isFocused ? DS.Colors.surface3.opacity(keyboardFocusFillOpacity) : .clear
    }
}

/// Shared interaction treatment for compact HUD chips. The 22pt hit target
/// extends into the chip row's existing whitespace without changing its compact
/// visual capsule or row height; native focusability retains macOS keyboard
/// focus feedback independently from pointer hover.
struct PickyHUDCompactChipButtonStyle: ButtonStyle {
    private static let hitTargetHeight: CGFloat = 22
    private static let verticalHitTargetOutset: CGFloat = 4

    @Environment(\.accessibilityReduceMotion) private var accessibilityReduceMotion
    @State private var isHovered = false
    @FocusState private var isFocused: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .frame(minHeight: Self.hitTargetHeight)
            .contentShape(Capsule(style: .continuous))
            .background(
                Capsule(style: .continuous)
                    .fill(interactionFill(isPressed: configuration.isPressed))
            )
            .focusable()
            .focused($isFocused)
            .focusEffectDisabled()
            .onHover { isHovered = $0 }
            .padding(.vertical, -Self.verticalHitTargetOutset)
            .animation(
                accessibilityReduceMotion ? nil : .easeOut(duration: DS.Animation.fast),
                value: configuration.isPressed
            )
            .animation(
                accessibilityReduceMotion ? nil : .easeOut(duration: DS.Animation.fast),
                value: isHovered
            )
            .animation(
                accessibilityReduceMotion ? nil : .easeOut(duration: DS.Animation.fast),
                value: isFocused
            )
    }

    private func interactionFill(isPressed: Bool) -> Color {
        PickyHUDInteractionStateLayer.fill(
            isHovered: isHovered,
            isPressed: isPressed,
            isFocused: isFocused
        )
    }
}

// MARK: - Color Utilities

extension Color {
    /// Create a Color that resolves to the `light` value under Aqua appearance and
    /// the `dark` value under DarkAqua. Picky drives effective appearance with
    /// `.preferredColorScheme(...)` from the app-wide `PickyAppearanceStore`, so this
    /// initializer is the canonical way to declare a token that flips with the user's
    /// light/dark switch in the companion footer.
    init(light: Color, dark: Color) {
        let dynamicNSColor = NSColor(name: nil) { appearance in
            let match = appearance.bestMatch(from: [.darkAqua, .aqua])
            return match == .darkAqua ? NSColor(dark) : NSColor(light)
        }
        self.init(nsColor: dynamicNSColor)
    }

    /// Create a Color from a hex string like "#FF5733" or "FF5733".
    init(hex: String) {
        let hexSanitized = hex.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "#", with: "")

        var rgbValue: UInt64 = 0
        Scanner(string: hexSanitized).scanHexInt64(&rgbValue)

        let red = Double((rgbValue & 0xFF0000) >> 16) / 255.0
        let green = Double((rgbValue & 0x00FF00) >> 8) / 255.0
        let blue = Double(rgbValue & 0x0000FF) / 255.0

        self.init(red: red, green: green, blue: blue)
    }
}
