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

    /// The note field cuts what is typed or pasted at the Host's limit. The cut is in UTF-16 units, the Host's unit, and never leaves half
    /// of a surrogate pair behind: a character that does not fit whole goes, and a text within the limit is untouched.
    @Test func aClampCutsByUtf16UnitsWithoutSplittingASurrogatePair() {
        let limits = PickyGithubResponseStyleLimits.self
        #expect(limits.clamp("그대로 둬요", to: 500) == "그대로 둬요")
        #expect(limits.clamp("abcdef", to: 3) == "abc")
        // "😀" is two units: it fits whole or not at all.
        #expect(limits.clamp("a😀b", to: 2) == "a")
        #expect(limits.clamp("a😀b", to: 3) == "a😀")
        let long = String(repeating: "😀", count: 400)
        let cut = limits.clamp(long, to: limits.noteMax)
        #expect(limits.length(cut) == limits.noteMax && cut == String(repeating: "😀", count: 250))
        // An odd limit lands in the middle of a pair: one unit less is kept, and the result is still valid text.
        let odd = limits.clamp(long, to: 499)
        #expect(limits.length(odd) == 498 && odd == String(repeating: "😀", count: 249))
        #expect(limits.clamp("", to: 0).isEmpty)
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
