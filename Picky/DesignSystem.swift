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

        // ── Backgrounds ──────────────────────────────────────────────
        // Layered surfaces from deepest to most elevated.
        // Higher surfaces are lighter, creating a sense of depth.

        // Light variants follow a neutral white→gray ladder so depth still reads
        // with shadow + 1px borders on a bright canvas. Adjust together with the
        // dark values to keep the elevation story consistent.

        /// The deepest background — used for the main app window fill.
        static let background = Color(light: Color(hex: "#F7F8F8"), dark: Color(hex: "#101211"))

        /// First elevation layer — used for cards, sidebar, top bar backgrounds.
        static let surface1 = Color(light: Color(hex: "#FFFFFF"), dark: Color(hex: "#171918"))

        /// Second elevation layer — used for input fields, elevated cards, chat bubbles.
        static let surface2 = Color(light: Color(hex: "#F0F1F1"), dark: Color(hex: "#202221"))

        /// Third elevation layer — used for hover backgrounds on interactive elements.
        static let surface3 = Color(light: Color(hex: "#E5E7E6"), dark: Color(hex: "#272A29"))

        /// Fourth elevation layer — used for active/pressed states on interactive elements.
        static let surface4 = Color(light: Color(hex: "#D9DBDA"), dark: Color(hex: "#2E3130"))

        // ── Borders ──────────────────────────────────────────────────

        /// Subtle border — used for card outlines, dividers, input field borders.
        static let borderSubtle = Color(light: Color(hex: "#E1E3E2"), dark: Color(hex: "#373B39"))

        /// Strong border — used for focused inputs, hovered card outlines.
        static let borderStrong = Color(light: Color(hex: "#C4C7C6"), dark: Color(hex: "#444947"))

        // ── Text ─────────────────────────────────────────────────────

        /// Primary text — main body text, titles, headings.
        static let textPrimary = Color(light: Color(hex: "#1A1C1B"), dark: Color(hex: "#ECEEED"))

        /// Long-form body copy — markdown prose inside conversation bubbles and
        /// reports. Deliberately one step below `textPrimary` so inline bold can
        /// step *up* to `textPrimary` and read as emphasis through brightness as
        /// well as weight. Without this middle stop, prose that leans on bold
        /// (which LLM replies do heavily) loses all emphasis contrast, and pure
        /// `textPrimary` prose glares on dark surfaces.
        /// Dark #D4D8D6 keeps ~10.5:1 on the assistant bubble fill; light
        /// #333836 keeps ~11:1 on white.
        static let textBody = Color(light: Color(hex: "#333836"), dark: Color(hex: "#D4D8D6"))

        /// Secondary text — descriptions, hints, muted labels.
        static let textSecondary = Color(light: Color(hex: "#525956"), dark: Color(hex: "#ADB5B2"))

        /// Tertiary text — very muted, used for section labels, timestamps, disabled text.
        static let textTertiary = Color(light: Color(hex: "#8B928F"), dark: Color(hex: "#6B736F"))

        /// Text used on top of the accent fill (#2563eb blue), like the primary button label.
        /// White on #2563eb achieves ~5.1:1 contrast — WCAG AA compliant.
        /// White on #1d4ed8 hover achieves ~6.5:1 — also WCAG AA compliant.
        static let textOnAccent: Color = .white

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
        static let accent = blue600

        /// Accent hover — slightly darker blue for hover state.
        /// #1d4ed8 → ~6.5:1 contrast with white text (WCAG AA+).
        static let accentHover = blue700

        /// Accent text — bright blue used for accent-colored text and icons.
        /// Light: blue700 keeps ~7:1 contrast on white. Dark: blue400 keeps the previous bright tone.
        static let accentText = Color(light: blue700, dark: blue400)

        /// Very subtle accent tint — used for selected item backgrounds (e.g. current step
        /// in the sidebar). Light bumps opacity slightly so the tint stays readable on white.
        static let accentSubtle = Color(light: blue500.opacity(0.18), dark: blue500.opacity(0.10))

        /// Near-solid layer over the Dock shell material. The HUD panel is transparent, so the
        /// material alone lets the desktop color through (a light Dock turns gray on a black
        /// wallpaper). This layer keeps the shell close to `surface1` on any backdrop.
        static let dockShellScrim = Color(light: Color(hex: "#FFFFFF").opacity(0.94),
                                          dark: Color(hex: "#171918").opacity(0.94))

        // ── Semantic Colors ──────────────────────────────────────────

        /// Destructive/error actions — delete buttons, error messages, close button hover.
        static let destructive = Color(hex: "#E5484D")        // Radix Red 9

        /// Destructive hover state.
        static let destructiveHover = Color(hex: "#F2555A")   // Radix Red 10

        /// Destructive used for text — darker on light surfaces, brighter on dark.
        static let destructiveText = Color(light: Color(hex: "#CC2329"), dark: Color(hex: "#FF6369"))    // Radix Red 11

        /// Success — checkmarks, granted status, completion indicators.
        /// Independent green so success states are visually distinct from the blue accent.
        static let success = Color(hex: "#34D399")      // Tailwind Emerald 400

        /// Success text — darker on light surfaces, brighter on dark for contrast.
        static let successText = Color(light: Color(hex: "#047857"), dark: Color(hex: "#34D399"))

        /// Review window diff rows: added and removed lines. Low-opacity status
        /// tints keep code readable on both surfaces (design/TOKENS.md, Diff review).
        static let diffAdditionBackground = Color(light: success.opacity(0.16), dark: success.opacity(0.13))
        static let diffDeletionBackground = Color(light: destructive.opacity(0.13), dark: destructive.opacity(0.15))
        /// The changed words inside a paired removed/added line, drawn over the row tint.
        static let diffAdditionEmphasis = Color(light: success.opacity(0.30), dark: success.opacity(0.30))
        static let diffDeletionEmphasis = Color(light: destructive.opacity(0.24), dark: destructive.opacity(0.32))

        /// Warning — caution messages, manual verification failure explanations.
        static let warning = Color(hex: "#FFB224")            // Radix Amber 9

        /// Warning text — darker on light surfaces, brighter on dark for contrast.
        static let warningText = Color(light: Color(hex: "#B45309"), dark: Color(hex: "#F1A10D"))        // Radix Amber 11

        /// Caution — one step below `warning` on the ramp neutral → caution →
        /// warning → destructive. Used by the context-usage meter's 50-69% band.
        /// Dark keeps a dimmer yellow than `warning` so the ramp escalates in
        /// brightness instead of peaking at the caution band.
        static let caution = Color(light: Color(hex: "#F5D90A"), dark: Color(hex: "#D9C20A"))   // Radix Yellow 9 / dimmed

        /// Caution text — darker on light surfaces, brighter on dark.
        static let cautionText = Color(light: Color(hex: "#9E6C00"), dark: Color(hex: "#CBB43C"))   // Radix Yellow 11 / dimmed

        /// Info/feature highlight — used for prompt card headers, code highlights.
        /// Lighter than accentText so informational elements are visually distinct
        /// from interactive accent-colored elements.
        static let info = Color(light: blue600, dark: Color(hex: "#70B8FF"))               // Radix Blue 9

        /// Inline code text color — slightly brighter blue for monospace code snippets.
        static let codeText = Color(light: blue700, dark: Color(hex: "#9DC2FF"))           // Radix Blue 11 variant

        // ── Notification / Unread ────────────────────────────────────

        /// Unread / notification indicator (dock unread dot, unread count chip).
        /// Kept distinct from Action Blue so "unread" reads as a status signal,
        /// not a clickable/selected affordance. Always paired with a count or dot shape.
        static let notification = Color(light: Color(hex: "#2563EB"), dark: Color(hex: "#60A5FA"))

        /// Text/number drawn on top of `notification`. Light uses white on the deep
        /// blue fill; dark uses near-black on the brighter blue fill for legibility.
        static let notificationText = Color(light: .white, dark: Color(hex: "#101211"))

        // ── Overlay Cursor ───────────────────────────────────────────

        /// The blue cursor/bubble color used in OverlayWindow.
        /// Kept distinct from the accent since it serves a different purpose
        /// (screen overlay vs in-app UI).
        static let overlayCursorBlue = Color(hex: "#3380FF")

        // ── Floating Button Gradient ─────────────────────────────────

        /// The floating session button gradient colors (unchanged from original —
        /// this gradient is intentionally distinct from the rest of the palette
        /// to make the floating button stand out as a "jewel" on the desktop).
        static let floatingGradientPurple = Color(hex: "#8F46EB")
        static let floatingGradientPink = Color(hex: "#E84D9E")
        static let floatingGradientOrange = Color(hex: "#FF8C33")

        // ── Help Chat ──────────────────────────────────────────────

        /// User message bubble background in the help chat.
        /// Blue 800 — deep blue that's clearly distinct from the dark surface
        /// while keeping white text highly readable (~9:1 contrast).
        static let helpChatUserBubble = blue800

        /// Slightly lighter variant for hover/pressed states on user bubbles.
        static let helpChatUserBubbleHover = blue700

        /// Footer/backdrop behind the floating help chat.
        /// Slightly lighter than the main window background so the chat zone reads
        /// as a distinct docked surface even before the pill input is visible.
        static let helpChatBackdrop = Color(light: Color(hex: "#F2F3F3"), dark: Color(hex: "#212121"))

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
    }

    // MARK: - Group Accent Palette
    // Accent colors for user-created dock groups: header swatch, folder glyph,
    // and the faint group-card tint. These are graphics, not text, so they do
    // not borrow the semantic `*Text` tokens: those darken to brown/maroon in
    // light mode for text contrast, which made amber and red read as one hue.
    // Every hue flips together on one ramp: light uses the 600 step (>=3:1
    // graphic contrast on light surfaces), dark keeps the brighter 400 step.

    enum GroupAccent {
        static let teal = Color(light: Color(hex: "#059669"), dark: Color(hex: "#34D399"))    // Emerald 600 / 400
        static let amber = Color(light: Color(hex: "#D97706"), dark: Color(hex: "#F1A10D"))   // Amber 600 / Radix Amber 11
        static let blue = Color(light: Color(hex: "#2563EB"), dark: Color(hex: "#70B8FF"))    // Blue 600 / Radix Blue 9
        static let red = Color(light: Color(hex: "#DC2626"), dark: Color(hex: "#FF6369"))     // Red 600 / Radix Red 11
        static let pink = Color(light: Color(hex: "#DB2777"), dark: Color(hex: "#EC4899"))    // Pink 600 / 500
        static let purple = Color(light: Color(hex: "#7C3AED"), dark: Color(hex: "#A78BFA"))  // Violet 600 / 400
        static let gray = Color(light: Color(hex: "#71717A"), dark: Color(hex: "#8C8C92"))    // Zinc 500 / neutral
    }

    // MARK: - Integration Colors

    /// External GitHub Primer and Sentry brand values. These explicit exceptions
    /// are not for product semantic reuse; see `design/TOKENS.md`.
    /// Code colors in the review window's diff and file viewers. They color
    /// rendered source, not UI state, so they follow the GitHub Primer code
    /// palette, which stays legible on the diff row tints
    /// (design/TOKENS.md, Diff review).
    enum Syntax {
        static let keyword = Color(light: Color(hex: "#CF222E"), dark: Color(hex: "#FF7B72"))
        static let string = Color(light: Color(hex: "#0A3069"), dark: Color(hex: "#A5D6FF"))
        static let comment = Color(light: Color(hex: "#6E7781"), dark: Color(hex: "#8B949E"))
        static let constant = Color(light: Color(hex: "#0550AE"), dark: Color(hex: "#79C0FF"))
        static let type = Color(light: Color(hex: "#953800"), dark: Color(hex: "#FFA657"))
        static let function = Color(light: Color(hex: "#8250DF"), dark: Color(hex: "#D2A8FF"))
        static let tag = Color(light: Color(hex: "#116329"), dark: Color(hex: "#7EE787"))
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
        /// Component elevation for the archive-progress state on a Dock tile.
        static let dockArchiveFeedbackShadowOpacity: Double = 0.30
        static let dockArchiveFeedbackShadowRadius: CGFloat = 5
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

// MARK: - Button Styles

/// Secondary button — supporting actions, less visual weight than primary.
/// Surface-colored background with primary text. Used for: action buttons
/// (download, open link), embedded element buttons.
struct DSSecondaryButtonStyle: ButtonStyle {
    var isFullWidth: Bool = true

    @State private var isHovered = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 16, weight: .medium))
            .foregroundColor(DS.Colors.textPrimary)
            .frame(maxWidth: isFullWidth ? .infinity : nil)
            .padding(.vertical, 12)
            .padding(.horizontal, isFullWidth ? 0 : 16)
            .background(
                Capsule()
                    .fill(buttonBackgroundColor(isPressed: configuration.isPressed))
            )
            .scaleEffect(configuration.isPressed ? 0.97 : 1.0)
            .animation(.easeOut(duration: DS.Animation.fast), value: configuration.isPressed)
            .animation(.easeOut(duration: DS.Animation.fast), value: isHovered)
            .onHover { hovering in isHovered = hovering }
    }

    private func buttonBackgroundColor(isPressed: Bool) -> Color {
        if isPressed {
            return DS.Colors.surface4
        } else if isHovered {
            return DS.Colors.surface3
        } else {
            return DS.Colors.surface2
        }
    }
}

