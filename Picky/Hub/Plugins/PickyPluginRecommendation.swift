import Foundation

/// App-shipped editorial advice. IDs identify a decision, not an app release:
/// keeping a plugin suppresses this advice until a genuinely new decision exists.
struct PickyPluginRecommendation: Equatable, Identifiable {
    let id: String
    let pluginID: String
    /// The plugin that takes over the old one's job. `nil` means Picky already ships the capability,
    /// so the advice is only to remove the old plugin; there is nothing to install first.
    let replacementID: String?
    let reasonKey: String

    init(id: String, pluginID: String, replacementID: String? = nil, reasonKey: String) {
        self.id = id
        self.pluginID = pluginID
        self.replacementID = replacementID
        self.reasonKey = reasonKey
    }

    static let generativeUI = PickyPluginRecommendation(
        id: "generative-ui-to-excalidraw-v1",
        pluginID: "generative-ui",
        replacementID: "excalidraw",
        reasonKey: "hub.plugins.recommendation.generativeUI.reason"
    )
    /// Chrome DevTools is retired in favor of the bundled `picky-chrome` skill, which Picky operates itself.
    static let chromeCDP = PickyPluginRecommendation(
        id: "chrome-cdp-to-picky-chrome-v1",
        pluginID: "chrome-cdp",
        replacementID: "picky-chrome",
        reasonKey: "hub.plugins.recommendation.chromeCDP.reason"
    )
    /// Picky's own `ask_user_question` tool serves Pickles and the main agent, so the package adds nothing.
    static let askUserQuestion = PickyPluginRecommendation(
        id: "ask-user-question-builtin-v1",
        pluginID: "ask-user-question",
        reasonKey: "hub.plugins.recommendation.builtIn.askUserQuestion.reason"
    )
    /// Pickles bundle Enhanced Bash; an installed copy is filtered out of Pickles and unused by the main agent.
    static let enhancedBash = PickyPluginRecommendation(
        id: "enhanced-bash-builtin-v1",
        pluginID: "enhanced-bash",
        reasonKey: "hub.plugins.recommendation.builtIn.enhancedBash.reason"
    )
    /// Same reasoning as Enhanced Bash. A new id so people who kept Bash Async under the old
    /// "switch to Enhanced Bash" advice see this decision.
    static let bashAsync = PickyPluginRecommendation(
        id: "bash-async-builtin-v1",
        pluginID: "bash-async",
        reasonKey: "hub.plugins.recommendation.builtIn.bashAsync.reason"
    )
    static let subagent = PickyPluginRecommendation(
        id: "subagent-builtin-v1",
        pluginID: "subagent",
        reasonKey: "hub.plugins.recommendation.builtIn.subagent.reason"
    )
    /// Picky names Pickles itself (Settings > Models > Pickle names); an installed copy is left out of Picky's sessions.
    static let autoName = PickyPluginRecommendation(
        id: "auto-name-builtin-v1",
        pluginID: "auto-name",
        reasonKey: "hub.plugins.recommendation.builtIn.autoName.reason"
    )
    /// Picky has memory itself in the main agent, Pickles, and Tasks, on the same files. Its sessions leave an
    /// installed copy out; only a Pi CLI still gets its memory tools from the package.
    static let memoryLayer = PickyPluginRecommendation(
        id: "memory-layer-builtin-v1",
        pluginID: "memory-layer",
        reasonKey: "hub.plugins.recommendation.builtIn.memoryLayer.reason"
    )
    static let current: [PickyPluginRecommendation] = [
        .generativeUI, .chromeCDP, .askUserQuestion, .enhancedBash, .bashAsync, .subagent, .autoName, .memoryLayer
    ]
}

/// Rendered from the same catalog items used by installation and removal.
struct PickyHubPluginRecommendation: Identifiable, Equatable {
    let recommendation: PickyPluginRecommendation
    let current: PickyHubPluginItem
    /// `nil` when the advice is to remove the plugin without installing anything else.
    let replacement: PickyHubPluginItem?

    var id: String { recommendation.id }
    var isBusy: Bool { current.isBusy || replacement?.isBusy == true }
    var errorMessage: String? { current.errorMessage ?? replacement?.errorMessage }
    var canInstallReplacement: Bool {
        guard let replacement else { return false }
        return current.isInstalled && !isBusy && replacement.canInstall
    }
    var canRemoveCurrent: Bool {
        guard let replacement else { return current.canRemove && !isBusy }
        return current.canRemove && replacement.isInstalled && !isBusy
            && replacement.errorMessage == nil && replacement.conflicts.isEmpty
    }
    var needsReplacementAttention: Bool {
        !isBusy && !canInstallReplacement && !canRemoveCurrent
    }
}
