//
//  PickyColorToken.swift
//  Picky
//
//  Every color a theme can change: the value Picky draws when a theme leaves it alone, the color it
//  follows if it has none of its own, and where words are read against it.
//

import Foundation

/// One themable color. `key` is the name a theme document uses and is a public contract:
/// renaming a key breaks the themes people already have. The order of the cases is the
/// order of `definitions` below and of every palette array.
nonisolated enum PickyColorToken: Int, CaseIterable, Sendable {
    // `DS.Colors`
    case background, surface1, surface2, surface3, surface4, borderSubtle, borderStrong
    case textPrimary, textBody, textSecondary, textTertiary, textOnAccent, accent
    case accentHover, accentText, accentSubtle, dockShellScrim, destructive, destructiveText
    case success, successText, diffAdditionBackground, diffDeletionBackground
    case diffAdditionEmphasis, diffDeletionEmphasis, warning, warningText, caution
    case cautionText, info, codeText, link, notification, notificationText, floatingGradientPurple
    // `DS.GroupAccent`
    case groupAccentTeal, groupAccentAmber, groupAccentBlue, groupAccentRed, groupAccentPink
    case groupAccentPurple, groupAccentGray
    // `DS.Syntax`
    case syntaxKeyword, syntaxString, syntaxComment, syntaxConstant, syntaxType
    case syntaxFunction, syntaxTag
    // `DS.Colors.Composer`
    case composerBackground, composerBackgroundIdle, composerBorder, composerBorderFocused
    case composerText, composerPlaceholder
    // `DS.Colors.UserBubble`, `DS.Colors.AgentBubble`, `DS.Colors.CodeBlock`
    case userBubbleBackground, userBubbleText, userBubbleTextStrong, userBubbleTextQuiet, userBubbleLink, userBubbleCode
    case agentBubbleBackground, agentBubbleBorder
    case codeBlockBackground, codeBlockBorder, codeBlockText, codeBlockFooter
    // `DS.Colors.DockRow`, `DS.Colors.Card`, `DS.Colors.PickleStatus`
    case dockRowHover, dockRowSelected, dockRowDragging, cardBackground
    case statusRunning, statusWaiting, statusBlocked, statusCompleted, statusFailed
    // `PickyHubTheme.Colors`
    case hubAction, hubActionHover, hubActionTint, hubBrand, hubCanvas, hubSurface
    case hubNavHighlight, hubModal, hubModalBackdrop, hubBorder, hubBorderSoft
    case hubTextPrimary, hubTextBody, hubTextSecondary, hubTextTertiary, hubMuted, hubTextOnAction
    case hubSuccess, hubSuccessBackground, hubDanger, hubDangerTint, hubWarning, hubCodeText, hubBadgeText, hubBarTrack
    case hubSidebarBackground, hubCardBackground, hubLink, hubButtonBackground

    /// The name of the token in a theme document, such as `surface1` or `hub.canvas`.
    var key: String { Self.definitions[rawValue].key }

    var definition: PickyColorTokenDefinition { Self.definitions[rawValue] }

    init?(key: String) {
        guard let token = Self.tokensByKey[key] else { return nil }
        self = token
    }

    private static let tokensByKey: [String: PickyColorToken] = Dictionary(
        uniqueKeysWithValues: definitions.map { ($0.key, $0.token) })
}

nonisolated enum PickyColorTokenGroup: String, Sendable {
    case surface, text, action, status, diff, groupAccent, syntax, composer, bubble, codeBlock, dock, card, pickleStatus, hub
}

/// Another token's color at an opacity: what a token without a value of its own draws.
nonisolated struct PickyColorTokenBase: Equatable, Sendable {
    let token: PickyColorToken
    let alpha: Double
}