/// Tertiary/ghost button — low-emphasis actions with subtle hover background.
/// Transparent at rest, shows surface fill on hover. Used for: navigation
/// links, sidebar items, medium-low emphasis actions.
struct DSTertiaryButtonStyle: ButtonStyle {
    @State private var isHovered = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 16, weight: .medium))
            .foregroundColor(
                configuration.isPressed
                    ? DS.Colors.accentHover
                    : isHovered
                        ? DS.Colors.accentText
                        : DS.Colors.textSecondary
            )
            .padding(.vertical, 8)
            .padding(.horizontal, 12)
            .background(
                Capsule()
                    .fill(buttonBackgroundColor(isPressed: configuration.isPressed))
            )
            .scaleEffect(configuration.isPressed ? 0.97 : 1.0)
            .animation(.easeOut(duration: DS.Animation.fast), value: configuration.isPressed)
            .animation(.easeOut(duration: DS.Animation.fast), value: isHovered)
            .onHover { hovering in isHovered = hovering }
    }

    private func buttonBackgroundColor(isPressed: Bool) -> Color {
        if isPressed {
            return DS.Colors.surface3
        } else if isHovered {
            return DS.Colors.surface2
        } else {
            return Color.clear
        }
    }
}

/// Text button — the lowest-emphasis button style. No background on any
/// state, not even hover. Only the text color changes. Used for: "restart",
/// "skip", "cancel", and other truly minimal inline actions where a
/// background would add too much visual weight.
struct DSTextButtonStyle: ButtonStyle {
    var fontSize: CGFloat = 14

