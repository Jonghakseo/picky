//
//  PickyHubGithubStylePresentation.swift
//  Picky
//
//  What the GitHub card's "대응 방식" section and its editor decide (docs/github-connector-plan.md 11.8): one row of the list, and what
//  makes a draft style acceptable. Pure, so each case is checked without drawing anything. The Host holds the same limits; checking
//  them here keeps a name or instruction that it would refuse from ever being sent.
//

import Foundation

/// One row of the card's list of response styles.
struct PickyHubGithubStyleRow: Equatable, Identifiable {
    let id: String
    let name: String
    /// The instruction on one line.
    let preview: String
    let isDefault: Bool

    /// What a screen reader says: the action first, then whether it is the default.
    var accessibilityLabel: String { L10n.t("hub.github.styles.row.accessibility", name) }
    var accessibilityValue: String { isDefault ? L10n.t("hub.github.styles.default") : "" }

    static func make(_ style: PickyGithubResponseStyle) -> PickyHubGithubStyleRow {
        PickyHubGithubStyleRow(
            id: style.id, name: style.name, preview: PickyGithubPopoverPresentation.oneLine(style.instruction), isDefault: style.isDefault
        )
    }
}

/// A style as the editor has it before saving.
nonisolated enum PickyGithubStyleDraft {
    enum Problem: Equatable {
        case emptyName, nameTooLong, nameTaken
        case emptyInstruction, instructionTooLong
    }

    /// Everything wrong with the draft, in the order the fields are drawn. `otherNames` are the other styles' names: a name is taken
    /// when another style has it, without regard to case or to the spaces around it.
    static func problems(name: String, instruction: String, otherNames: [String]) -> [Problem] {
        var found: [Problem] = []
        let cleanName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let nameLength = PickyGithubResponseStyleLimits.length(cleanName)
        if nameLength == 0 {
            found.append(.emptyName)
        } else if nameLength > PickyGithubResponseStyleLimits.nameMax {
            found.append(.nameTooLong)
        } else if otherNames.contains(where: { $0.trimmingCharacters(in: .whitespacesAndNewlines).caseInsensitiveCompare(cleanName) == .orderedSame }) {
            found.append(.nameTaken)
        }
        let instructionLength = PickyGithubResponseStyleLimits.length(instruction.trimmingCharacters(in: .whitespacesAndNewlines))
        if instructionLength == 0 {
            found.append(.emptyInstruction)
        } else if instructionLength > PickyGithubResponseStyleLimits.instructionMax {
            found.append(.instructionTooLong)
        }
        return found
    }

    /// The line under the field for a problem. An empty field is only called out once the user has been in it.
    static func message(for problem: Problem) -> String {
        switch problem {
        case .emptyName: L10n.t("hub.github.styles.problem.emptyName")
        case .nameTooLong: L10n.t("hub.github.styles.problem.nameTooLong")
        case .nameTaken: L10n.t("hub.github.styles.problem.nameTaken")
        case .emptyInstruction: L10n.t("hub.github.styles.problem.emptyInstruction")
        case .instructionTooLong: L10n.t("hub.github.styles.problem.instructionTooLong")
        }
    }

    /// What the Host's refusal of a save says.
    static func message(for failure: PickyGithubStyleFailure) -> String {
        switch failure {
        case .nameTaken: L10n.t("hub.github.styles.problem.nameTaken")
        case .notFound: L10n.t("hub.github.styles.failure.notFound")
        case .invalid, .other: L10n.t("hub.github.styles.failure.other")
        }
    }
}
