//
//  PickyUserBubbleView.swift
//  Picky
//
//  User-authored message bubble for conversation cards.
//

import Foundation
import SwiftUI

struct PickyUserBubbleView: View {
    let message: PickySessionMessage
    var onOpenAsReport: (() -> Void)? = nil
    var onCopyText: ((String) -> Void)? = nil
    var onEditText: ((String) -> Void)? = nil
    /// Send time shown beside the bubble end on hover. `nil` hides it.
    var timestamp: PickyBubbleTimestamp? = nil

    @State private var isExpanded = false
    @Environment(\.pickyHUDDetailWidth) private var pickyHUDDetailWidth

    var body: some View {
        let _ = PickyPerf.event("user_bubble_body")
        HStack(spacing: PickyConversationBubbleLayout.horizontalStackSpacing) {
            Spacer(minLength: PickyConversationBubbleLayout.oppositeSideReserve)
            VStack(alignment: .trailing, spacing: 0) {
                if let githubActivity = message.githubActivity {
                    // A hand-off's text is the model's instruction: the conversation shows this line instead.
                    PickyGithubActivityReferenceView(reference: githubActivity)
                } else if !isOnlyReferences {
                    surface
                }
                if let screenContext = message.screenContext {
                    PickyScreenContextThumbnailsView(attachment: screenContext, topSpacing: DS.Spacing.space1)
                }
                if let inboxItem = message.inboxItem {
                    PickyInboxItemReferenceView(reference: inboxItem, topSpacing: DS.Spacing.space1)
                }
                if message.githubActivity == nil, !referenceText.links.isEmpty {
                    PickyMessageReferenceLinksView(links: referenceText.links,
                                                   topSpacing: isOnlyReferences ? 0 : DS.Spacing.space1,
                                                   isGrouped: isOnlyReferences)
                }
            }
            .frame(width: bubbleMaxWidth, alignment: .trailing)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .onChange(of: message.id) { _, _ in isExpanded = false }
    }

    private var surface: some View {
        PickyUserBubbleSurfaceView(
                markdown: displayedMarkdown,
                header: displayedHeader,
                originLabel: originLabel,
                isPiExtensionMessage: isPiExtensionMessage,
                maxBubbleWidth: bubbleMaxWidth,
                expansionTitle: expansionTitle,
                expansionSystemImageName: expansionSystemImageName,
                onToggleExpansion: expansionAction,
                onOpenAsReport: textViewOpenAsReportAction,
                onCopyText: copyTextAction,
                onEditText: editTextAction,
                timestamp: timestamp
            )
            .pickyBubbleTimestampAccessibility(timestamp)
            .frame(width: bubbleMaxWidth, alignment: .trailing)
    }

    var displayedSkillName: String? {
        PickySkillInvocationPresentation.invocation(for: message)?.name
    }
    var displayedCommandInvocation: PickyCommandInvocation? {
        PickyCommandInvocationPresentation.invocation(for: message)
    }
    var displayedHeader: PickyUserBubbleHeader? {
        if let command = displayedCommandInvocation {
            return PickyUserBubbleHeader(kind: command.failed ? .failedCommand : .command, title: command.name)
        }
        if let quickStart = displayedQuickStartWorkflow {
            return PickyUserBubbleHeader(kind: .quickStart, title: quickStart.title)
        }
        return displayedSkillName.map { PickyUserBubbleHeader(kind: .skill, title: $0) }
    }
    /// A quick start's first instruction: shown as its workflow name, the guide behind "Show more".
    var displayedQuickStartWorkflow: PickyHubQuickStartWorkflow? {
        guard message.kind == .userText, let text = message.text else { return nil }
        return PickyHubQuickStartWorkflow.kickoffWorkflow(in: text)
    }
    var displayedMarkdownPreview: String {
        if let command = displayedCommandInvocation {
            return PickyAgentResponsePreview.truncatedMarkdown(command.arguments)
        }
        if displayedQuickStartWorkflow != nil { return "" }
        if let invocation = PickySkillInvocationPresentation.invocation(for: message) {
            return PickyAgentResponsePreview.truncatedMarkdown(invocation.instruction)
        }
        return PickyAgentResponsePreview.truncatedMarkdown(referenceText.body)
    }
    var displayedMarkdown: String {
        guard isExpanded else { return displayedMarkdownPreview }
        // A command's raw text only repeats the header, so expansion reveals the full arguments.
        if let command = displayedCommandInvocation { return command.arguments }
        return referenceText.body
    }
    var shouldOfferExpansion: Bool {
        if let command = displayedCommandInvocation {
            return PickyAgentResponsePreview.isTruncated(command.arguments)
        }
        return PickySkillInvocationPresentation.invocation(for: message) != nil
            || displayedQuickStartWorkflow != nil
            || PickyAgentResponsePreview.isTruncated(referenceText.body)
    }
    /// The text without the `picky://` links the composer appended, which are drawn as reference lines instead.
    /// Commands and skills keep their text whole. Copy and edit still use the full message text.
    var referenceText: (body: String, links: [PickyMessageReferenceLink]) {
        let text = message.text ?? ""
        guard displayedCommandInvocation == nil, displayedSkillName == nil, displayedQuickStartWorkflow == nil else { return (text, []) }
        return PickyMessageReferenceText.split(text)
    }
    /// A message that was only pasted links shows just their lines, with no empty bubble.
    private var isOnlyReferences: Bool {
        let split = referenceText
        return !split.links.isEmpty && split.body.isEmpty
    }

    private var expansionTitle: String? {
        guard shouldOfferExpansion else { return nil }
        return isExpanded ? L10n.t("common.collapse") : L10n.t("common.showMore")
    }

    private var expansionSystemImageName: String? {
        guard shouldOfferExpansion else { return nil }
        return isExpanded ? "chevron.up" : "chevron.down"
    }

    private var expansionAction: (() -> Void)? {
        guard shouldOfferExpansion else { return nil }
        return {
            withAnimation(.easeInOut(duration: 0.16)) {
                isExpanded.toggle()
            }
        }
    }

    private var actionText: String? {
        let text = message.text ?? ""
        return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : text
    }

    private var copyTextAction: (() -> Void)? {
        guard let actionText, let onCopyText else { return nil }
        return { onCopyText(actionText) }
    }

    private var editTextAction: (() -> Void)? {
        guard let actionText, let onEditText else { return nil }
        return { onEditText(actionText) }
    }

    private var bubbleMaxWidth: CGFloat {
        PickyConversationBubbleLayout.maxBubbleWidth(forDetailWidth: pickyHUDDetailWidth)
    }

    /// Mirrors the SwiftUI `.contextMenu` "Open as Report" gate so the
    /// in-text right-click menu only offers the action when the bubble's
    /// content is actually truncated in the preview.
    private var textViewOpenAsReportAction: (() -> Void)? {
        guard let onOpenAsReport, shouldOfferExpansion else { return nil }
        return onOpenAsReport
    }

    private var isPiExtensionMessage: Bool {
        message.originatedBy == .piExtension
    }

    /// Pi-extension origin is conveyed by the bubble tint (and the skill chip when
    /// present) — the "from Pi terminal" caption was pure chrome and is gone.
    private var originLabel: String? {
        message.originatedBy == .mainAgent ? L10n.t("hud.message.fromMainAgent") : nil
    }

    var displayedOriginLabel: String? { originLabel }
}

/// Header row drawn above a user bubble body: the invoked skill or slash command.
struct PickyUserBubbleHeader: Equatable {
    enum Kind: Equatable {
        case skill
        case quickStart
        case command
        case failedCommand