    @State private var isHovered = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: fontSize, weight: .medium))
            .foregroundColor(
                configuration.isPressed
                    ? DS.Colors.textPrimary
                    : isHovered
                        ? DS.Colors.textPrimary
                        : DS.Colors.textTertiary
            )
            .animation(.easeOut(duration: DS.Animation.fast), value: configuration.isPressed)
            .animation(.easeOut(duration: DS.Animation.fast), value: isHovered)
            .onHover { hovering in isHovered = hovering }
    }
}

/// Outlined button — medium emphasis, used where a border helps define
/// the button's bounds. Used for: display selector, copy prompt.
struct DSOutlinedButtonStyle: ButtonStyle {
    var isFullWidth: Bool = true

    @State private var isHovered = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 16, weight: .medium))
            .foregroundColor(DS.Colors.textPrimary)
            .frame(maxWidth: isFullWidth ? .infinity : nil)
            .padding(.vertical, 12)
            .padding(.horizontal, isFullWidth ? 0 : 16)
            .background(
                Capsule()
                    .fill(buttonBackgroundColor(isPressed: configuration.isPressed))
            )
            .overlay(
                Capsule()
                    .stroke(
                        borderColor(isPressed: configuration.isPressed),
                        lineWidth: 1
                    )
            )
            .scaleEffect(configuration.isPressed ? 0.97 : 1.0)
            .animation(.easeOut(duration: DS.Animation.fast), value: configuration.isPressed)
            .animation(.easeOut(duration: DS.Animation.fast), value: isHovered)
            .onHover { hovering in isHovered = hovering }
    }

    private func buttonBackgroundColor(isPressed: Bool) -> Color {
        if isPressed {
            return DS.Colors.surface3
        } else if isHovered {
            return DS.Colors.surface2
        } else {
            return DS.Colors.surface1
        }
    }

    private func borderColor(isPressed: Bool) -> Color {
        if isPressed || isHovered {
            return DS.Colors.borderStrong
        } else {
            return DS.Colors.borderSubtle
        }
    }
}