/// What a token draws when the theme does not set it.
nonisolated enum PickyColorTokenDefault: Sendable {
    case fixed(light: PickyThemeRGBA, dark: PickyThemeRGBA)
    /// The color of another token, which may differ by appearance and may itself follow a third. A theme
    /// that changes the base changes this token with it, so a theme written before this token existed
    /// draws what it drew then.
    case follows(light: PickyColorTokenBase, dark: PickyColorTokenBase)

    static func fixed(light: String, dark: String, lightAlpha: Double = 1, darkAlpha: Double = 1) -> PickyColorTokenDefault {
        guard let lightColor = PickyThemeRGBA(hex: light), let darkColor = PickyThemeRGBA(hex: dark) else {
            preconditionFailure("Token defaults are literals in this file: \(light), \(dark)")
        }
        return .fixed(light: lightColor.fading(to: lightAlpha), dark: darkColor.fading(to: darkAlpha))
    }

    /// The same token in both appearances, at the opacity its call site used to apply itself.
    static func following(_ token: PickyColorToken, alpha: Double = 1) -> PickyColorTokenDefault {
        .following(token, lightAlpha: alpha, darkAlpha: alpha)
    }

    static func following(_ token: PickyColorToken, lightAlpha: Double, darkAlpha: Double) -> PickyColorTokenDefault {
        .follows(light: .init(token: token, alpha: lightAlpha), dark: .init(token: token, alpha: darkAlpha))
    }

    /// A different token in each appearance.
    static func following(light: PickyColorToken, dark: PickyColorToken) -> PickyColorTokenDefault {
        .follows(light: .init(token: light, alpha: 1), dark: .init(token: dark, alpha: 1))
    }

    /// The token this one follows in that appearance, or nil when it has a value of its own.
    func base(dark: Bool) -> PickyColorTokenBase? {
        guard case .follows(let lightBase, let darkBase) = self else { return nil }
        return dark ? darkBase : lightBase
    }

    /// "surface2 at 55% opacity", for `picky ui-theme-tokens`; nil when the token has a value of its own.
    var followsDescription: String? {
        guard case .follows(let light, let dark) = self else { return nil }
        func percent(_ alpha: Double) -> String { "\(Int((alpha * 100).rounded()))%" }
        func one(_ base: PickyColorTokenBase) -> String {
            base.alpha == 1 ? base.token.key : "\(base.token.key) at \(percent(base.alpha)) opacity"
        }
        if light == dark { return one(light) }
        if light.token == dark.token {
            return "\(light.token.key) at \(percent(light.alpha)) opacity in light appearance and \(percent(dark.alpha)) in dark"
        }
        return "\(one(light)) in light appearance and \(one(dark)) in dark"
    }
}

/// Where words are read. Every text of a place is checked against every background of that place, so a
/// place is the set of colors a theme has to keep readable together.
nonisolated enum PickyColorPlace: String, CaseIterable, Sendable {
    /// The dock, conversations, popovers, and the review window. They share the general text colors.
    case hud
    /// Code in the review window: plain lines and the lines a diff tints.
    case code
    /// The changed words inside a diff line.
    case codeEmphasis
    /// The label of a filled accent control.
    case accentFill
    /// The number on the dock's unread chip.
    case notificationChip
    /// What is typed into the message field of a conversation.
    case composer
    /// The user's own message bubble.
    case userBubble
    /// A code block in a message or a report.
    case codeBlock
    /// The Hub window.
    case hub
    /// The label of a filled Hub button.
    case hubActionFill

    /// Whether Picky still draws some text there with the system's own text color: controls the system
    /// draws whole, the hint in a text field, a label a view left at its default. That text follows the
    /// appearance (dark in light appearance, light in dark) and no token changes it, so the backgrounds
    /// of such a place have to stay readable for it (`PickyThemeReport.appearanceMismatches`). A place
    /// whose every text is a token is free of this; nothing proves that of a whole window yet.
    var carriesSystemText: Bool {
        switch self {
        case .hud, .hub: true
        case .code, .codeEmphasis, .accentFill, .notificationChip, .composer, .userBubble, .codeBlock, .hubActionFill: false
        }
    }
}

/// How well a text has to stand out. Under `floor` it cannot be read and the theme is refused; under
/// `recommended` the theme is applied and the pair is reported. 3:1 is the WCAG minimum for large text
/// and 4.5:1 for normal text (WCAG 2.2, 1.4.3). Quiet text and labels on fills get 2: Picky's own Hub
/// button label sits at 2.4 on its hover fill in dark appearance.
nonisolated enum PickyColorTextLevel: String, Sendable {
    case body, quiet

    var floor: Double { self == .body ? 3 : 2 }
    var recommended: Double { self == .body ? 4.5 : 3 }
}

