// What the Markdown code names from the rest of the app: the log, and the Hub's colors, which a record never reads.
import SwiftUI

enum PickyLog {
    enum Category { case markdown }
    static func noticeRateLimited(_ category: Category, key: String, cooldown: TimeInterval, prefix: String, message: String) {}
}

enum PickyHubTheme {
    enum Colors {
        static let textPrimary = Color.primary, textSecondary = Color.primary, textTertiary = Color.primary, action = Color.primary, navHighlight = Color.primary
    }
}