/// Destructive button — for dangerous/irreversible actions (close session, delete).
/// Red-tinted background that intensifies on hover and press.
struct DSDestructiveButtonStyle: ButtonStyle {
    @State private var isHovered = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 16, weight: .medium))
            .foregroundColor(
                isHovered || configuration.isPressed
                    ? .white
                    : DS.Colors.destructiveText
            )
            .padding(.vertical, 10)
            .padding(.horizontal, 16)
            .background(
                Capsule()
                    .fill(buttonBackgroundColor(isPressed: configuration.isPressed))
            )
            .overlay(
                Capsule()
                    .stroke(
                        borderColor(isPressed: configuration.isPressed),
                        lineWidth: 1
                    )
            )
            .scaleEffect(configuration.isPressed ? 0.97 : 1.0)
            .animation(.easeOut(duration: DS.Animation.fast), value: configuration.isPressed)
            .animation(.easeOut(duration: DS.Animation.fast), value: isHovered)
            .onHover { hovering in isHovered = hovering }
    }

    private func buttonBackgroundColor(isPressed: Bool) -> Color {
        if isPressed {
            return DS.Colors.destructive.opacity(0.40)
        } else if isHovered {
            return DS.Colors.destructive.opacity(0.30)
        } else {
            return DS.Colors.destructive.opacity(0.10)
        }
    }

    private func borderColor(isPressed: Bool) -> Color {
        if isPressed || isHovered {
            return DS.Colors.destructive.opacity(0.40)
        } else {
            return DS.Colors.destructive.opacity(0.15)
        }
    }
}