/// What a token paints, and with it where the token takes part in the readability checks.
nonisolated enum PickyColorTokenRole: Sendable {
    /// Words are drawn on it in `places`. `over` is what lies under it there, top first; under the last
    /// one is the desktop, which may be any brightness.
    case background(in: [PickyColorPlace], over: [PickyColorToken])
    /// Words, and the icons that stand beside them, drawn in `places`.
    case text(PickyColorTextLevel, in: [PickyColorPlace])
    /// Outlines and dividers.
    case border
    /// A filled mark or area nothing is read on: a status dot, a track, a swatch.
    case fill

    /// The word `picky ui-theme-tokens` shows for the role.
    var name: String {
        switch self {
        case .background: "background"
        case .text: "text"
        case .border: "border"
        case .fill: "fill"
        }
    }
}

/// The roles of one token, written as `.text(.body, in: .hud)` or `.background(in: .hud, over: .surface1)`.
/// A token that is both (a button fill whose color also draws links) joins them with `+`.
nonisolated struct PickyColorTokenUse: Sendable {
    let roles: [PickyColorTokenRole]

    static let border = PickyColorTokenUse(roles: [.border])
    static let fill = PickyColorTokenUse(roles: [.fill])

    static func background(in places: PickyColorPlace..., over: PickyColorToken...) -> PickyColorTokenUse {
        PickyColorTokenUse(roles: [.background(in: places, over: over)])
    }

    static func text(_ level: PickyColorTextLevel, in places: PickyColorPlace...) -> PickyColorTokenUse {
        PickyColorTokenUse(roles: [.text(level, in: places)])
    }

    static func + (first: PickyColorTokenUse, second: PickyColorTokenUse) -> PickyColorTokenUse {
        PickyColorTokenUse(roles: first.roles + second.roles)
    }
}

nonisolated struct PickyColorTokenDefinition: Sendable {
    let token: PickyColorToken
    let key: String
    let group: PickyColorTokenGroup
    let value: PickyColorTokenDefault
    let roles: [PickyColorTokenRole]
    /// Where the color shows, in one English line for `picky ui-theme-tokens`.
    let summary: String

    init(
        _ token: PickyColorToken, _ key: String, _ group: PickyColorTokenGroup, _ value: PickyColorTokenDefault,
        _ use: PickyColorTokenUse, _ summary: String
    ) {
        self.token = token
        self.key = key
        self.group = group
        self.value = value
        self.roles = use.roles
        self.summary = summary
    }
}

/// One text on one background: a pair the readability checks measure.
nonisolated struct PickyColorReadingPair: Sendable {
    let text: PickyColorToken
    /// The background the text sits on, then what lies under it, top first.
    let backgrounds: [PickyColorToken]
    let level: PickyColorTextLevel
}

