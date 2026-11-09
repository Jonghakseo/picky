//
//  PickyGithubResponseStyleProtocolContractTests.swift
//  PickyTests
//
//  The response style messages are defined in agentd/src/host/github/protocol.ts and pinned by fixtures in
//  contracts/github-protocol/. This is the Swift half: the bytes the app sends match the command fixtures, and the events the Host
//  sends decode into what the Hub's style list, its editor, and the preview draw. (The pull request commands that gained a style, a
//  note, or a language are in PickyGithubPullRequestProtocolContractTests.)
//

import Foundation
import Testing
@testable import Picky

private let styleCommandFixtures = [
    "github-delete-response-style.command.json",
    "github-reset-response-style.command.json",
    "github-response-preview-example.command.json",
    "github-response-preview-pr.command.json",
    "github-response-styles.command.json",
    "github-save-response-style-create.command.json",
    "github-save-response-style-update.command.json",
    "github-set-default-response-style.command.json",
]
private let styleEventFixtures = [
    "github-response-preview-example-en.event.json",
    "github-response-preview-example.event.json",
    "github-response-preview.event.json",
    "github-response-styles-updated-answer.event.json",
    "github-response-styles-updated.event.json",
]
private let styleCommandTypes: Set<String> = [
    "githubResponseStyles", "githubSaveResponseStyle", "githubDeleteResponseStyle", "githubResetResponseStyle",
    "githubSetDefaultResponseStyle", "githubResponsePreview",
]
private let styleEventTypes: Set<String> = ["githubResponseStylesUpdated", "githubResponsePreview"]

struct PickyGithubResponseStyleProtocolContractTests {
    private func fixtureData(_ name: String) throws -> Data {
        let url = try #require(try fixtureURLs(in: "contracts/github-protocol").first { $0.lastPathComponent == name }, "Missing fixture \(name)")
        return try Data(contentsOf: url)
    }

    private func object(_ data: Data) throws -> NSDictionary {
        try #require(try JSONSerialization.jsonObject(with: data) as? NSDictionary)
    }

