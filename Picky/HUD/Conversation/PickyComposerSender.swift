import Foundation

/// Sends composer messages and waits for picky-agentd's verdict. A rejection used to
/// reach only `lastError`, which no HUD view renders, so a refused message vanished.
@MainActor
struct PickyComposerSender {
    /// Long enough for the daemon to admit input after re-attaching a runtime.
    static let rejectionWindow: TimeInterval = 30
    /// Extra time for reaching the daemon (child spawn, socket write) before the
    /// verdict timer starts. Past both, the send counts as unconfirmed.
    static let deliveryAllowance: TimeInterval = 15

    let client: any PickyAgentClient
    let onAccepted: (_ sessionID: String, _ text: String) -> Void

    /// Throws `PickyCommandRejection` when the daemon refused the message, and
    /// `PickyComposerSendUnconfirmed` when no verdict arrived in time. The composer
    /// has already cleared the draft, so a missing verdict must not pass as success.
    /// `replyTo` goes as a context packet that carries only the reply, so the model reads `## Replying to`.
    func send(kind: PickyConversationComposerSubmitKind, text: String, sessionID: String, replyTo: PickyReplyReference? = nil) async throws {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let type: PickyCommandType = kind == .steer ? .steer : .followUp
        let requiresAcknowledgement = !PickyComposerAcknowledgementPolicy.acknowledgesOnlyAfterRunning(trimmed)
        pickySessionLog("composer \(type.rawValue) session=\(sessionID) textChars=\(trimmed.count) strictAck=\(requiresAcknowledgement)")
        let client = client
        // Pi dispatches slash commands only when the raw command starts the prompt.
        let context = trimmed.hasPrefix("/") ? nil : replyTo.map { PickyContextPacket.reply($0) }
        let rejection: PickyErrorEvent?
        do {
            rejection = try await PickyComposerSendDeadline.run(seconds: Self.rejectionWindow + Self.deliveryAllowance) {
                try await client.sendAwaitingError(
                    PickyCommandEnvelope(type: type, context: context, sessionId: sessionID, text: trimmed),
                    timeout: Self.rejectionWindow,
                    requireAcknowledgement: requiresAcknowledgement
                )
            }
        } catch PickyAgentClientRouterError.commandAcknowledgementTimedOut {
            throw PickyComposerSendUnconfirmed()
        }
        if let rejection { throw PickyCommandRejection(event: rejection) }
        onAccepted(sessionID, trimmed)
    }

    /// Continues a Pickle whose working folder is gone so the refused message can be sent:
    /// `cwd` nil recreates the folder empty, otherwise the Pickle moves to that existing folder.
    /// The daemon acknowledges once Pi has loaded the session there, which can take a while.
    func recoverWorkingDirectory(sessionID: String, cwd: String?) async throws {
        pickySessionLog("recover working folder session=\(sessionID) relocate=\(cwd != nil)")
        if let rejection = try await client.sendAwaitingError(
            PickyCommandEnvelope(type: .recoverWorkingDirectory, sessionId: sessionID, cwd: cwd),
            timeout: 90,
            requireAcknowledgement: true
        ) {
            throw PickyCommandRejection(event: rejection)
        }
    }
}

/// agentd sends a command's ack after the command handler returns. Ordinary text
/// returns once it is queued, but a non-skill slash command or `!bash` runs inside
/// the handler, so its ack can arrive minutes later. Those keep the lenient wait,
/// where silence counts as accepted; requiring an ack would call a long
/// `!npm test` a failure and invite a duplicate resend.
enum PickyComposerAcknowledgementPolicy {
    static func acknowledgesOnlyAfterRunning(_ text: String) -> Bool {
        if PickyComposerPolicy.bashMode(in: text) != .none { return true }
        return isNonSkillSlashCommand(text)
    }

    /// Mirror of `isNonSkillSlashCommand` in agentd's `domain/slash-commands.ts`.
    static func isNonSkillSlashCommand(_ text: String) -> Bool {
        if text.range(of: #"^\s*/skill:"#, options: .regularExpression) != nil { return false }
        return text.range(of: #"^\s*/[a-zA-Z][\w-]*(:[\w-]+)*(\s|$)"#, options: .regularExpression) != nil
    }
}

/// No verdict arrived in time. The message may or may not have been delivered.
struct PickyComposerSendUnconfirmed: Error, Equatable {}

/// Bounds the whole send, including the part before the verdict timer starts.
/// `sendAwaitingError` does not respond to cancellation, so this races it instead
/// of using a task group, which would wait for the stuck child before returning.
enum PickyComposerSendDeadline {
    static func run<T>(
        seconds: TimeInterval,
        _ operation: @escaping @MainActor () async throws -> T
    ) async throws -> T {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<T, Error>) in
            var finished = false
            let finish: @MainActor (Result<T, Error>) -> Void = { result in
                guard !finished else { return }
                finished = true
                continuation.resume(with: result)
            }
            let work = Task { @MainActor in
                do { finish(.success(try await operation())) } catch { finish(.failure(error)) }
            }
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: UInt64(max(0, seconds) * 1_000_000_000))
                guard !finished else { return }
                work.cancel()
                finish(.failure(PickyComposerSendUnconfirmed()))
            }
        }
    }
}

/// What the composer says when a message did not go out.
enum PickyComposerSendFailurePolicy {
    static func message(for error: Error) -> String {
        if error is PickyComposerSendUnconfirmed { return L10n.t("hud.composer.sendError.unconfirmed") }
        guard let rejection = error as? PickyCommandRejection else {
            return L10n.t("hud.composer.sendError.generic", error.localizedDescription)
        }
        switch rejection.event.code {
        case "runtimeRestarting": return L10n.t("hud.composer.sendError.restarting")
        case "runtimeUnavailable": return L10n.t("hud.composer.sendError.unavailable")
        case "workingDirectoryMissing": return L10n.t("hud.workingFolder.missing.title")
        case "stoppedBeforeDelivery": return L10n.t("hud.composer.sendError.stopped")
        default: return L10n.t("hud.composer.sendError.generic", rejection.event.message)
        }
    }

    /// A refusal the composer can fix in place instead of only explaining it.
    static func recovery(for error: Error) -> PickyComposerRecovery? {
        (error as? PickyCommandRejection)?.event.code == "workingDirectoryMissing" ? .missingWorkingDirectory : nil
    }
}
