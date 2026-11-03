//
//  PickyHubGithubStylePresentationTests.swift
//  PickyTests
//
//  What makes a draft response style acceptable in the Hub editor, and what a row of the card's list says. The limits are the Host's
//  (agentd/src/host/github/): a draft the editor lets through is never refused for its length or its name.
//

import Foundation
import Testing
@testable import Picky

struct PickyHubGithubStylePresentationTests {
    private func problems(name: String = "CI만 고치기", instruction: String = "CI를 고치세요.", others: [String] = ["물어보고 대응", "알아서 대응"]) -> [PickyGithubStyleDraft.Problem] {
        PickyGithubStyleDraft.problems(name: name, instruction: instruction, otherNames: others)
    }

    @Test func aNamedStyleWithAnInstructionIsAcceptable() {
        #expect(problems().isEmpty)
    }

    @Test func aNameIsTakenWhenAnotherStyleHasItWhateverTheCaseOrTheSpaces() {
        #expect(problems(name: "  물어보고 대응 ") == [.nameTaken])
        #expect(problems(name: "ask first", others: ["Ask First"]) == [.nameTaken])
        // Its own name is not "another" style's: editing a style and keeping the name is fine.
        #expect(problems(name: "알아서 대응", others: ["물어보고 대응"]).isEmpty)
    }

    @Test func emptyOrTooLongFieldsAreFoundInTheOrderTheyAreDrawn() {
        #expect(problems(name: "   ", instruction: "\n") == [.emptyName, .emptyInstruction])
        #expect(problems(name: String(repeating: "a", count: 41)) == [.nameTooLong])
        #expect(problems(name: String(repeating: "a", count: 40)).isEmpty)
        #expect(problems(instruction: String(repeating: "a", count: 2001)) == [.instructionTooLong])
        #expect(problems(instruction: String(repeating: "a", count: 2000)).isEmpty)
    }

    @Test func lengthsAreCountedTheWayTheHostCountsThem() {
        // The Host counts UTF-16 units: 20 emoji are 40 units and fit, 21 are 42 units and do not, though each is one character.
        #expect(problems(name: String(repeating: "🙂", count: 20)).isEmpty)
        #expect(problems(name: String(repeating: "🙂", count: 21)) == [.nameTooLong])
    }

    @Test func aRowShowsTheInstructionOnOneLineAndMarksTheDefault() {
        let style = PickyGithubResponseStyle(id: "ask", name: "물어보고 대응", instruction: "리뷰를 읽고,\n\n물어보세요.  ", builtIn: .ask, isDefault: true)
        let row = PickyHubGithubStyleRow.make(style)
        #expect(row.preview == "리뷰를 읽고, 물어보세요." && row.isDefault)
        #expect(!row.accessibilityValue.isEmpty)
        let other = PickyHubGithubStyleRow.make(PickyGithubResponseStyle(id: "x", name: "x", instruction: "y", builtIn: nil, isDefault: false))
        #expect(other.accessibilityValue.isEmpty)
    }

    @Test func aRefusalOfASaveForATakenNameSaysTheSameAsTheFieldDoes() {
        let field = PickyGithubStyleDraft.message(for: PickyGithubStyleDraft.Problem.nameTaken)
        #expect(PickyGithubStyleDraft.message(for: PickyGithubStyleFailure.nameTaken) == field)
        #expect(PickyGithubStyleDraft.message(for: PickyGithubStyleFailure.other) != field)
    }
}
