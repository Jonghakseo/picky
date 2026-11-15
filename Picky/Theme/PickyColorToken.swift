//
//  PickyColorToken.swift
//  Picky
//
//  Every color a theme can change, with the value Picky draws when a theme leaves it alone.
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
    case cautionText, info, codeText, notification, notificationText, floatingGradientPurple
    // `DS.GroupAccent`
    case groupAccentTeal, groupAccentAmber, groupAccentBlue, groupAccentRed, groupAccentPink
    case groupAccentPurple, groupAccentGray
    // `DS.Syntax`
    case syntaxKeyword, syntaxString, syntaxComment, syntaxConstant, syntaxType
    case syntaxFunction, syntaxTag
    // `PickyHubTheme.Colors`
    case hubAction, hubActionHover, hubActionTint, hubBrand, hubCanvas, hubSurface
    case hubNavHighlight, hubModal, hubModalBackdrop, hubBorder, hubBorderSoft
    case hubTextPrimary, hubTextSecondary, hubTextTertiary, hubMuted, hubTextOnAction
    case hubSuccess, hubSuccessBackground, hubDangerTint, hubBadgeText, hubBarTrack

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
    case surface, text, action, status, diff, groupAccent, syntax, hub
}

/// What a token draws when the theme does not set it.
nonisolated enum PickyColorTokenDefault: Sendable {
    case fixed(light: PickyThemeRGBA, dark: PickyThemeRGBA)
    /// Another token's color at a lower opacity. It follows that token when a theme changes it.
    case derived(from: PickyColorToken, lightAlpha: Double, darkAlpha: Double)

    static func fixed(light: String, dark: String, lightAlpha: Double = 1, darkAlpha: Double = 1) -> PickyColorTokenDefault {
        guard let lightColor = PickyThemeRGBA(hex: light), let darkColor = PickyThemeRGBA(hex: dark) else {
            preconditionFailure("Token defaults are literals in this file: \(light), \(dark)")
        }
        return .fixed(light: lightColor.fading(to: lightAlpha), dark: darkColor.fading(to: darkAlpha))
    }
}

nonisolated struct PickyColorTokenDefinition: Sendable {
    let token: PickyColorToken
    let key: String
    let group: PickyColorTokenGroup
    let value: PickyColorTokenDefault
    /// Where the color shows, in one English line for `picky ui-theme-tokens`.
    let summary: String

    init(_ token: PickyColorToken, _ key: String, _ group: PickyColorTokenGroup, _ value: PickyColorTokenDefault, _ summary: String) {
        self.token = token
        self.key = key
        self.group = group
        self.value = value
        self.summary = summary
    }
}