/// Icon-only button — compact circular button for utility actions.
/// Used for: close button (x), send message, small toolbar actions.
struct DSIconButtonStyle: ButtonStyle {
    var size: CGFloat = 28
    var isDestructiveOnHover: Bool = false
    var tooltipText: String? = nil

    /// Controls horizontal alignment of the tooltip relative to the button.
    /// Use `.leading` for buttons near the left edge of the window (tooltip extends right),
    /// `.trailing` for buttons near the right edge (tooltip extends left),
    /// and `.center` for buttons in the middle.
    var tooltipAlignment: Alignment = .center

    @State private var isHovered = false
    @State private var isTooltipVisible = false
    @State private var tooltipShowWorkItem: DispatchWorkItem? = nil

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: size * 0.43, weight: .semibold))
            .foregroundColor(iconColor(isPressed: configuration.isPressed))
            .frame(width: size, height: size)
            .background(
                Circle()
                    .fill(circleBackgroundColor(isPressed: configuration.isPressed))
            )
            .overlay(
                Circle()
                    .stroke(circleBorderColor(isPressed: configuration.isPressed), lineWidth: 1)
            )
            .scaleEffect(configuration.isPressed ? 0.93 : 1.0)
            .animation(.easeOut(duration: DS.Animation.fast), value: configuration.isPressed)
            .animation(.easeOut(duration: DS.Animation.fast), value: isHovered)
            .contentShape(Circle())
            .onHover { hovering in
                isHovered = hovering
                // Show the tooltip after a delay (like native tooltips), hide immediately
                tooltipShowWorkItem?.cancel()
                if hovering {
                    let workItem = DispatchWorkItem {
                        withAnimation(.easeOut(duration: 0.15)) {
                            isTooltipVisible = true
                        }
                    }
                    tooltipShowWorkItem = workItem
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.6, execute: workItem)
                } else {
                    withAnimation(.easeOut(duration: 0.1)) {
                        isTooltipVisible = false
                    }
                }
            }
            // Custom styled tooltip — positioned above the button with enough gap
            // to not overlap the button. Horizontally aligned based on tooltipAlignment
            // so tooltips near window edges don't clip outside the visible area.
            // Uses .allowsHitTesting(false) so the tooltip doesn't interfere
            // with the button's hover state.
            .overlay(
                Group {
                    if isTooltipVisible, let text = tooltipText, !text.isEmpty {
                        Text(text)
                            .font(.system(size: 11, weight: .medium))
                            .foregroundColor(DS.Colors.textSecondary)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(
                                RoundedRectangle(cornerRadius: DS.CornerRadius.small)
                                    .fill(DS.Colors.surface3.opacity(0.85))
                            )
                            .overlay(
                                ZStack {
                                    RoundedRectangle(cornerRadius: DS.CornerRadius.small)
                                        .stroke(Color.white.opacity(0.20), lineWidth: 0.8)

                                    RoundedRectangle(cornerRadius: DS.CornerRadius.small)
                                        .trim(from: 0, to: 0.5)
                                        .stroke(
                                            LinearGradient(
                                                colors: [
                                                    Color.white.opacity(0.10),
                                                    Color.white.opacity(0.02)
                                                ],
                                                startPoint: .top,
                                                endPoint: .bottom
                                            ),
                                            lineWidth: 0.8
                                        )
                                }
                            )
                            .shadow(color: Color.black.opacity(0.42), radius: 14, x: 0, y: 8)
                            .shadow(color: Color.black.opacity(0.26), radius: 4, x: 0, y: 2)
                            .fixedSize()
                            .offset(y: -(size / 2 + 20))
                            .allowsHitTesting(false)
                            .transition(.opacity)
                    }
                },
                alignment: tooltipAlignment
            )
    }

    private func iconColor(isPressed: Bool) -> Color {
        if isDestructiveOnHover && (isHovered || isPressed) {
            return .white
        }
        if isPressed {
            return DS.Colors.textPrimary
        } else if isHovered {
            return DS.Colors.textPrimary
        } else {
            return DS.Colors.textSecondary
        }
    }

    private func circleBackgroundColor(isPressed: Bool) -> Color {
        if isDestructiveOnHover {
            if isPressed {
                return DS.Colors.destructive.opacity(0.40)
            } else if isHovered {
                return DS.Colors.destructive.opacity(0.30)
            } else {
                return DS.Colors.surface2
            }
        }
        if isPressed {
            return DS.Colors.surface4
        } else if isHovered {
            return DS.Colors.surface3
        } else {
            return DS.Colors.surface2
        }
    }

    private func circleBorderColor(isPressed: Bool) -> Color {
        if isDestructiveOnHover && (isHovered || isPressed) {
            return DS.Colors.destructive.opacity(0.30)
        }
        if isPressed || isHovered {
            return DS.Colors.borderStrong
        } else {
            return DS.Colors.borderSubtle.opacity(0.5)
        }
    }
}

