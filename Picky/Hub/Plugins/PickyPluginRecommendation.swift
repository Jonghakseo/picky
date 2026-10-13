import Foundation

/// App-shipped editorial advice. IDs identify a decision, not an app release:
/// keeping a plugin suppresses this advice until a genuinely new decision exists.
struct PickyPluginRecommendation: Equatable, Identifiable {
    let id: String
    let pluginID: String
    let replacementID: String
    let reasonKey: String

    static let generativeUI = PickyPluginRecommendation(
        id: "generative-ui-to-excalidraw-v1",
        pluginID: "generative-ui",
        replacementID: "excalidraw",
        reasonKey: "hub.plugins.recommendation.generativeUI.reason"
    )
    static let current: [PickyPluginRecommendation] = [.generativeUI]
}

/// Rendered from the same catalog items used by installation and removal.
struct PickyHubPluginRecommendation: Identifiable, Equatable {
    let recommendation: PickyPluginRecommendation
    let current: PickyHubPluginItem
    let replacement: PickyHubPluginItem

    var id: String { recommendation.id }
    var isBusy: Bool { current.isBusy || replacement.isBusy }
    var errorMessage: String? { current.errorMessage ?? replacement.errorMessage }
    var canInstallReplacement: Bool {
        current.isInstalled && !isBusy && replacement.canInstall
    }
    var canRemoveCurrent: Bool {
        current.canRemove && replacement.isInstalled && !isBusy
            && replacement.errorMessage == nil && replacement.conflicts.isEmpty
    }
    var needsReplacementAttention: Bool {
        !isBusy && !canInstallReplacement && !canRemoveCurrent
    }
}