nonisolated extension PickyColorToken {
    /// One row per case, in case order. The values are the literals `DesignSystem.swift` and
    /// `PickyHubTheme.swift` held before themes existed; `contracts/ui-theme/default-palette.json`
    /// is the record of those literals and `PickyThemeTests` holds this table to it.
    static let definitions: [PickyColorTokenDefinition] = [
        .init(.background, "background", .surface, .fixed(light: "#F7F8F8", dark: "#101211"), "Deepest background: card canvas and window fills"),
        .init(.surface1, "surface1", .surface, .fixed(light: "#FFFFFF", dark: "#171918"), "Cards, panels, and the dock shell"),
        .init(.surface2, "surface2", .surface, .fixed(light: "#F0F1F1", dark: "#202221"), "Inputs, elevated cards, bubbles, and code blocks"),
        .init(.surface3, "surface3", .surface, .fixed(light: "#E5E7E6", dark: "#272A29"), "Hover fill of interactive elements"),
        .init(.surface4, "surface4", .surface, .fixed(light: "#D9DBDA", dark: "#2E3130"), "Pressed and active fill"),
        .init(.borderSubtle, "borderSubtle", .surface, .fixed(light: "#E1E3E2", dark: "#373B39"), "Card outlines, dividers, and input borders"),
        .init(.borderStrong, "borderStrong", .surface, .fixed(light: "#C4C7C6", dark: "#444947"), "Emphasized borders and the track of a switch that is off"),
        .init(.textPrimary, "textPrimary", .text, .fixed(light: "#1A1C1B", dark: "#ECEEED"), "Titles and primary text"),
        .init(.textBody, "textBody", .text, .fixed(light: "#333836", dark: "#D4D8D6"), "Long-form prose in bubbles and reports"),
        .init(.textSecondary, "textSecondary", .text, .fixed(light: "#525956", dark: "#ADB5B2"), "Descriptions and secondary labels"),
        .init(.textTertiary, "textTertiary", .text, .fixed(light: "#8B928F", dark: "#6B736F"), "Timestamps, section labels, and quiet metadata"),
        .init(.textOnAccent, "textOnAccent", .text, .fixed(light: "#FFFFFF", dark: "#FFFFFF"), "Text drawn on the accent fill"),
        .init(.accent, "accent", .action, .fixed(light: "#2563EB", dark: "#2563EB"), "Primary action fill: buttons and switches"),
        .init(.accentHover, "accentHover", .action, .fixed(light: "#1D4ED8", dark: "#1D4ED8"), "Hover and pressed state of the accent fill"),
        .init(.accentText, "accentText", .action, .fixed(light: "#1D4ED8", dark: "#60A5FA"), "Links and accent-colored text and icons"),
        .init(.accentSubtle, "accentSubtle", .action, .fixed(light: "#3B82F6", dark: "#3B82F6", lightAlpha: 0.18, darkAlpha: 0.1), "Selected-row tint and the user's message bubble"),
        .init(.dockShellScrim, "dockShellScrim", .surface, .derived(from: .surface1, lightAlpha: 0.94, darkAlpha: 0.94), "Near-solid layer over the dock material; follows surface1 unless set"),
        .init(.destructive, "destructive", .status, .fixed(light: "#E5484D", dark: "#E5484D"), "Destructive fills and error marks"),
        .init(.destructiveText, "destructiveText", .status, .fixed(light: "#CC2329", dark: "#FF6369"), "Error and destructive text"),
        .init(.success, "success", .status, .fixed(light: "#34D399", dark: "#34D399"), "Success marks and fills"),
        .init(.successText, "successText", .status, .fixed(light: "#047857", dark: "#34D399"), "Success text"),
        .init(.diffAdditionBackground, "diffAdditionBackground", .diff, .derived(from: .success, lightAlpha: 0.16, darkAlpha: 0.13), "Added lines in the review window; follows success unless set"),
        .init(.diffDeletionBackground, "diffDeletionBackground", .diff, .derived(from: .destructive, lightAlpha: 0.13, darkAlpha: 0.15), "Removed lines in the review window; follows destructive unless set"),
        .init(.diffAdditionEmphasis, "diffAdditionEmphasis", .diff, .derived(from: .success, lightAlpha: 0.3, darkAlpha: 0.3), "Changed words inside an added line; follows success unless set"),
        .init(.diffDeletionEmphasis, "diffDeletionEmphasis", .diff, .derived(from: .destructive, lightAlpha: 0.24, darkAlpha: 0.32), "Changed words inside a removed line; follows destructive unless set"),
        .init(.warning, "warning", .status, .fixed(light: "#FFB224", dark: "#FFB224"), "Warning marks and fills"),
        .init(.warningText, "warningText", .status, .fixed(light: "#B45309", dark: "#F1A10D"), "Warning and waiting-for-input text"),
        .init(.caution, "caution", .status, .fixed(light: "#F5D90A", dark: "#D9C20A"), "Caution band of meters"),
        .init(.cautionText, "cautionText", .status, .fixed(light: "#9E6C00", dark: "#CBB43C"), "Caution text"),
        .init(.info, "info", .status, .fixed(light: "#2563EB", dark: "#70B8FF"), "Running and informational status"),
        .init(.codeText, "codeText", .text, .fixed(light: "#1D4ED8", dark: "#9DC2FF"), "Inline code text"),
        .init(.notification, "notification", .status, .fixed(light: "#2563EB", dark: "#60A5FA"), "Unread dot and unread count chip"),
        .init(.notificationText, "notificationText", .status, .fixed(light: "#FFFFFF", dark: "#101211"), "Number drawn on the unread chip"),
        .init(.floatingGradientPurple, "floatingGradientPurple", .status, .fixed(light: "#8F46EB", dark: "#8F46EB"), "Subagent and memory tool rows"),
        .init(.groupAccentTeal, "groupAccent.teal", .groupAccent, .fixed(light: "#059669", dark: "#34D399"), "Dock group color: teal"),
        .init(.groupAccentAmber, "groupAccent.amber", .groupAccent, .fixed(light: "#D97706", dark: "#F1A10D"), "Dock group color: amber"),
        .init(.groupAccentBlue, "groupAccent.blue", .groupAccent, .fixed(light: "#2563EB", dark: "#70B8FF"), "Dock group color: blue"),
        .init(.groupAccentRed, "groupAccent.red", .groupAccent, .fixed(light: "#DC2626", dark: "#FF6369"), "Dock group color: red"),
        .init(.groupAccentPink, "groupAccent.pink", .groupAccent, .fixed(light: "#DB2777", dark: "#EC4899"), "Dock group color: pink"),
        .init(.groupAccentPurple, "groupAccent.purple", .groupAccent, .fixed(light: "#7C3AED", dark: "#A78BFA"), "Dock group color: purple"),
        .init(.groupAccentGray, "groupAccent.gray", .groupAccent, .fixed(light: "#71717A", dark: "#8C8C92"), "Dock group color: gray"),
        .init(.syntaxKeyword, "syntax.keyword", .syntax, .fixed(light: "#CF222E", dark: "#FF7B72"), "Code color: keywords"),
        .init(.syntaxString, "syntax.string", .syntax, .fixed(light: "#0A3069", dark: "#A5D6FF"), "Code color: strings"),
        .init(.syntaxComment, "syntax.comment", .syntax, .fixed(light: "#6E7781", dark: "#8B949E"), "Code color: comments"),
        .init(.syntaxConstant, "syntax.constant", .syntax, .fixed(light: "#0550AE", dark: "#79C0FF"), "Code color: numbers, constants, and JSON keys"),
        .init(.syntaxType, "syntax.type", .syntax, .fixed(light: "#953800", dark: "#FFA657"), "Code color: types and constructors"),
        .init(.syntaxFunction, "syntax.function", .syntax, .fixed(light: "#8250DF", dark: "#D2A8FF"), "Code color: functions, methods, and commands"),
        .init(.syntaxTag, "syntax.tag", .syntax, .fixed(light: "#116329", dark: "#7EE787"), "Code color: JSX tags"),
        .init(.hubAction, "hub.action", .hub, .fixed(light: "#5284FF", dark: "#6699FF"), "Hub buttons, links, and selection"),
        .init(.hubActionHover, "hub.actionHover", .hub, .fixed(light: "#3D73F5", dark: "#7FA8FF"), "Hover state of Hub buttons"),
        .init(.hubActionTint, "hub.actionTint", .hub, .fixed(light: "#F7F9FF", dark: "#1C2233"), "Tint behind hovered outline buttons and links in the Hub"),
        .init(.hubBrand, "hub.brand", .hub, .fixed(light: "#6699FF", dark: "#6699FF"), "Brand mark color in the Hub"),
        .init(.hubCanvas, "hub.canvas", .hub, .fixed(light: "#FFFFFF", dark: "#151719"), "Hub window background"),
        .init(.hubSurface, "hub.surface", .hub, .fixed(light: "#F9FAFF", dark: "#1C1F24"), "Hub sidebar and cards"),
        .init(.hubNavHighlight, "hub.navHighlight", .hub, .fixed(light: "#F1F2FB", dark: "#262A31"), "Active and hovered sidebar row in the Hub"),
        .init(.hubModal, "hub.modal", .hub, .fixed(light: "#FFFFFF", dark: "#1F2227"), "Hub dialog surface"),
        .init(.hubModalBackdrop, "hub.modalBackdrop", .hub, .fixed(light: "#131419", dark: "#131419", lightAlpha: 0.52, darkAlpha: 0.52), "Dimming layer behind a Hub dialog"),
        .init(.hubBorder, "hub.border", .hub, .fixed(light: "#DCDFE6", dark: "#2F343B"), "Hub borders"),
        .init(.hubBorderSoft, "hub.borderSoft", .hub, .fixed(light: "#EAEBF0", dark: "#272B31"), "Soft Hub dividers"),
        .init(.hubTextPrimary, "hub.textPrimary", .hub, .fixed(light: "#131419", dark: "#F1F2F4"), "Hub titles and primary text"),
        .init(.hubTextSecondary, "hub.textSecondary", .hub, .fixed(light: "#404040", dark: "#C5C9CF"), "Hub descriptions"),
        .init(.hubTextTertiary, "hub.textTertiary", .hub, .fixed(light: "#808080", dark: "#8E949C"), "Hub metadata and placeholders"),
        .init(.hubMuted, "hub.muted", .hub, .fixed(light: "#8D8D97", dark: "#4B515A"), "Placeholder thumbnails and disabled fills in the Hub"),
        .init(.hubTextOnAction, "hub.textOnAction", .hub, .fixed(light: "#FFFFFF", dark: "#FFFFFF"), "Text drawn on the Hub action fill"),
        .init(.hubSuccess, "hub.success", .hub, .fixed(light: "#108D6F", dark: "#4CD6A9"), "Hub success text and marks"),
        .init(.hubSuccessBackground, "hub.successBackground", .hub, .fixed(light: "#D7EEE4", dark: "#123A30"), "Tint behind Hub success badges"),
        .init(.hubDangerTint, "hub.dangerTint", .hub, .fixed(light: "#FFF8F8", dark: "#33201F"), "Tint behind destructive rows in the Hub"),
        .init(.hubBadgeText, "hub.badgeText", .hub, .fixed(light: "#595959", dark: "#B8BDC4"), "Neutral badge text in the Hub"),
        .init(.hubBarTrack, "hub.barTrack", .hub, .fixed(light: "#E6E9F2", dark: "#2B3038"), "Chart bar track in the Hub"),
    ]

    /// Tokens that read as one control. A theme that changes some of them and not the rest
    /// usually looks broken (a recolored button whose hover state is still blue), so the report says so.
    static let families: [[PickyColorToken]] = [
        [.accent, .accentHover, .accentText, .accentSubtle],
        [.hubAction, .hubActionHover, .hubActionTint],
    ]
}