// MARK: - Convenience View Extensions

extension View {
    /// Applies the secondary button style (surface-colored supporting action).
    func dsSecondaryButtonStyle(isFullWidth: Bool = true) -> some View {
        self.buttonStyle(DSSecondaryButtonStyle(isFullWidth: isFullWidth))
    }

    /// Applies the tertiary/ghost button style (subtle hover background).
    func dsTertiaryButtonStyle() -> some View {
        self.buttonStyle(DSTertiaryButtonStyle())
    }

    /// Applies the text-only button style (no background ever, just color change).
    func dsTextButtonStyle(fontSize: CGFloat = 14) -> some View {
        self.buttonStyle(DSTextButtonStyle(fontSize: fontSize))
    }

    /// Applies the outlined button style (bordered, medium emphasis).
    func dsOutlinedButtonStyle(isFullWidth: Bool = true) -> some View {
        self.buttonStyle(DSOutlinedButtonStyle(isFullWidth: isFullWidth))
    }

    /// Applies the destructive button style (red-tinted danger action).
    func dsDestructiveButtonStyle() -> some View {
        self.buttonStyle(DSDestructiveButtonStyle())
    }

    /// Applies the icon-only button style (compact circle).
    /// `tooltipAlignment` controls where the tooltip sits horizontally relative to the button:
    /// `.leading` for left-edge buttons, `.trailing` for right-edge buttons, `.center` for middle.
    func dsIconButtonStyle(size: CGFloat = 28, isDestructiveOnHover: Bool = false, tooltip: String? = nil, tooltipAlignment: Alignment = .center) -> some View {
        self.buttonStyle(DSIconButtonStyle(size: size, isDestructiveOnHover: isDestructiveOnHover, tooltipText: tooltip, tooltipAlignment: tooltipAlignment))
    }

