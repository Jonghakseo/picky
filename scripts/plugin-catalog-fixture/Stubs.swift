// Stand-ins for what the copied declarations touch and the recorded answers do not depend on.
import Combine
import Foundation

enum L10n {
    static func t(_ key: String, _ arguments: CVarArg...) -> String { key }
}
enum AppBundleConfiguration {
    static let buildLabel: String? = nil
}
struct PickySettings {
    var piBinaryPath = ""
    var piCodingAgentDir = ""
}
struct PickySettingsStore {
    func load() -> PickySettings { PickySettings() }
}
enum PickyMainAgentNamePolicy {
    static let defaultName = "Picky"
}
struct PickyMainAgentIdentityStore {
    var displayName: String
}
enum PickyBundledPluginKind: String { case `extension`, skill, feature }
