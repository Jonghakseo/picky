// What the harness cannot take from the app: the string catalog, and one enum whose app version also names SwiftUI colors.
import Foundation

enum L10n {
    nonisolated static func t(_ key: String, _ args: CVarArg...) -> String { ([key] + args.map { "\($0)" }).joined(separator: "|") }
}

enum PickyAnnotationPaletteRole: String, Codable, Equatable, CaseIterable, Sendable {
    case signalYellow
    case actionBlue
}