nonisolated extension PickyColorToken {
    /// One row per case, in case order.
    ///
    /// A value is either Picky's own (`fixed`) or another token's (`follows`). A token that splits a part
    /// out of a general color follows that color at the opacity its call site used to apply, so nothing
    /// changes until a theme sets the new key. `contracts/ui-theme/default-palette.json` records what
    /// every row resolves to and `PickyThemeTests` holds this table to it.
    ///
    /// The role says what the token paints. A text names the places it is read in and a background the
    /// places words are drawn on it; `readingPairs` pairs them, so a token cannot be added without saying
    /// where it has to stay readable.
    static let definitions: [PickyColorTokenDefinition] = [
        .init(.background, "background", .surface, .fixed(light: "#F7F8F8", dark: "#101211"), .border, "Canvas color of the design system. Today it only draws the ring around the dock's unread count"),
        .init(.surface1, "surface1", .surface, .fixed(light: "#FFFFFF", dark: "#171918"), .background(in: .hud, .code), "Cards, panels, and the dock shell"),
        .init(.surface2, "surface2", .surface, .fixed(light: "#F0F1F1", dark: "#202221"), .background(in: .hud, over: .surface1), "Inputs, elevated cards, bubbles, and code blocks"),
        .init(.surface3, "surface3", .surface, .fixed(light: "#E5E7E6", dark: "#272A29"), .background(in: .hud, over: .surface1), "Hover fill of interactive elements"),
        .init(.surface4, "surface4", .surface, .fixed(light: "#D9DBDA", dark: "#2E3130"), .background(in: .hud, over: .surface1), "Pressed and active fill"),
        .init(.borderSubtle, "borderSubtle", .surface, .fixed(light: "#E1E3E2", dark: "#373B39"), .border, "Card outlines, dividers, and input borders"),
        .init(.borderStrong, "borderStrong", .surface, .fixed(light: "#C4C7C6", dark: "#444947"), .border, "Emphasized borders and the track of a switch that is off"),
        .init(.textPrimary, "textPrimary", .text, .fixed(light: "#1A1C1B", dark: "#ECEEED"), .text(.body, in: .hud), "Titles and primary text"),
        .init(.textBody, "textBody", .text, .fixed(light: "#333836", dark: "#D4D8D6"), .text(.body, in: .hud, .code, .codeEmphasis), "Long-form prose in bubbles and reports, and plain code"),
        .init(.textSecondary, "textSecondary", .text, .fixed(light: "#525956", dark: "#ADB5B2"), .text(.body, in: .hud), "Descriptions and secondary labels"),
        .init(.textTertiary, "textTertiary", .text, .fixed(light: "#8B928F", dark: "#6B736F"), .text(.quiet, in: .hud, .code, .codeBlock), "Timestamps, section labels, and quiet metadata"),
        .init(.textOnAccent, "textOnAccent", .text, .fixed(light: "#FFFFFF", dark: "#FFFFFF"), .text(.quiet, in: .accentFill), "Text drawn on the accent fill"),
        .init(.accent, "accent", .action, .fixed(light: "#2563EB", dark: "#2563EB"), .background(in: .accentFill), "Primary action fill: buttons and switches"),
        .init(.accentHover, "accentHover", .action, .fixed(light: "#1D4ED8", dark: "#1D4ED8"), .background(in: .accentFill), "Hover and pressed state of the accent fill"),
        .init(.accentText, "accentText", .action, .fixed(light: "#1D4ED8", dark: "#60A5FA"), .text(.body, in: .hud), "Accent-colored text and icons: active tabs, counts, and drop targets"),
        .init(.accentSubtle, "accentSubtle", .action, .fixed(light: "#3B82F6", dark: "#3B82F6", lightAlpha: 0.18, darkAlpha: 0.1), .background(in: .hud, over: .surface1), "Selected-row tint and the user's message bubble"),
        .init(.dockShellScrim, "dockShellScrim", .surface, .following(.surface1, alpha: 0.94), .background(in: .hud), "Near-solid layer over the dock material"),
        .init(.destructive, "destructive", .status, .fixed(light: "#E5484D", dark: "#E5484D"), .fill, "Destructive fills and error marks"),
        .init(.destructiveText, "destructiveText", .status, .fixed(light: "#CC2329", dark: "#FF6369"), .text(.body, in: .hud, .code), "Error and destructive text in the dock, conversations, and the review window"),
        .init(.success, "success", .status, .fixed(light: "#34D399", dark: "#34D399"), .fill, "Success marks and fills"),
        .init(.successText, "successText", .status, .fixed(light: "#047857", dark: "#34D399"), .text(.body, in: .hud, .code), "Success text"),
        .init(.diffAdditionBackground, "diffAdditionBackground", .diff, .following(.success, lightAlpha: 0.16, darkAlpha: 0.13), .background(in: .code, over: .surface1), "Added lines in the review window"),
        .init(.diffDeletionBackground, "diffDeletionBackground", .diff, .following(.destructive, lightAlpha: 0.13, darkAlpha: 0.15), .background(in: .code, over: .surface1), "Removed lines in the review window"),
        .init(.diffAdditionEmphasis, "diffAdditionEmphasis", .diff, .following(.success, alpha: 0.3), .background(in: .codeEmphasis, over: .diffAdditionBackground, .surface1), "Changed words inside an added line"),
        .init(.diffDeletionEmphasis, "diffDeletionEmphasis", .diff, .following(.destructive, lightAlpha: 0.24, darkAlpha: 0.32), .background(in: .codeEmphasis, over: .diffDeletionBackground, .surface1), "Changed words inside a removed line"),
        .init(.warning, "warning", .status, .fixed(light: "#FFB224", dark: "#FFB224"), .fill, "Warning marks and fills"),
        .init(.warningText, "warningText", .status, .fixed(light: "#B45309", dark: "#F1A10D"), .text(.body, in: .hud), "Warning and waiting-for-input text in the dock and conversations"),
        .init(.caution, "caution", .status, .fixed(light: "#F5D90A", dark: "#D9C20A"), .fill, "Caution band of meters"),
        .init(.cautionText, "cautionText", .status, .fixed(light: "#9E6C00", dark: "#CBB43C"), .text(.quiet, in: .hud), "Caution text"),
        .init(.info, "info", .status, .fixed(light: "#2563EB", dark: "#70B8FF"), .text(.quiet, in: .hud), "Running and informational status"),
        .init(.codeText, "codeText", .text, .fixed(light: "#1D4ED8", dark: "#9DC2FF"), .text(.body, in: .hud), "Inline code text"),
        .init(.link, "link", .text, .following(.accentText), .text(.body, in: .hud), "Links in messages and reports"),
        .init(.notification, "notification", .status, .fixed(light: "#2563EB", dark: "#60A5FA"), .background(in: .notificationChip), "Unread dot and unread count chip"),
        .init(.notificationText, "notificationText", .status, .fixed(light: "#FFFFFF", dark: "#101211"), .text(.quiet, in: .notificationChip), "Number drawn on the unread chip"),
        .init(.floatingGradientPurple, "floatingGradientPurple", .status, .fixed(light: "#8F46EB", dark: "#8F46EB"), .text(.quiet, in: .hud), "Subagent and memory tool rows"),
        .init(.groupAccentTeal, "groupAccent.teal", .groupAccent, .fixed(light: "#059669", dark: "#34D399"), .fill, "Dock group color: teal"),
        .init(.groupAccentAmber, "groupAccent.amber", .groupAccent, .fixed(light: "#D97706", dark: "#F1A10D"), .fill, "Dock group color: amber"),
        .init(.groupAccentBlue, "groupAccent.blue", .groupAccent, .fixed(light: "#2563EB", dark: "#70B8FF"), .fill, "Dock group color: blue"),
        .init(.groupAccentRed, "groupAccent.red", .groupAccent, .fixed(light: "#DC2626", dark: "#FF6369"), .fill, "Dock group color: red"),
        .init(.groupAccentPink, "groupAccent.pink", .groupAccent, .fixed(light: "#DB2777", dark: "#EC4899"), .fill, "Dock group color: pink"),
        .init(.groupAccentPurple, "groupAccent.purple", .groupAccent, .fixed(light: "#7C3AED", dark: "#A78BFA"), .fill, "Dock group color: purple"),
        .init(.groupAccentGray, "groupAccent.gray", .groupAccent, .fixed(light: "#71717A", dark: "#8C8C92"), .fill, "Dock group color: gray"),
        .init(.syntaxKeyword, "syntax.keyword", .syntax, .fixed(light: "#CF222E", dark: "#FF7B72"), .text(.quiet, in: .code, .codeEmphasis), "Code color: keywords"),
        .init(.syntaxString, "syntax.string", .syntax, .fixed(light: "#0A3069", dark: "#A5D6FF"), .text(.quiet, in: .code, .codeEmphasis), "Code color: strings"),
        .init(.syntaxComment, "syntax.comment", .syntax, .fixed(light: "#6E7781", dark: "#8B949E"), .text(.quiet, in: .code, .codeEmphasis), "Code color: comments"),
        .init(.syntaxConstant, "syntax.constant", .syntax, .fixed(light: "#0550AE", dark: "#79C0FF"), .text(.quiet, in: .code, .codeEmphasis), "Code color: numbers, constants, and JSON keys"),
        .init(.syntaxType, "syntax.type", .syntax, .fixed(light: "#953800", dark: "#FFA657"), .text(.quiet, in: .code, .codeEmphasis), "Code color: types and constructors"),
        .init(.syntaxFunction, "syntax.function", .syntax, .fixed(light: "#8250DF", dark: "#D2A8FF"), .text(.quiet, in: .code, .codeEmphasis), "Code color: functions, methods, and commands"),
        .init(.syntaxTag, "syntax.tag", .syntax, .fixed(light: "#116329", dark: "#7EE787"), .text(.quiet, in: .code, .codeEmphasis), "Code color: JSX tags"),
        .init(.composerBackground, "composer.background", .composer, .following(light: .surface1, dark: .surface3), .background(in: .hud, .composer, over: .surface1), "Message field while it has the keyboard"),
        .init(.composerBackgroundIdle, "composer.backgroundIdle", .composer, .following(.surface2, alpha: 0.55), .background(in: .hud, .composer, over: .surface1), "Message field at rest"),
        .init(.composerBorder, "composer.border", .composer, .following(.borderSubtle), .border, "Outline of the message field at rest"),
        .init(.composerBorderFocused, "composer.borderFocused", .composer, .following(.borderStrong), .border, "Outline of the message field while it has the keyboard"),
        .init(.composerText, "composer.text", .composer, .following(.textPrimary), .text(.body, in: .composer), "What is typed into the message field"),
        .init(.composerPlaceholder, "composer.placeholder", .composer, .following(.textTertiary), .text(.quiet, in: .composer), "Hint in an empty message field"),
        .init(.userBubbleBackground, "bubble.user.background", .bubble, .following(.accentSubtle, alpha: 0.95), .background(in: .userBubble, over: .surface1), "Fill of the user's own messages"),
        .init(.userBubbleText, "bubble.user.text", .bubble, .following(.textBody), .text(.body, in: .userBubble), "Text of the user's own messages, and their bullet marks"),
        .init(.userBubbleTextStrong, "bubble.user.textStrong", .bubble, .following(.textPrimary), .text(.body, in: .userBubble), "Headings, bold text, and command names in the user's own messages"),
        .init(.userBubbleTextQuiet, "bubble.user.textQuiet", .bubble, .following(.textTertiary), .text(.quiet, in: .userBubble), "Labels in the user's own messages: who sent it, skill and command tags"),
        .init(.userBubbleLink, "bubble.user.link", .bubble, .following(.link), .text(.body, in: .userBubble), "Links in the user's own messages"),
        .init(.userBubbleCode, "bubble.user.code", .bubble, .following(.codeText), .text(.body, in: .userBubble), "Inline code in the user's own messages"),
        .init(.agentBubbleBackground, "bubble.agent.background", .bubble, .following(.surface3, alpha: 0.84), .background(in: .hud, over: .surface1), "Fill of the agent's messages"),
        .init(.agentBubbleBorder, "bubble.agent.border", .bubble, .following(.borderSubtle, alpha: 0.72), .border, "Outline of the agent's messages"),
        .init(.codeBlockBackground, "codeBlock.background", .codeBlock, .following(.surface2), .background(in: .codeBlock, over: .surface1), "Fill of code blocks in messages and reports"),
        .init(.codeBlockBorder, "codeBlock.border", .codeBlock, .following(.borderSubtle), .border, "Outline of code blocks"),
        .init(.codeBlockText, "codeBlock.text", .codeBlock, .following(.codeText), .text(.body, in: .codeBlock), "Code in code blocks"),
        .init(.codeBlockFooter, "codeBlock.footer", .codeBlock, .following(.surface3, alpha: 0.55), .background(in: .codeBlock, over: .codeBlockBackground, .surface1), "Band under a shortened code block that says how many lines are left out"),
        .init(.dockRowHover, "dock.row.hover", .dock, .following(.surface2), .background(in: .hud, over: .surface1), "Dock row and group header under the pointer"),
        .init(.dockRowSelected, "dock.row.selected", .dock, .following(.accentSubtle), .background(in: .hud, over: .surface1), "Dock row of the open Pickle, and a group or row that takes a drop"),
        .init(.dockRowDragging, "dock.row.dragging", .dock, .following(.surface3), .background(in: .hud, over: .surface1), "Dock row while it is dragged"),
        .init(.cardBackground, "card.background", .card, .following(.surface1, alpha: 0.95), .background(in: .hud), "Fill of the conversation card, over the desktop"),
        .init(.statusRunning, "status.running", .pickleStatus, .following(.info), .fill, "A running Pickle: dock glyph, card outline, header badge"),
        .init(.statusWaiting, "status.waiting", .pickleStatus, .following(.warning), .fill, "A Pickle waiting for an answer"),
        .init(.statusBlocked, "status.blocked", .pickleStatus, .following(.warningText), .fill, "A Pickle held up by something outside it"),
        .init(.statusCompleted, "status.completed", .pickleStatus, .following(.success), .fill, "A Pickle that finished"),
        .init(.statusFailed, "status.failed", .pickleStatus, .following(.destructiveText), .fill, "A Pickle that failed"),
        .init(.hubAction, "hub.action", .hub, .fixed(light: "#5284FF", dark: "#6699FF"), .background(in: .hubActionFill) + .text(.quiet, in: .hub), "Hub buttons, links, and selection"),
        .init(.hubActionHover, "hub.actionHover", .hub, .fixed(light: "#3D73F5", dark: "#7FA8FF"), .background(in: .hubActionFill), "Hover state of Hub buttons"),
        .init(.hubActionTint, "hub.actionTint", .hub, .fixed(light: "#F7F9FF", dark: "#1C2233"), .background(in: .hub, over: .hubCanvas), "Tint behind hovered outline buttons and links in the Hub"),
        .init(.hubBrand, "hub.brand", .hub, .fixed(light: "#6699FF", dark: "#6699FF"), .fill, "Tint of a theme's template image for the Hub wordmark and dashboard symbol. Picky's own logo keeps its colors"),
        .init(.hubCanvas, "hub.canvas", .hub, .fixed(light: "#FFFFFF", dark: "#151719"), .background(in: .hub), "Hub window background"),
        .init(.hubSurface, "hub.surface", .hub, .fixed(light: "#F9FAFF", dark: "#1C1F24"), .background(in: .hub, over: .hubCanvas), "Hub sidebar and cards"),
        .init(.hubNavHighlight, "hub.navHighlight", .hub, .fixed(light: "#F1F2FB", dark: "#262A31"), .background(in: .hub, over: .hubSurface, .hubCanvas), "Active and hovered sidebar row in the Hub"),
        .init(.hubModal, "hub.modal", .hub, .fixed(light: "#FFFFFF", dark: "#1F2227"), .background(in: .hub, over: .hubCanvas), "Hub dialog surface"),
        .init(.hubModalBackdrop, "hub.modalBackdrop", .hub, .fixed(light: "#131419", dark: "#131419", lightAlpha: 0.52, darkAlpha: 0.52), .fill, "Dimming layer behind a Hub dialog"),
        .init(.hubBorder, "hub.border", .hub, .fixed(light: "#DCDFE6", dark: "#2F343B"), .border, "Hub borders"),
        .init(.hubBorderSoft, "hub.borderSoft", .hub, .fixed(light: "#EAEBF0", dark: "#272B31"), .border, "Soft Hub dividers"),
        .init(.hubTextPrimary, "hub.textPrimary", .hub, .fixed(light: "#131419", dark: "#F1F2F4"), .text(.body, in: .hub), "Hub titles and primary text"),
        .init(.hubTextBody, "hub.textBody", .hub, .fixed(light: "#2C2E33", dark: "#D9DBDF"), .text(.body, in: .hub), "Long-form prose in Hub documents: the conversation, inbox items, and meeting notes"),
        .init(.hubTextSecondary, "hub.textSecondary", .hub, .fixed(light: "#404040", dark: "#C5C9CF"), .text(.body, in: .hub), "Hub descriptions"),
        .init(.hubTextTertiary, "hub.textTertiary", .hub, .fixed(light: "#808080", dark: "#8E949C"), .text(.quiet, in: .hub), "Hub metadata and placeholders"),
        .init(.hubMuted, "hub.muted", .hub, .fixed(light: "#8D8D97", dark: "#4B515A"), .fill, "Placeholder thumbnails and disabled fills in the Hub"),
        .init(.hubTextOnAction, "hub.textOnAction", .hub, .fixed(light: "#FFFFFF", dark: "#FFFFFF"), .text(.quiet, in: .hubActionFill), "Text drawn on the Hub action fill"),
        .init(.hubSuccess, "hub.success", .hub, .fixed(light: "#108D6F", dark: "#4CD6A9"), .text(.body, in: .hub), "Hub success text and marks"),
        .init(.hubSuccessBackground, "hub.successBackground", .hub, .fixed(light: "#D7EEE4", dark: "#123A30"), .background(in: .hub, over: .hubCanvas), "Tint behind Hub success badges and added lines"),
        .init(.hubDanger, "hub.danger", .hub, .fixed(light: "#CC2329", dark: "#FF6369"), .text(.body, in: .hub), "Hub error and destructive text and marks"),
        .init(.hubDangerTint, "hub.dangerTint", .hub, .fixed(light: "#FFF8F8", dark: "#33201F"), .background(in: .hub, over: .hubCanvas), "Tint behind destructive rows in the Hub"),
        .init(.hubWarning, "hub.warning", .hub, .fixed(light: "#B45309", dark: "#F1A10D"), .text(.body, in: .hub), "Hub warning text and marks"),
        .init(.hubCodeText, "hub.codeText", .hub, .fixed(light: "#1D4ED8", dark: "#9DC2FF"), .text(.body, in: .hub), "Code blocks and inline code in Hub documents: the conversation, inbox items, and meeting notes"),
        .init(.hubBadgeText, "hub.badgeText", .hub, .fixed(light: "#595959", dark: "#B8BDC4"), .text(.quiet, in: .hub), "Neutral badge text in the Hub"),
        .init(.hubBarTrack, "hub.barTrack", .hub, .fixed(light: "#E6E9F2", dark: "#2B3038"), .fill, "Chart bar track in the Hub"),
        .init(.hubSidebarBackground, "hub.sidebar.background", .hub, .following(.hubSurface), .background(in: .hub, over: .hubCanvas), "Fill of the Hub sidebar"),
        .init(.hubCardBackground, "hub.card.background", .hub, .following(.hubSurface), .background(in: .hub, over: .hubCanvas), "Fill of Hub cards: settings cards, page cards, lists"),
        .init(.hubLink, "hub.link", .hub, .following(.hubAction), .text(.quiet, in: .hub), "Text links in the Hub and links in its documents"),
        .init(.hubButtonBackground, "hub.button.background", .hub, .following(.hubAction), .background(in: .hubActionFill), "Fill of the Hub's primary buttons"),
    ]

    /// Tokens that read as one control. A theme that changes some of them and not the rest
    /// usually looks broken (a recolored button whose hover state is still blue), so the report says so.
    static let families: [[PickyColorToken]] = [
        [.accent, .accentHover, .accentText, .accentSubtle],
        [.hubAction, .hubActionHover, .hubActionTint],
    ]

    /// Every token after the tokens it follows, so one pass over this order settles every chain. A circle
    /// in the table above stops the app here, at the first color it resolves.
    static let resolutionOrder: [PickyColorToken] = {
        var order: [PickyColorToken] = []
        var state = [UInt8](repeating: 0, count: definitions.count)
        func settle(_ token: PickyColorToken) {
            guard state[token.rawValue] != 2 else { return }
            precondition(state[token.rawValue] == 0, "Token defaults follow each other in a circle at \(token.key)")
            state[token.rawValue] = 1
            if case .follows(let light, let dark) = token.definition.value {
                settle(light.token)
                settle(dark.token)
            }
            state[token.rawValue] = 2
            order.append(token)
        }
        allCases.forEach(settle)
        return order
    }()

    /// Every text on every background of the places they share, in table order. A pair that two places
    /// share is measured once.
    static let readingPairs: [PickyColorReadingPair] = {
        var pairs: [PickyColorReadingPair] = []
        var seen: Set<[Int]> = []
        for place in PickyColorPlace.allCases {
            for (text, level) in texts(in: place) {
                for (background, under) in backgrounds(in: place) where seen.insert([text.rawValue, background.rawValue]).inserted {
                    pairs.append(PickyColorReadingPair(text: text, backgrounds: [background] + under, level: level))
                }
            }
        }
        return pairs
    }()

    static func texts(in place: PickyColorPlace) -> [(token: PickyColorToken, level: PickyColorTextLevel)] {
        definitions.flatMap { definition in
            definition.roles.compactMap { role -> (token: PickyColorToken, level: PickyColorTextLevel)? in
                guard case .text(let level, let places) = role, places.contains(place) else { return nil }
                return (definition.token, level)
            }
        }
    }

    static func backgrounds(in place: PickyColorPlace) -> [(token: PickyColorToken, over: [PickyColorToken])] {
        definitions.flatMap { definition in
            definition.roles.compactMap { role -> (token: PickyColorToken, over: [PickyColorToken])? in
                guard case .background(let places, let over) = role, places.contains(place) else { return nil }
                return (definition.token, over)
            }
        }
    }
}
