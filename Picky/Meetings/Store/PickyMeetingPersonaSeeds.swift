//
//  PickyMeetingPersonaSeeds.swift
//  Picky
//
//  The six personas a virtual meeting's list starts with (docs/virtual-meeting-plan.md 3.5), in the user's language. The store offers
//  them to the Host on each connection and the Host takes them the first time only (`seedMeetingPersonas`): from then on they are the
//  user's own to edit or delete, and a deleted one does not come back. The words are the mockup's
//  (.agents/skills/picky-swift-ui-mockup/references/virtual-meeting/).
//

import Foundation

enum PickyMeetingPersonaSeeds {
    private struct Seed {
        let key: String
        let opens: PickyMeetingPersonaOpens
        let hasFeedback: Bool
    }

    /// In the order the list shows them. The thinking partner and the investor hear the user first; the others open with a question.
    private static let seeds: [Seed] = [
        Seed(key: "partner", opens: .me, hasFeedback: false),
        Seed(key: "devil", opens: .persona, hasFeedback: true),
        Seed(key: "socrates", opens: .persona, hasFeedback: false),
        Seed(key: "interviewer", opens: .persona, hasFeedback: true),
        Seed(key: "investor", opens: .me, hasFeedback: false),
        Seed(key: "customer", opens: .persona, hasFeedback: false),
    ]

    /// The starting personas in the language the app shows now. Empty when the strings are missing from the catalog (L10n answers
    /// the key itself): the Host takes the seeds only once, so a list of keys must never reach it.
    static func current() -> [PickyMeetingPersonaInput] {
        var personas: [PickyMeetingPersonaInput] = []
        for seed in seeds {
            let prefix = "hub.meetings.virtual.seed.\(seed.key)"
            let name = L10n.t("\(prefix).name")
            let description = L10n.t("\(prefix).description")
            let feedback = seed.hasFeedback ? L10n.t("\(prefix).feedback") : ""
            guard name != "\(prefix).name", description != "\(prefix).description", feedback != "\(prefix).feedback" else { return [] }
            personas.append(PickyMeetingPersonaInput(name: name, description: description, opens: seed.opens, feedback: feedback))
        }
        return personas
    }
}
