// What the harness cannot take from the app: the string catalog, the settings, the Keychain and the log, and
// the SwiftUI color that an extracted enum also names.
import Foundation

enum L10n {
    nonisolated static func t(_ key: String, _ args: CVarArg...) -> String { ([key] + args.map { "\($0)" }).joined(separator: "|") }
}

struct Color { init(red: Double, green: Double, blue: Double) {} }
enum DS { enum Colors { static let accent = Color(red: 0, green: 0, blue: 0) } }

enum LocaleManager { nonisolated static var nonisolatedEffectiveLocale: Locale { Locale(identifier: "ko") } }
enum PickyMainAgentNamePolicy { static let defaultName = "Picky" }

struct PickySettings {
    var sttVocabulary = ""
    var sttIncludesContextTerms = true
}

enum GroqTranscriptionDefaults { static let baseURL = URL(string: "https://api.groq.com/openai")! }

enum AzureOpenAIKeychainStore {
    static func value(for key: String, environment: [String: String] = [:]) -> String? {
        guard let value = environment[key]?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
        return value
    }
}

struct PickyMeetingCopy { init(_ key: String, _ args: String...) {} }

enum PickyLog {
    enum Category { case latency }
    static func notice(_ category: Category, prefix: String, message: String) {}
}
