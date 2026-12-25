// Stand-ins for what the copied declarations touch and the recorded answers do not depend on.
import Foundation

enum L10n {
    static func t(_ key: String, _ arguments: CVarArg...) -> String { key }
}
struct PickySettings {
    var piBinaryPath = ""
    var piCodingAgentDir = ""
}
struct PickySettingsStore {
    func load() -> PickySettings { PickySettings() }
}
enum PickyCronJobClient {
    enum Failure: Error, Equatable {
        case rejected(code: String?, detail: String), timedOut, disconnected, failed(String)
    }
}
