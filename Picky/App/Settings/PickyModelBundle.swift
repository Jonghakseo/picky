//
//  PickyModelBundle.swift
//  Picky
//
//  One choice that sets every model Picky uses: the main agent, new Pickles,
//  the three Task levels, and the model meeting notes run with (the bundle's
//  fast model). The daemon gives a new user the bundle of the
//  first account they connect; `contracts/core-settings/model-bundles.json`,
//  generated from `agentd/src/domain/model-bundles.ts`, keeps both sides equal.
//

import Foundation

/// The model choices a bundle sets. Patterns are `provider/model`; empty is automatic.
struct PickyModelChoices: Equatable {
    var mainModelPattern: String
    var mainThinkingLevel: PickyMainAgentThinkingLevel
    var pickleModelPattern: String
    var pickleThinkingLevel: PickyPickleAgentThinkingLevel
    var taskModels: PickyTaskModelPresetSettings
    /// Empty follows the Task fast level, so it reads the same as the fast model itself.
    var meetingNotesModelPattern: String

    init(
        mainModelPattern: String = "",
        mainThinkingLevel: PickyMainAgentThinkingLevel = .off,
        pickleModelPattern: String = "",
        pickleThinkingLevel: PickyPickleAgentThinkingLevel = .automatic,
        taskModels: PickyTaskModelPresetSettings = .automatic,
        meetingNotesModelPattern: String = ""
    ) {
        self.mainModelPattern = mainModelPattern
        self.mainThinkingLevel = mainThinkingLevel
        self.pickleModelPattern = pickleModelPattern
        self.pickleThinkingLevel = pickleThinkingLevel
        self.taskModels = taskModels
        self.meetingNotesModelPattern = meetingNotesModelPattern
    }

    init(_ settings: PickySettings) {
        self.init(
            mainModelPattern: settings.mainAgentModelPattern,
            mainThinkingLevel: settings.mainAgentThinkingLevel,
            pickleModelPattern: settings.pickleAgentModelPattern,
            pickleThinkingLevel: settings.pickleAgentThinkingLevel,
            taskModels: settings.taskModelPresets,
            meetingNotesModelPattern: settings.meetingNotesModelPattern
        )
    }

    var normalized: PickyModelChoices {
        var copy = self
        copy.mainModelPattern = mainModelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.pickleModelPattern = pickleModelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.taskModels = taskModels.normalized
        copy.meetingNotesModelPattern = meetingNotesModelPattern.trimmingCharacters(in: .whitespacesAndNewlines)
        return copy
    }

    /// An empty meeting notes model runs the Task fast level's model, so it counts as that model
    /// when matching a bundle. Someone who picked a bundle before meeting notes had a setting of
    /// their own still sees that bundle.
    var resolvingMeetingNotesModel: PickyModelChoices {
        var copy = normalized
        if copy.meetingNotesModelPattern.isEmpty { copy.meetingNotesModelPattern = copy.taskModels.fast.modelPattern }
        return copy
    }

    /// Which bundle these choices match; `.custom` once any value differs from every bundle.
    var bundle: PickyModelBundle {
        let current = resolvingMeetingNotesModel
        return PickyModelBundle.selectable.first { $0.choices == current } ?? .custom
    }

    func apply(to settings: inout PickySettings) {
        settings.mainAgentModelPattern = mainModelPattern
        settings.mainAgentThinkingLevel = mainThinkingLevel
        settings.pickleAgentModelPattern = pickleModelPattern
        settings.pickleAgentThinkingLevel = pickleThinkingLevel
        settings.taskModelPresets = taskModels
        settings.meetingNotesModelPattern = meetingNotesModelPattern
    }
}

/// `anthropic` is the Claude subscription login and `openai-codex` the ChatGPT one. The main
/// agent's reasoning stays off, which Pi raises to the lowest level the model supports.
enum PickyModelBundle: Hashable, CaseIterable {
    case automatic
    case claudeSubscription
    case openAISubscription
    /// The choices match no bundle. Shown only as the current state, never applied.
    case custom

    static let selectable: [PickyModelBundle] = [.automatic, .claudeSubscription, .openAISubscription]

    var choices: PickyModelChoices? {
        switch self {
        case .automatic:
            return PickyModelChoices()
        case .claudeSubscription:
            return Self.choices("anthropic", main: "claude-opus-5-6", pickle: "claude-opus-5-6",
                                fast: "claude-haiku-5-5", balanced: "claude-opus-5-6", powerful: "claude-opus-5-6")
        case .openAISubscription:
            return Self.choices("openai-codex", main: "gpt-6.3-astra", pickle: "gpt-6.3-astra",
                                fast: "gpt-6-luna", balanced: "gpt-6.3-astra", powerful: "gpt-6.3-astra")
        case .custom:
            return nil
        }
    }

    private static func choices(
        _ provider: String,
        main: String,
        pickle: String,
        fast: String,
        balanced: String,
        powerful: String
    ) -> PickyModelChoices {
        PickyModelChoices(
            mainModelPattern: "\(provider)/\(main)",
            mainThinkingLevel: .off,
            pickleModelPattern: "\(provider)/\(pickle)",
            pickleThinkingLevel: .medium,
            taskModels: PickyTaskModelPresetSettings(
                fast: PickyTaskModelPresetSetting(modelPattern: "\(provider)/\(fast)", thinkingLevel: .high),
                balanced: PickyTaskModelPresetSetting(modelPattern: "\(provider)/\(balanced)", thinkingLevel: .medium),
                powerful: PickyTaskModelPresetSetting(modelPattern: "\(provider)/\(powerful)", thinkingLevel: .high)
            ),
            meetingNotesModelPattern: "\(provider)/\(fast)"
        )
    }
}