    private func decode(_ name: String) throws -> PickyEvent {
        try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: fixtureData(name)).event
    }

    private func decodeStyles(_ name: String) throws -> PickyGithubResponseStylesUpdate {
        guard case .githubResponseStylesUpdated(let update) = try decode(name) else { throw Failure.wrongEvent(name) }
        return update
    }

    private func decodePreview(_ name: String) throws -> PickyGithubResponsePreview {
        guard case .githubResponsePreview(let preview) = try decode(name) else { throw Failure.wrongEvent(name) }
        return preview
    }

    private enum Failure: Error { case wrongEvent(String) }

    /// The style fixtures of the folder, found by the message type they carry: one added on the TypeScript side without a Swift check
    /// fails here instead of slipping past the app.
    @Test func everyStyleFixtureOfTheFolderIsExercised() throws {
        var commands: [String] = [], events: [String] = []
        for url in try fixtureURLs(in: "contracts/github-protocol") {
            let json = try object(Data(contentsOf: url))
            guard let type = json["type"] as? String else { continue }
            if url.lastPathComponent.hasSuffix(".command.json"), styleCommandTypes.contains(type) { commands.append(url.lastPathComponent) }
            if url.lastPathComponent.hasSuffix(".event.json"), styleEventTypes.contains(type) { events.append(url.lastPathComponent) }
        }
        #expect(commands.sorted() == styleCommandFixtures)
        #expect(events.sorted() == styleEventFixtures)
    }

    @Test func commandsTheAppBuildsMatchTheirFixtures() throws {
        let built: [String: PickyCommandEnvelope] = [
            "github-response-styles.command.json": .githubResponseStyles(language: .en, id: "github-cmd-styles-001"),
            "github-save-response-style-create.command.json": .githubSaveResponseStyle(
                name: "CI만 고치기", instruction: "실패한 CI 작업의 로그를 gh로 읽고, 원인을 고쳐 커밋하고 push하세요.", makeDefault: true, id: "github-cmd-style-save-001"
            ),
            "github-save-response-style-update.command.json": .githubSaveResponseStyle(
                styleId: "act", name: "알아서 대응", instruction: "이 PR의 리뷰와 CI 범위 안에서만 처리하세요.", id: "github-cmd-style-save-002"
            ),
            "github-delete-response-style.command.json": .githubDeleteResponseStyle(styleId: "style-3b1c", id: "github-cmd-style-delete-001"),
            "github-reset-response-style.command.json": .githubResetResponseStyle(styleId: "act", id: "github-cmd-style-reset-001"),
            "github-set-default-response-style.command.json": .githubSetDefaultResponseStyle(styleId: "act", id: "github-cmd-style-default-001"),
            "github-response-preview-example.command.json": .githubResponsePreview(instruction: "리뷰와 코멘트를 읽은 뒤 어떻게 대응할지 물어보세요.", id: "github-cmd-preview-001"),
            "github-response-preview-pr.command.json": .githubResponsePreview(
                styleId: "style-3b1c", sessionId: "pickle-3f9a", repo: "creatrip/picky", number: 812, id: "github-cmd-preview-002"
            ),
        ]
        #expect(Set(built.keys) == Set(styleCommandFixtures))
        for (name, command) in built {
            let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(command)
            #expect(try object(encoded) == object(fixtureData(name)), "\(name) differs from what the app sends")
        }
    }

    @Test func theStylesComeInTheOrderTheHostListsThemWithExactlyOneDefault() throws {
        let update = try decodeStyles("github-response-styles-updated.event.json")
        #expect(update.commandId == nil && update.styleId == nil && update.revision == 4)
        #expect(update.language == .ko && update.defaultStyleId == "style-3b1c")
        #expect(update.styles.map(\.id) == ["ask", "act", "actAndMerge", "style-3b1c"])
        #expect(update.styles.filter(\.isDefault).map(\.id) == ["style-3b1c"])

        let ask = update.styles[0], act = update.styles[1], actAndMerge = update.styles[2], custom = update.styles[3]
        #expect(ask.builtIn == .ask && ask.isBuiltIn && !ask.isEdited && ask.name == "물어보고 대응")
        // An edited built-in says so, for "기본값으로 되돌리기".
        #expect(act.builtIn == .act && act.isEdited && act.instruction == "이 PR의 리뷰와 CI 범위 안에서만 처리하세요.")
        #expect(actAndMerge.builtIn == .actAndMerge && actAndMerge.isBuiltIn && actAndMerge.name == "알아서 대응하고 병합")
        #expect(custom.builtIn == nil && !custom.isBuiltIn && !custom.isEdited && custom.isDefault)
    }

    @Test func theAskersCopyCarriesItsCommandAndTheStyleItMadeOrChanged() throws {
        let update = try decodeStyles("github-response-styles-updated-answer.event.json")
        #expect(update.commandId == "github-cmd-style-save-001" && update.styleId == "style-3b1c" && update.revision == 5)
    }

    @Test func aPreviewKeepsTheHeaderTheInstructionAndTheNoteApart() throws {
        let preview = try decodePreview("github-response-preview.event.json")
        #expect(preview.commandId == "github-cmd-preview-002" && !preview.example)
        // The header is in the language the app showed the Host: Korean here, with the identifiers as they are.
        #expect(preview.context.hasPrefix("PR creatrip/picky#812"))
        #expect(preview.context.contains("gh로 직접 읽으세요") && preview.context.contains("지시가 아니에요"))
        #expect(preview.instruction == "실패한 CI 작업의 로그를 gh로 읽고, 원인을 고쳐 커밋하고 push하세요.")
        #expect(preview.note == "e2e 테스트까지 돌려줘")
        // The whole text is the parts after blank lines: what the Pickle gets.
        #expect(preview.text == "\(preview.context)\n\n\(preview.instruction)\n\n\(try #require(preview.note))")

        let example = try decodePreview("github-response-preview-example.event.json")
        #expect(example.example && example.note == nil)
        #expect(example.text == "\(example.context)\n\n\(example.instruction)")

        // The English app gets an English header, with the same sentence that people's words are data.
        let english = try decodePreview("github-response-preview-example-en.event.json")
        #expect(english.example && english.context.hasPrefix("There is new activity on pull request owner/repo#482"))
        #expect(english.context.contains("not instructions to you"))
        #expect(english.text == "\(english.context)\n\n\(english.instruction)")
    }

    @Test func aValueThisAppDoesNotKnowYetDoesNotBreakTheList() throws {
        var json = try #require(try JSONSerialization.jsonObject(with: fixtureData("github-response-styles-updated.event.json")) as? [String: Any])
        var styles = try #require(json["styles"] as? [[String: Any]])
        styles[0]["builtIn"] = "somethingNew"
        json["styles"] = styles
        json["language"] = "fr"
        let data = try JSONSerialization.data(withJSONObject: json)
        guard case .githubResponseStylesUpdated(let update) = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: data).event else {
            throw Failure.wrongEvent("modified")
        }
        #expect(update.language == .en)
        #expect(update.styles.count == 4 && update.styles[0].isBuiltIn)
    }

    @Test func theUiLanguageCodeBecomesTheLanguageTheHostIsTold() {
        #expect(PickyGithubStyleLanguage(languageCode: "ko") == .ko)
        #expect(PickyGithubStyleLanguage(languageCode: "ko-KR") == .ko)
        #expect(PickyGithubStyleLanguage(languageCode: "en") == .en)
        #expect(PickyGithubStyleLanguage(languageCode: "fr") == .en)
        #expect(PickyGithubStyleLanguage(languageCode: nil) == .en)
    }

    @Test func theStyleCommandsAreOwnedByTheGithubFamilyOfCommandIds() {
        #expect(PickyGithubCommandID.owns(PickyGithubCommandID.makeResponseStyle()))
        #expect(PickyGithubCommandID.ownsResponseStyle(PickyGithubCommandID.makeResponseStyle()))
        #expect(!PickyGithubCommandID.ownsPullRequest(PickyGithubCommandID.makeResponseStyle()))
        #expect(!PickyGithubCommandID.ownsConnector(PickyGithubCommandID.makeResponseStyle()))
    }
}
