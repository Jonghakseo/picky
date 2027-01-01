import Foundation

/// Which journal messages the conversation leaves out. The journal itself stays intact for Pi,
/// reconnect, and reports.
///
/// - Background execution: the task footer owns its UI, so only the duplicate surfaces are hidden.
/// - The line older versions wrote when Picky stopped a turn to deliver a message the user sent:
///   the message itself follows it. The user's own stop and failures have other codes and stay.
enum PickyConversationMessageVisibility {
    static func isVisible(_ message: PickySessionMessage) -> Bool {
        if message.kind == .subagentInvocation { return false }
        guard message.kind == .system else { return true }
        if message.presentation?.code == .turnStoppedForMessage { return false }
        if let type = message.customType?.trimmingCharacters(in: .whitespacesAndNewlines), !type.isEmpty {
            return type != "bash-async-completion" && type != "subagent-tool"
        }
        guard message.notifyType != nil, let text = message.text else { return true }
        // ctx.ui.notify has no extension identity. Match only the bundled subagent
        // tool's lifecycle grammar, never a generic mention of a tool/extension.
        let notification = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return !subagentLifecycleNotifications.contains {
            $0.firstMatch(in: notification, range: NSRange(notification.startIndex..., in: notification)) != nil
        }
    }

    private static let subagentLifecycleNotifications: [NSRegularExpression] = [
        #"\A(?:Started|Resumed) subagent #[0-9]+: [^\r\n]+\z"#,
        #"\Asubagent tool run #[0-9]+(?: \([^\r\n]+\))? (?:completed|failed|aborted)(?:: [\s\S]*)?\z"#,
        #"\Asubagent batch [^\s]+ (?:completed|aborted|finished with errors)\z"#,
    ].map { try! NSRegularExpression(pattern: $0) }
}
