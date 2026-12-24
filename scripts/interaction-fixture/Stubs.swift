// What the harness cannot take from the app: the string catalog, the settings, the Keychain and the log, and one enum whose app version
// also names SwiftUI colors.
import Foundation

enum L10n {
    nonisolated static func t(_ key: String, _ args: CVarArg...) -> String { ([key] + args.map { "\($0)" }).joined(separator: "|") }
}

enum PickyAnnotationPaletteRole: String, Codable, Equatable, CaseIterable, Sendable {
    case signalYellow
    case actionBlue
}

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
