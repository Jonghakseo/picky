import Foundation

/// Translates a main-agent handoff into the child daemon's creation command.
/// A blank Pickle must wait for input rather than run a placeholder instruction.
enum PickyPickleHandoffPolicy {
    static func creationCommand(
        for request: PickyPickleHandoffRequest,
        sessionId: String,
        notifyMainOnCompletion: Bool,
        notifyMacOSOnCompletion: Bool
    ) throws -> PickyCommandEnvelope {
        let context = request.context
        if request.isEmpty {
            // Both commands name the Pickle they create, so a Host can route them to that Pickle's daemon.
            return PickyCommandEnvelope(
                type: .createEmptyPickleSession,
                context: context,
                sessionId: sessionId,
                notifyMainOnCompletion: notifyMainOnCompletion,
                notifyMacOSOnCompletion: notifyMacOSOnCompletion
            )
        }
        guard let title = request.title, !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let instructions = request.instructions, !instructions.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw HandoffError.incompleteRequest
        }
        return PickyCommandEnvelope(
            type: .createPickleFromHandoff,
            context: context,
            sessionId: sessionId,
            title: title,
            instructions: instructions,
            cwd: request.cwd,
            notifyMainOnCompletion: notifyMainOnCompletion,
            notifyMacOSOnCompletion: notifyMacOSOnCompletion
        )
    }

    private enum HandoffError: LocalizedError {
        case incompleteRequest

        var errorDescription: String? {
            "The Pickle handoff request has no title or instructions."
        }
    }
}