        var symbolName: String {
            switch self {
            case .skill: "bolt.fill"
            case .quickStart: "bolt"
            case .command: "slash.circle"
            case .failedCommand: "exclamationmark.circle"
            }
        }

        var iconColor: Color {
            switch self {
            case .skill, .quickStart: DS.Colors.info
            case .command: DS.Colors.textSecondary
            case .failedCommand: DS.Colors.destructiveText
            }
        }

        var metaText: String {
            switch self {
            case .skill: L10n.t("hud.userBubble.meta.skill")
            case .quickStart: L10n.t("hud.userBubble.meta.quickStart")
            case .command: L10n.t("hud.userBubble.meta.command")
            case .failedCommand: L10n.t("hud.command.failed")
            }
        }
    }

    let kind: Kind
    let title: String
}

struct PickyCommandInvocation: Equatable {
    let name: String
    let arguments: String
    let failed: Bool
}

/// Splits a recorded slash-command receipt (`/name OAuth bug`) into the command
/// name shown in the header and the arguments shown as the bubble body.
enum PickyCommandInvocationPresentation {
    private static let pattern = try? NSRegularExpression(pattern: #"\A/(\S+)(?:\s+([\s\S]*))?\z"#)

    static func invocation(for message: PickySessionMessage) -> PickyCommandInvocation? {
        guard message.kind == .commandReceipt, let pattern else { return nil }
        let raw = (message.commandReceipt?.command ?? message.text ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let range = NSRange(raw.startIndex..<raw.endIndex, in: raw)
        guard let match = pattern.firstMatch(in: raw, range: range),
              let nameRange = Range(match.range(at: 1), in: raw)
        else { return nil }
        let arguments = Range(match.range(at: 2), in: raw).map { String(raw[$0]) } ?? ""
        return PickyCommandInvocation(
            name: String(raw[nameRange]),
            arguments: arguments.trimmingCharacters(in: .whitespacesAndNewlines),
            failed: message.commandReceipt?.status == .failed
        )
    }
}

struct PickySkillInvocation: Equatable {
    let name: String
    let instruction: String
}

enum PickySkillInvocationPresentation {
    private static let openingTagPattern = try? NSRegularExpression(
        pattern: #"\A\s*<skill\b[^>]*\bname\s*=\s*[\"']([^\"']+)[\"'][^>]*>"#,
        options: [.caseInsensitive]
    )
    private static let closingTagPattern = try? NSRegularExpression(
        pattern: #"</skill\s*>"#,
        options: [.caseInsensitive]
    )

    private static let slashCommandPattern = try? NSRegularExpression(
        pattern: #"\A/skill:([\w.-]+)(?:\s+([\s\S]*))?\z"#
    )

    /// Both invocation shapes render the chip: the raw `/skill:name instruction` the user
    /// typed (the only bubble left now that expansion echoes are suppressed) and the
    /// expanded `<skill>` XML echo for sessions where the echo still surfaces.
    static func invocation(for message: PickySessionMessage) -> PickySkillInvocation? {
        guard message.kind == .userText, let text = message.text else { return nil }
        if message.originatedBy == .piExtension {
            return invocation(in: text)
        }
        return slashInvocation(in: text)
    }

    private static func slashInvocation(in text: String) -> PickySkillInvocation? {
        guard let slashCommandPattern else { return nil }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let fullRange = NSRange(trimmed.startIndex..<trimmed.endIndex, in: trimmed)
        guard let match = slashCommandPattern.firstMatch(in: trimmed, range: fullRange),
              let nameRange = Range(match.range(at: 1), in: trimmed)
        else { return nil }
        let instruction = Range(match.range(at: 2), in: trimmed).map { String(trimmed[$0]) } ?? ""
        return PickySkillInvocation(
            name: String(trimmed[nameRange]),
            instruction: instruction.trimmingCharacters(in: .whitespacesAndNewlines)
        )
    }

    private static func invocation(in text: String) -> PickySkillInvocation? {
        guard let openingTagPattern, let closingTagPattern else { return nil }
        let fullRange = NSRange(text.startIndex..<text.endIndex, in: text)
        guard let openingMatch = openingTagPattern.firstMatch(in: text, range: fullRange),
              let nameRange = Range(openingMatch.range(at: 1), in: text),
              let openingEnd = Range(openingMatch.range, in: text)?.upperBound
        else { return nil }

        let name = String(text[nameRange]).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return nil }

        let suffixRange = NSRange(openingEnd..<text.endIndex, in: text)
        guard let closingMatch = closingTagPattern.firstMatch(in: text, range: suffixRange),
              let closingEnd = Range(closingMatch.range, in: text)?.upperBound
        else { return nil }

        return PickySkillInvocation(
            name: name,
            instruction: String(text[closingEnd...]).trimmingCharacters(in: .whitespacesAndNewlines)
        )
    }
}
