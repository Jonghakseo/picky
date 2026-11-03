//
//  PickyGithubResponseStyleStoreTests.swift
//  PickyTests
//
//  How the app keeps the Host's response styles and talks to it about them (docs/github-connector-plan.md 11.8): the language the app
//  tells the Host (it decides the text of an unedited built-in style), which answer belongs to which command of the editor, the
//  preview that is kept when two are in flight, and the popover's request for an editor.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyGithubResponseStyleStoreTests {
    private final class Recorder {
        var sent: [PickyCommandEnvelope] = []
        var language: PickyGithubStyleLanguage = .ko
    }

    private func makeStore(_ recorder: Recorder) -> PickyGithubResponseStyleStore {
        PickyGithubResponseStyleStore(environment: .init(
            send: { recorder.sent.append($0) },
            log: { _ in },
            language: { recorder.language }
        ))
    }

    private func styles(
        revision: Int = 1, commandId: String? = nil, styleId: String? = nil, defaultStyleId: String = "ask",
        extra: [PickyGithubResponseStyle] = []
    ) -> PickyGithubResponseStylesUpdate {
        PickyGithubResponseStylesUpdate(
            commandId: commandId, styleId: styleId, revision: revision, language: .ko, defaultStyleId: defaultStyleId,
            styles: [
                PickyGithubResponseStyle(id: "ask", name: "물어보고 대응", instruction: "물어보세요.", builtIn: .ask, isDefault: defaultStyleId == "ask"),
                PickyGithubResponseStyle(id: "act", name: "알아서 대응", instruction: "처리하세요.", builtIn: .act, isDefault: defaultStyleId == "act"),
            ] + extra
        )
    }

    private func custom(_ id: String, _ name: String, isDefault: Bool = false) -> PickyGithubResponseStyle {
        PickyGithubResponseStyle(id: id, name: name, instruction: "고치세요.", builtIn: nil, isDefault: isDefault)
    }

    // MARK: Language

    @Test func theHostIsToldTheAppsLanguageOnConnectAndAgainOnlyWhenItChanges() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        store.connected()
        // Nothing changed: the Host already has it.
        store.languageMayHaveChanged()
        await store.settleForTesting()
        #expect(recorder.sent.map(\.type) == [.githubResponseStyles] && recorder.sent.map(\.language) == [.ko])

        recorder.language = .en
        store.languageMayHaveChanged()
        await store.settleForTesting()
        #expect(recorder.sent.map(\.language) == [.ko, .en])
    }

    @Test func aReconnectTellsTheNewHostAgain() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        store.connected()
        store.disconnected()
        store.connected()
        await store.settleForTesting()
        #expect(recorder.sent.count == 2)
    }

    // MARK: The list

    @Test func theListIsWhatTheHostLastSaidAndAnOlderOneDoesNotReplaceIt() {
        let store = makeStore(Recorder())
        store.apply(styles(revision: 3, defaultStyleId: "act"))
        #expect(store.styles.map(\.id) == ["ask", "act"] && store.defaultStyleID == "act")
        store.apply(styles(revision: 2, defaultStyleId: "ask"))
        #expect(store.defaultStyleID == "act")
        store.disconnected()
        #expect(store.styles.isEmpty)
    }

    // MARK: Commands of the editor

    @Test func aSaveIsAnsweredWithTheStyleTheHostCreated() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let id = store.save(styleID: nil, name: "CI만 고치기", instruction: "고치세요.", makeDefault: true)
        await store.settleForTesting()
        let command = recorder.sent[0]
        #expect(command.id == id && command.type == .githubSaveResponseStyle)
        #expect(command.name == "CI만 고치기" && command.instruction == "고치세요." && command.makeDefault == true && command.styleId == nil)

        store.apply(styles(revision: 2, commandId: id, styleId: "style-1", extra: [custom("style-1", "CI만 고치기")]))
        #expect(store.lastResult == .init(commandID: id, outcome: .saved(styleID: "style-1")))
    }

    @Test func aRefusalReachesTheCommandThatWasRefusedWithItsReason() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let id = store.save(styleID: nil, name: "물어보고 대응", instruction: "x", makeDefault: false)
        await store.settleForTesting()
        #expect(store.handleError(commandID: id, code: "githubStyleNameTaken", message: "taken") == true)
        #expect(store.lastResult == .init(commandID: id, outcome: .failed(.nameTaken)))
        // Another part of the app's commands is not ours to answer.
        #expect(store.handleError(commandID: "github-pr-cmd-1", code: "githubInvalid", message: "") == false)
    }

    @Test func resetDeleteAndDefaultEachEndWithTheirOwnOutcome() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let reset = store.reset(styleID: "act")
        let delete = store.delete(styleID: "style-1")
        let makeDefault = store.setDefault(styleID: "ask")
        await store.settleForTesting()
        #expect(recorder.sent.map(\.type) == [.githubResetResponseStyle, .githubDeleteResponseStyle, .githubSetDefaultResponseStyle])
        store.apply(styles(revision: 2, commandId: reset, styleId: "act"))
        #expect(store.lastResult?.outcome == .reset(styleID: "act"))
        store.apply(styles(revision: 3, commandId: delete))
        #expect(store.lastResult?.outcome == .deleted)
        store.apply(styles(revision: 4, commandId: makeDefault, styleId: "ask"))
        #expect(store.lastResult?.outcome == .defaultSet)
    }

    @Test func aCommandThatCouldNotBeSentFailsInsteadOfWaitingForever() async {
        struct Unreachable: Error {}
        let store = PickyGithubResponseStyleStore(environment: .init(send: { _ in throw Unreachable() }, log: { _ in }))
        let id = store.save(styleID: nil, name: "a", instruction: "b", makeDefault: false)
        for _ in 0..<100 where store.lastResult == nil { try? await Task.sleep(for: .milliseconds(10)) }
        #expect(store.lastResult == .init(commandID: id, outcome: .failed(.other)))
    }

    // MARK: Preview

    @Test func onlyTheNewestPreviewIsKeptWhenAnOlderAnswerArrivesLate() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        store.requestPreview(instruction: "첫 번째")
        store.requestPreview(instruction: "두 번째")
        await store.settleForTesting()
        func answer(_ command: PickyCommandEnvelope, _ text: String) -> PickyGithubResponsePreview {
            PickyGithubResponsePreview(commandId: command.id, text: "header\n\n\(text)", context: "header", instruction: text, note: nil, example: true)
        }
        store.apply(answer(recorder.sent[1], "두 번째"))
        store.apply(answer(recorder.sent[0], "첫 번째"))
        #expect(store.preview?.instruction == "두 번째")
        #expect(recorder.sent.allSatisfy { $0.instruction != nil && $0.styleId == nil })
    }

    // MARK: Editor requests

    @Test func theEditorTheyAskedForOpensOnceWhenTheCardShows() {
        let store = makeStore(Recorder())
        #expect(store.takeEditorRequest() == nil)
        store.requestEditor(.style(id: "act"))
        #expect(store.takeEditorRequest() == .style(id: "act"))
        #expect(store.takeEditorRequest() == nil)
    }
}
