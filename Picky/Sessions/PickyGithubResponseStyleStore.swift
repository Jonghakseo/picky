//
//  PickyGithubResponseStyleStore.swift
//  Picky
//
//  The app's side of the GitHub "대응 방식" (response styles, docs/github-connector-plan.md 11.8): the instruction a Pickle gets
//  after Picky's own header when a pull request's activity is handed to it. The Host keeps the styles and builds every message; this
//  store lists what it sends (`githubResponseStylesUpdated`), sends the edits the Hub dialog makes as commands, and asks the Host for
//  the exact text a hand-off would send (`githubResponsePreview`) so the dialog never assembles a message itself.
//
//  Two surfaces read it: the Hub card (the list and its editor) and the PR popover (the picker and the hand-off menu). The app owns
//  one instance so both see the same list. It also tells the Host which language the app shows, so an unedited built-in style
//  (and so the message that is sent) is in that language.
//

import Combine
import Foundation

nonisolated extension PickyGithubStyleLanguage {
    /// The language of the app's current UI language (the user's choice, or the system's when it is on "system").
    static var current: Self {
        Self(languageCode: LocaleManager.nonisolatedEffectiveLocale.language.languageCode?.identifier)
    }
}

/// What the Host and the editor allow. All three limits count UTF-16 units: the Host's wire schema (zod's `.max()`) and its own checks
/// count a JavaScript string's `length`, which is the same number as Swift's `utf16.count`. The app counts that way too, so a name
/// the app accepts is never refused for its length (an emoji is two units everywhere).
nonisolated enum PickyGithubResponseStyleLimits {
    static let nameMax = 40
    static let instructionMax = 2000
    static let noteMax = 500

    static func length(_ text: String) -> Int { text.utf16.count }

    /// `text` cut to at most `max` UTF-16 units. The cut falls between characters of the scalar view, never inside a surrogate pair:
    /// a character that would not fit whole is dropped with everything after it.
    static func clamp(_ text: String, to max: Int) -> String {
        guard length(text) > max else { return text }
        var kept = String.UnicodeScalarView()
        var units = 0
        for scalar in text.unicodeScalars {
            let width = scalar.utf16.count
            guard units + width <= max else { break }
            units += width
            kept.append(scalar)
        }
        return String(kept)
    }
}

/// Why the Host did not take a style command.
nonisolated enum PickyGithubStyleFailure: Equatable, Sendable {
    /// Another style already has this name (without regard to case).
    case nameTaken
    /// The style is gone (deleted from another client, say).
    case notFound
    /// A length the Host refuses, or a built-in that cannot be deleted.
    case invalid
    case other

    init(hostCode: String) {
        switch hostCode {
        case "githubStyleNameTaken": self = .nameTaken
        case "githubStyleNotFound": self = .notFound
        case "githubInvalid": self = .invalid
        default: self = .other
        }
    }
}

@MainActor
final class PickyGithubResponseStyleStore: ObservableObject {
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    struct Environment {
        /// Sends one command over the connection to the Host.
        var send: (PickyCommandEnvelope) async throws -> Void
        var log: (String) -> Void
        /// The language the app shows now.
        var language: () -> PickyGithubStyleLanguage = { .current }

        /// Sends nothing: for a Hub that has no connection (unit tests, renders).
        static let inert = Environment(send: { _ in }, log: { _ in })
    }

    /// What a command the dialog sent came to, matched to it by `commandID`.
    struct CommandResult: Equatable {
        enum Outcome: Equatable {
            /// A style was created or changed; `styleID` is the one the Host names.
            case saved(styleID: String?)
            case deleted
            /// A built-in is back to its default text.
            case reset(styleID: String)
            case defaultSet
            case failed(PickyGithubStyleFailure)
        }

        let commandID: String
        let outcome: Outcome
    }