    /// Attaches an open-hand grab cursor used for draggable handles such as the HUD's
    /// dock anchor handle. Backed by AppKit cursor rects so the cursor is reliable
    /// even when the SwiftUI .onHover tracking misfires.
    ///
    /// Note: there is deliberately no pointing-hand (`pointerCursor`) equivalent.
    /// Per PRINCIPLES §4, Picky follows the macOS convention of reserving the
    /// pointing-hand cursor for hyperlinks; clickable controls signal affordance
    /// through hover state, not a cursor swap.
    func openHandCursor(isEnabled: Bool = true) -> some View {
        self.overlay {
            if isEnabled {
                OpenHandCursorView()
            }
        }
    }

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

// MARK: - Buddy Composer Visual Style

enum BuddyComposerVisualStyle {
    static let waveformLeadingColor = Color(hex: "#F3FBFF")
    static let waveformTrailingColor = Color(hex: "#8FD2FF")
    static let waveformGlowColor = Color(hex: "#AEE3FF")
}

// MARK: - Open Hand Cursor (AppKit Bridge)

/// Shows the macOS open-hand cursor on hover via AppKit cursor rects. While the
/// SwiftUI .gesture system runs, AppKit automatically swaps to the closed-hand
/// cursor for the duration of the drag, so we don't need to push/pop a second
/// cursor explicitly.
private class OpenHandCursorNSView: NSView {
    override func resetCursorRects() {
        super.resetCursorRects()
        addCursorRect(bounds, cursor: .openHand)
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        return nil
    }
}

private struct OpenHandCursorView: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView {
        return OpenHandCursorNSView()
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        nsView.window?.invalidateCursorRects(for: nsView)
    }
}

// MARK: - I-Beam Cursor (AppKit Bridge)

/// Uses AppKit's cursor rect system to reliably show an I-beam (text selection) cursor.
/// Cursor rects are managed at the window level
/// and don't conflict with SwiftUI's internal cursor handling.
/// Unlike NSCursor.push()/pop() in .onHover, this avoids cursor stack imbalance
/// when the mouse moves quickly between views.
private class IBeamCursorNSView: NSView {
    override func resetCursorRects() {
        super.resetCursorRects()
        addCursorRect(bounds, cursor: .iBeam)
    }

    /// Pass through all mouse events so the TextField underneath still receives
    /// focus, clicks, and text selection. Cursor rects are registered with the
    /// window (via resetCursorRects) and work independently of hit testing.
    override func hitTest(_ point: NSPoint) -> NSView? {
        return nil
    }
}

struct IBeamCursorView: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView {
        return IBeamCursorNSView()
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        // Invalidate cursor rects when the view updates (e.g., resizes)
        // so AppKit recalculates the cursor area.
        nsView.window?.invalidateCursorRects(for: nsView)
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

enum PickyHUDMaterialKind: Equatable {
    case ultraThin
    case regular

    var material: Material {
        switch self {
        case .ultraThin: .ultraThinMaterial
        case .regular: .regularMaterial
        }
    }
}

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

    /// Returns a lighter version of this color by blending toward white.
    /// `fraction` is 0.0 (no change) to 1.0 (pure white).
    func blendedWithWhite(fraction: Double) -> Color {
        // Convert to NSColor to access RGB components for blending
        guard let nsColor = NSColor(self).usingColorSpace(.sRGB) else { return self }

        let red = nsColor.redComponent + (1.0 - nsColor.redComponent) * fraction
        let green = nsColor.greenComponent + (1.0 - nsColor.greenComponent) * fraction
        let blue = nsColor.blueComponent + (1.0 - nsColor.blueComponent) * fraction

        return Color(red: red, green: green, blue: blue)
    }
}
