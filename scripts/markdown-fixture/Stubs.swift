// What the Markdown code names from the rest of the app: the log, and the colors, each a gray of its own so that a record can say
// which one a text was drawn with.
import AppKit
import SwiftUI

enum PickyLog {
    enum Category { case markdown }
    static func noticeRateLimited(_ category: Category, key: String, cooldown: TimeInterval, prefix: String, message: String) {}
}

enum Named {
    private static var names: [String] = []

    static func color(_ name: String) -> Color {
        if !names.contains(name) { names.append(name) }
        return Color(.sRGB, white: Double(names.firstIndex(of: name)! + 1) / 255)
    }

    static func name(of color: NSColor?) -> String {
        guard let color = color?.usingColorSpace(.sRGB) else { return "" }
        let name = names[Int((color.redComponent * 255).rounded()) - 1]
        return color.alphaComponent > 0.999 ? name : "\(name) \((color.alphaComponent * 100).rounded() / 100)"
    }
}

enum DS {
    enum Colors {
        static let textPrimary = Named.color("ds-color-text-primary"), textSecondary = Named.color("ds-color-text-secondary")
        static let textTertiary = Named.color("ds-color-text-tertiary"), textBody = Named.color("ds-color-text-body")
        static let borderStrong = Named.color("ds-color-border-strong"), borderSubtle = Named.color("ds-color-border-subtle")
        static let surface2 = Named.color("ds-color-surface2"), surface3 = Named.color("ds-color-surface3")
        static let link = Named.color("ds-color-link"), codeText = Named.color("ds-color-code-text")
        enum CodeBlock {
            static let background = Named.color("ds-color-code-block-background"), border = Named.color("ds-color-code-block-border")
            static let text = Named.color("ds-color-code-block-text")
        }
    }
}

enum PickyHubTheme {
    typealias Typography = HubTypography
    enum Spacing { static let related: CGFloat = 8 }
    enum Colors {
        static let textPrimary = Named.color("picky-hub-color-text-primary"), textSecondary = Named.color("picky-hub-color-text-secondary")
        static let textTertiary = Named.color("picky-hub-color-text-tertiary"), textBody = Named.color("picky-hub-color-text-body")
        static let border = Named.color("picky-hub-color-border"), borderSoft = Named.color("picky-hub-color-border-soft")
        static let navHighlight = Named.color("picky-hub-color-nav-highlight"), action = Named.color("picky-hub-color-action")
        static let link = Named.color("picky-hub-color-link"), codeText = Named.color("picky-hub-color-code-text")
    }
}