    /// The editor the Hub card should open: the popover's "편집" asks for one and then opens Hub > Integrations.
    enum EditorTarget: Equatable {
        case style(id: String)
        case newStyle
    }

    private enum Pending {
        case save, delete, reset(styleID: String), setDefault, preview
    }

    /// The Host's last list. Nil before it said anything on this connection.
    @Published private(set) var update: PickyGithubResponseStylesUpdate?
    /// The last answer to a command of the dialog.
    @Published private(set) var lastResult: CommandResult?
    /// The answer to the newest preview request.
    @Published private(set) var preview: PickyGithubResponsePreview?
    /// Set by the popover's "편집"; the Hub card takes it when it shows.
    @Published private(set) var editorRequest: EditorTarget?

    private let environment: Environment
    private var lastRevision = -1
    private var pending: [String: Pending] = [:]
    /// The command whose answer the preview shows: the newest one asked.
    private(set) var previewCommandID: String?
    private var lastLanguageSent: PickyGithubStyleLanguage?
    private var sendTail: Task<Void, Never> = Task { @MainActor in }
    private var observation: Task<Void, Never>?
    private var localeObservation: AnyCancellable?

    init(environment: Environment) {
        self.environment = environment
    }

    /// A store that sends through `client` and follows its events. Subscribe before the connection starts: the Host sends the list
    /// as soon as the app registers.
    convenience init(client: any PickyAgentClient, log: @escaping (String) -> Void) {
        self.init(environment: .init(send: { [client] in try await client.send($0) }, log: log))
        let events = client.events
        observation = Task { @MainActor [weak self] in
            for await event in events {
                guard let self else { return }
                switch event {
                case .connected: self.connected()
                case .disconnected: self.disconnected()
                case .protocolEvent(let envelope):
                    switch envelope.event {
                    case .githubResponseStylesUpdated(let update): self.apply(update)
                    case .githubResponsePreview(let preview): self.apply(preview)
                    case .error(let error): _ = self.handleError(commandID: error.commandId, code: error.code, message: error.message)
                    default: break
                    }
                case .sessionProjectionBootstrapCompletion, .recoverableError: break
                }
            }
        }
        // A language switch in Settings reaches the Host at once: it decides what an unedited built-in style says.
        localeObservation = NotificationCenter.default.publisher(for: LocaleManager.didChangeNotification)
            .sink { [weak self] _ in Task { @MainActor in self?.languageMayHaveChanged() } }
    }

    // MARK: - What views read

    var styles: [PickyGithubResponseStyle] { update?.styles ?? [] }

    var defaultStyleID: String? { update?.defaultStyleId }

    func style(id: String) -> PickyGithubResponseStyle? { styles.first { $0.id == id } }

    // MARK: - Host connection and events

    /// The Host forgets what it knew of this connection, and a restarted one counts its revisions from zero.
    func connected() {
        lastRevision = -1
        lastLanguageSent = nil
        languageMayHaveChanged()
    }

    func disconnected() {
        update = nil
        lastRevision = -1
        lastLanguageSent = nil
        // No answer will come for what was waiting.
        for (id, kind) in pending {
            if case .preview = kind { continue }
            lastResult = CommandResult(commandID: id, outcome: .failed(.other))
        }
        pending.removeAll()
    }

    func apply(_ update: PickyGithubResponseStylesUpdate) {
        guard update.revision >= lastRevision else { return }
        lastRevision = update.revision
        self.update = update
        guard let commandID = update.commandId, let kind = pending.removeValue(forKey: commandID) else { return }
        switch kind {
        case .save: lastResult = CommandResult(commandID: commandID, outcome: .saved(styleID: update.styleId))
        case .delete: lastResult = CommandResult(commandID: commandID, outcome: .deleted)
        case .reset(let styleID): lastResult = CommandResult(commandID: commandID, outcome: .reset(styleID: styleID))
        case .setDefault: lastResult = CommandResult(commandID: commandID, outcome: .defaultSet)
        case .preview: break
        }
    }

