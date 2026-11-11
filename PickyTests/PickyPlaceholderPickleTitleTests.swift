import Foundation
import Testing
@testable import Picky

/// The daemon and the phone replay the same file (`agentd/src/domain/pickle-placeholder-title.test.ts`),
/// so a change to the stored placeholder on one side fails on the others.
struct PickyPlaceholderPickleTitleTests {
    private struct Contract: Decodable {
        struct Placeholder: Decodable {
            let label: String
            let title: String
            let word: String
            let shown: String
        }

        let placeholders: [Placeholder]
        let otherTitles: [String]
    }

    private func loadContract() throws -> Contract {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let url = root.appendingPathComponent("contracts/pickle-placeholder-title/cases.json")
        return try JSONDecoder().decode(Contract.self, from: Data(contentsOf: url))
    }

    @Test func aPickleNobodyNamedIsShownWithTheAppsOwnWord() throws {
        let contract = try loadContract()
        #expect(!contract.placeholders.isEmpty)
        for entry in contract.placeholders {
            #expect(PickyPlaceholderPickleTitle.shown(entry.title, titleOrigin: nil, word: entry.word) == entry.shown, "\(entry.label)")
        }
    }

    @Test func aRealNameIsShownAsStored() throws {
        for title in try loadContract().otherTitles {
            #expect(PickyPlaceholderPickleTitle.shown(title, titleOrigin: nil, word: "새 피클") == title)
        }
        // A name the user typed stays as typed, even one that reads like the placeholder.
        #expect(PickyPlaceholderPickleTitle.shown("New Pickle · picky", titleOrigin: "user", word: "새 피클") == "New Pickle · picky")
    }
}
