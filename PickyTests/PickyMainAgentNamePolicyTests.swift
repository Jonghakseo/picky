import Foundation
import Testing
@testable import Picky

/// The TypeScript twin (`agentd/src/domain/main-agent-name.ts`) replays the same
/// fixture, so a drift between the two validators fails on one side.
struct PickyMainAgentNamePolicyTests {
    private struct Fixture: Decodable {
        struct Case: Decodable {
            let label: String
            let input: String
            let normalized: String?
            let error: String?
        }

        let cases: [Case]
    }

    private func loadFixture() throws -> Fixture {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let url = root.appendingPathComponent("contracts/main-agent-name/cases.json")
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }

    @Test func sharedFixtureProducesTheSameNormalizedNameOrErrorAsTheTypeScriptPolicy() throws {
        let fixture = try loadFixture()
        #expect(!fixture.cases.isEmpty)
        for fixtureCase in fixture.cases {
            if let expected = fixtureCase.normalized {
                let actual = try? PickyMainAgentNamePolicy.normalize(fixtureCase.input)
                #expect(actual == expected, "\(fixtureCase.label)")
            } else if let expectedError = fixtureCase.error {
                do {
                    let value = try PickyMainAgentNamePolicy.normalize(fixtureCase.input)
                    Issue.record("\(fixtureCase.label) should be rejected but produced \(value.count) characters")
                } catch let error as PickyMainAgentNamePolicy.ValidationError {
                    #expect(error.rawValue == expectedError, "\(fixtureCase.label)")
                } catch {
                    Issue.record("\(fixtureCase.label) threw an unexpected error")
                }
            } else {
                Issue.record("\(fixtureCase.label) has neither normalized nor error")
            }
        }
    }

    @Test func malformedStoredNamesDisplayAsThePickyDefault() {
        #expect(PickyMainAgentNamePolicy.displayName(nil) == "Picky")
        #expect(PickyMainAgentNamePolicy.displayName("") == "Picky")
        #expect(PickyMainAgentNamePolicy.displayName("Lu\nmi") == "Picky")
        #expect(PickyMainAgentNamePolicy.displayName(String(repeating: "가", count: 25)) == "Picky")
        #expect(PickyMainAgentNamePolicy.displayName("  루미 ") == "루미")
    }

    @Test func reservedWordsAndDuplicatesAreAllowedBecauseTheNameIsNotAnAuthority() throws {
        #expect(try PickyMainAgentNamePolicy.normalize("Picky") == "Picky")
        #expect(try PickyMainAgentNamePolicy.normalize("Pickle") == "Pickle")
    }

    @Test func deleteControlIsRejectedLikeOtherControls() {
        #expect(throws: PickyMainAgentNamePolicy.ValidationError.invalidCharacters) {
            try PickyMainAgentNamePolicy.normalize("Lu\u{7F}mi")
        }
    }
}