    func apply(_ preview: PickyGithubResponsePreview) {
        pending.removeValue(forKey: preview.commandId)
        // An older request's answer may arrive after a newer one was asked for.
        guard preview.commandId == previewCommandID else { return }
        self.preview = preview
    }

    /// An `error` answered one of the style commands. Returns true when it was one of ours, so nothing else reacts to it.
    func handleError(commandID: String?, code: String, message: String) -> Bool {
        guard PickyGithubCommandID.ownsResponseStyle(commandID), let commandID else { return false }
        environment.log("github style command refused code=\(code) command=\(commandID)")
        failPending(commandID, PickyGithubStyleFailure(hostCode: code))
        return true
    }

    private func failPending(_ commandID: String, _ failure: PickyGithubStyleFailure = .other) {
        guard let kind = pending.removeValue(forKey: commandID) else { return }
        if case .preview = kind { return }
        lastResult = CommandResult(commandID: commandID, outcome: .failed(failure))
    }

    // MARK: - What the dialog asks for

    /// Creates a style (`styleID` nil) or changes one; a built-in's name and instruction are editable too. Returns the command's id,
    /// to match `lastResult` with.
    @discardableResult
    func save(styleID: String?, name: String, instruction: String, makeDefault: Bool) -> String {
        let command = PickyCommandEnvelope.githubSaveResponseStyle(styleId: styleID, name: name, instruction: instruction, makeDefault: makeDefault)
        return send(command, as: .save, label: "save style")
    }

    @discardableResult
    func delete(styleID: String) -> String {
        send(.githubDeleteResponseStyle(styleId: styleID), as: .delete, label: "delete style")
    }

    /// "기본값으로 되돌리기".
    @discardableResult
    func reset(styleID: String) -> String {
        send(.githubResetResponseStyle(styleId: styleID), as: .reset(styleID: styleID), label: "reset style")
    }

    @discardableResult
    func setDefault(styleID: String) -> String {
        send(.githubSetDefaultResponseStyle(styleId: styleID), as: .setDefault, label: "set default style")
    }

    /// Asks for the message `instruction` would send, with the Host's fixed example header (in the language the app showed the Host).
    /// An empty instruction is allowed: the editor shows the header from the moment it opens. Only the newest request's answer is kept.
    func requestPreview(instruction: String) {
        let command = PickyCommandEnvelope.githubResponsePreview(instruction: instruction)
        previewCommandID = command.id
        send(command, as: .preview, label: "preview")
    }

    /// The popover's "편집": the Hub card opens this style's editor (or the new-style one) once it shows.
    func requestEditor(_ target: EditorTarget) {
        editorRequest = target
    }

    /// The card took the request: it is not opened a second time.
    func takeEditorRequest() -> EditorTarget? {
        defer { editorRequest = nil }
        return editorRequest
    }

    // MARK: - Sending

    /// Tells the Host the app's language unless it already has it.
    func languageMayHaveChanged() {
        let language = environment.language()
        guard language != lastLanguageSent else { return }
        lastLanguageSent = language
        send(.githubResponseStyles(language: language), as: nil, label: "language")
    }

    @discardableResult
    private func send(_ command: PickyCommandEnvelope, as kind: Pending?, label: String) -> String {
        if let kind { pending[command.id] = kind }
        let previous = sendTail
        let work = Task { @MainActor [send = environment.send] in
            await previous.value
            try await send(command)
        }
        sendTail = Task { _ = try? await work.value }
        Task { @MainActor [weak self] in
            do {
                try await work.value
            } catch {
                guard let self else { return }
                self.environment.log("github style \(label) not sent: \(error)")
                self.failPending(command.id)
                if kind == nil { self.lastLanguageSent = nil }
            }
        }
        return command.id
    }

    /// Waits until every command handed to the connection so far was sent.
    func settleForTesting() async { await sendTail.value }
}
