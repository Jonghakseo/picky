//
//  PickyAgentBubbleView.swift
//  Picky
//
//  Markdown-aware agent message bubble for conversation cards.
//

import SwiftUI

struct PickyAgentBubbleView: View {
    let message: PickySessionMessage
    var onOpenAsReport: (() -> Void)? = nil
    var onCopyText: ((String) -> Void)? = nil
    /// Quotes this reply (or the selected part) in the composer so the next message replies to it.
    var onReply: ((PickyReplyReference) -> Void)? = nil
    /// Send time shown beside the bubble end on hover. `nil` hides it.
    var timestamp: PickyBubbleTimestamp? = nil
    /// Report the open button toggles. While the side panel shows it, the
    /// button stays visible in its active state instead of hiding after hover.
    var reportDocumentID: String? = nil
    /// The globally newest response owns latest-response shortcuts.
    /// Report actions are available on agent responses with at least 150 characters.
    var isLatestAgentResponse = false
    var rendersFullResponse = false
    var isLatestResponseShortcutHintVisible = false

    @Environment(\.pickyHUDDetailWidth) private var pickyHUDDetailWidth
    @Environment(\.pickyReportPanelSide) private var reportPanelSide
    /// Mermaid blocks this bubble shows as source text. View-local: a bubble
    /// that scrolls out of the list and back starts with diagrams again.
    @State private var revealedDiagramSources: Set<String> = []

