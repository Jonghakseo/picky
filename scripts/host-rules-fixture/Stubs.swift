// The names the compiled files use from the rest of the app. Only what the ledger looks at is here, with the app's own names.
import Foundation

enum L10n {
    static func t(_ key: String, _ arguments: any CVarArg...) -> String { key }
}

enum PickyRuntimeEnvironment {
    static let userDefaults = UserDefaults(suiteName: "picky-host-rules-fixture")!
}

struct PickyContextPacket {
    var source: String
    var displayTranscript: String?
    var screenshots: [Int]
}

enum PickyCommandType { case followUp, steer, other }
struct PickyCommandEnvelope {
    var type: PickyCommandType
    var context: PickyContextPacket?
}

struct PointerRequest {
    var id: String
    var contextId: String?
}
enum AnnotationMode: String { case replace, append, clear }
struct AnnotationRequest {
    var id: String
    var contextId: String?
    var mode: AnnotationMode
    var annotations: [Int]
}
enum PickyEvent {
    case pointerOverlayRequested(PointerRequest)
    case annotationOverlayRequested(AnnotationRequest)
    case other
}