    var body: some View {
        let _ = PickyPerf.event("agent_bubble_body")
        HStack(spacing: PickyConversationBubbleLayout.horizontalStackSpacing) {
            PickyAgentBubbleSurfaceView(
                markdown: displayedMarkdown,
                maxBubbleWidth: bubbleMaxWidth,
                codeBlockMaxLines: 0,
                showsShortcutBadge: isLatestResponseShortcutHintVisible,
                onOpenAsReport: hoverIconAction,
                onCopyText: copyTextAction,
                timestamp: timestamp,
                reportPanelSide: reportPanelSide,
                reportDocumentID: reportDocumentID,
                revealedDiagramSources: revealedDiagramSources,
                onToggleDiagramSource: { source in
                    if revealedDiagramSources.contains(source) {
                        revealedDiagramSources.remove(source)
                    } else {
                        revealedDiagramSources.insert(source)
                    }
                },
                onReply: PickyReplyAction.make(role: .assistant, text: displayText, onReply: onReply)
            )
            .pickyBubbleTimestampAccessibility(timestamp)
            .frame(width: bubbleMaxWidth, alignment: .leading)
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var bubbleMaxWidth: CGFloat {
        PickyConversationBubbleLayout.agentMaxBubbleWidth(forDetailWidth: pickyHUDDetailWidth)
    }

    /// LLM replies always render in full, with no show-more / collapse toggle.
    /// Only user bubbles fold long text. Long replies stay reachable in the
    /// report window through the hover/context-menu affordance.
    var displayedMarkdown: String { displayText }

    private var copyTextAction: (() -> Void)? {
        let text = displayText
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, let onCopyText else { return nil }
        return { onCopyText(text) }
    }

    /// LLM responses offer the panel from 150 characters, regardless of their
    /// position in the turn. Other message kinds keep their preview policy.
    var shouldOfferReport: Bool {
        if message.kind == .agentText || isLatestAgentResponse {
            return (message.openAsReportMarkdown?.count ?? 0) >= 150
        }
        if rendersFullResponse { return false }
        return PickyAgentResponsePreview.isTruncated(displayText)
    }

    private var hoverIconAction: (() -> Void)? {
        guard let onOpenAsReport, shouldOfferReport else { return nil }
        return onOpenAsReport
    }

    private var displayText: String {
        // A sentence Picky itself wrote is rendered from the catalog, not from the English
        // wording the daemon journaled alongside it.
        if let localized = message.localizedPresentationText, !localized.isEmpty { return localized }
        if let text = message.text, !text.isEmpty { return text }
        if let errorMessage = message.errorMessage, !errorMessage.isEmpty { return errorMessage }
        if let question = message.question { return question.prompt ?? question.title ?? L10n.t("hud.question.requested") }
        return ""
    }
}

struct PickyNotifyBubbleView: View {
    let message: PickySessionMessage

    @State private var isExpanded = false
    @Environment(\.pickyHUDDetailWidth) private var pickyHUDDetailWidth

    /// Extension notices are side information, so they stay short in the
    /// transcript and open in place instead of in the report window.
    static let previewMaxLines = 4
    /// One source line can wrap into several on screen. About four wrapped
    /// lines of the bubble's width fit in this many characters.
    static let previewMaxCharacters = 180

    var body: some View {
        let _ = PickyPerf.event("notify_bubble_body")
        HStack(spacing: PickyConversationBubbleLayout.horizontalStackSpacing) {
            VStack(alignment: .leading, spacing: 7) {
                HStack(spacing: 6) {
                    Image(systemName: notifyType.iconName)
                        .pickyFont(size: 10.5, weight: .semibold)
                        .foregroundColor(notifyType.tintColor)
                    Text(L10n.t("hud.extension.label"))
                        .font(PickyHUDTypography.minimumSemibold)
                        .foregroundColor(DS.Colors.textSecondary)
                    Text(notifyType.label)
                        .font(PickyHUDTypography.minimumSemibold)
                        .foregroundColor(notifyType.tintColor)
                        .padding(.horizontal, 5)
                        .frame(height: 15)
                        .background(Capsule(style: .continuous).fill(notifyType.tintColor.opacity(0.12)))
                        .overlay(Capsule(style: .continuous).strokeBorder(notifyType.tintColor.opacity(0.28), lineWidth: 0.6))
                }
                PickyConversationMarkdownText(markdown: displayedMarkdown)
                if isExpandable {
                    Button {
                        withAnimation(.easeInOut(duration: 0.16)) { isExpanded.toggle() }
                    } label: {
                        Label(
                            L10n.t(isExpanded ? "common.collapse" : "common.expand"),
                            systemImage: isExpanded ? "chevron.up" : "chevron.down"
                        )
                        .font(PickyHUDTypography.statusSemibold)
                        .foregroundColor(DS.Colors.textSecondary)
                    }
                    .buttonStyle(.plain)
                    .hoverAffordance()
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(
                maxWidth: PickyConversationBubbleLayout.maxBubbleWidth(forDetailWidth: pickyHUDDetailWidth),
                alignment: .leading
            )
            // The tint lives in the background: a filled shape layered over the
            // content would take every click, including the expand button's.
            .background(
                ZStack {
                    notifyBubbleShape.fill(DS.Colors.surface3.opacity(0.86))
                    notifyBubbleShape.fill(notifyType.tintColor.opacity(0.055))
                }
            )
            .overlay(
                notifyBubbleShape
                    .stroke(notifyType.tintColor.opacity(0.34), lineWidth: 0.7)
                    .allowsHitTesting(false)
            )
            .clipShape(notifyBubbleShape)
            Spacer(minLength: PickyConversationBubbleLayout.oppositeSideReserve)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: message.id) { _, _ in isExpanded = false }
    }

    var previewMarkdown: String {
        PickyAgentResponsePreview.truncatedMarkdown(
            displayText, maxLines: Self.previewMaxLines, maxCharacters: Self.previewMaxCharacters
        )
    }

    var isExpandable: Bool {
        PickyAgentResponsePreview.isTruncated(
            displayText, maxLines: Self.previewMaxLines, maxCharacters: Self.previewMaxCharacters
        )
    }

    var displayedMarkdown: String {
        isExpanded ? displayText : previewMarkdown
    }

    private var displayText: String {
        PickyAnsiEscapeSanitizer.stripped(message.text ?? "")
    }

    private var notifyType: PickyExtensionNotifyType {
        message.notifyType ?? .info
    }

    private var notifyBubbleShape: UnevenRoundedRectangle {
        PickyConversationBubbleLayout.bubbleShape(side: .agent)
    }
}

private extension PickyExtensionNotifyType {
    var label: String {
        switch self {
        case .info: return L10n.t("hud.extension.info")
        case .warning: return L10n.t("hud.extension.warning")
        case .error: return L10n.t("hud.extension.error")
        }
    }

    var iconName: String {
        switch self {
        case .info: return "info.circle.fill"
        case .warning: return "exclamationmark.triangle.fill"
        case .error: return "xmark.octagon.fill"
        }
    }

    var tintColor: Color {
        switch self {
        case .info: return DS.Colors.info
        case .warning: return DS.Colors.warningText
        case .error: return DS.Colors.destructiveText
        }
    }
}

enum PickyAgentResponsePreview {
    static let maxLines = 8
    static let maxCharacters = 500
    /// Mirrors `PickyConversationMarkdownText.codeBlockMaxLines`. Centralizing
    /// the constant here lets `isTruncated` predict the renderer's per-block
    /// truncation so the hover "open as report" gate matches what the user
    /// actually sees on screen.
    static let codeBlockMaxLines = 4

    static func truncatedMarkdown(_ text: String, maxLines: Int = maxLines, maxCharacters: Int = maxCharacters) -> String {
        guard maxLines > 0, maxCharacters > 0 else { return "..." }
        var candidate = text
        var didTruncate = false

        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        if lines.count > maxLines {
            candidate = lines.prefix(maxLines).joined(separator: "\n")
            didTruncate = true
        }

        if candidate.count > maxCharacters {
            let endIndex = candidate.index(candidate.startIndex, offsetBy: maxCharacters)
            candidate = String(candidate[..<endIndex])
            didTruncate = true
        }

        guard didTruncate else { return text }
        return candidate.trimmingCharacters(in: .whitespacesAndNewlines) + "..."
    }

    /// Whether the given source text would be visibly truncated when rendered
    /// in a conversation bubble. Used by message bubbles to gate the
    /// hover-revealed open-as-report icon — short messages that fit fully in
    /// the card don't need an "expand" affordance.
    ///
    /// Three independent truncation paths must be considered together,
    /// because the bubble shows the result of all three:
    ///   1. Outer character cap (`maxCharacters`) applied by `truncatedMarkdown`.
    ///   2. Outer line cap (`maxLines`) applied by `truncatedMarkdown`.
    ///   3. Per-fenced-code-block cap (`codeBlockMaxLines`) applied inside
    ///      `PickyConversationMarkdownText.codeBlockView`, which renders a
    ///      "+N more lines" footer when an individual block is too tall.
    /// Previously only (1) and (2) were checked, which left short messages
    /// containing a long code block without the affordance even though the
    /// renderer was clearly truncating their preview.
    static func isTruncated(
        _ text: String,
        maxLines: Int = maxLines,
        maxCharacters: Int = maxCharacters,
        codeBlockMaxLines: Int = codeBlockMaxLines
    ) -> Bool {
        guard maxLines > 0, maxCharacters > 0 else { return false }
        if text.count > maxCharacters { return true }
        if text.split(separator: "\n", omittingEmptySubsequences: false).count > maxLines {
            return true
        }
        guard codeBlockMaxLines > 0 else { return false }
        for block in PickyReportMarkdownRenderer().blocks(from: text) {
            switch block {
            case .codeBlock(let body), .mermaid(let body):
                if body.components(separatedBy: "\n").count > codeBlockMaxLines { return true }
            default:
                break
            }
        }
        return false
    }
}
