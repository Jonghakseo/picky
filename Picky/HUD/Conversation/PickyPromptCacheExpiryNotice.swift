import SwiftUI

/// When the conversation card offers compaction because the provider's prompt cache lapsed.
/// After the lapse, the next message rereads the whole conversation uncached; the offer is made only
/// when compacting costs no model request (the Pickle's compactor is vcc-ko), the Pickle is idle,
/// and the context fills at least 60% of its window.
struct PickyPromptCacheExpiryPresentation: Equatable {
    enum Phase: Equatable { case offer, compacting }

    /// Below this the reread is cheap, and Pi may refuse to compact at all: it keeps the newest 20k
    /// tokens and needs older conversation before them, which the system prompt and tools alone do not give.
    static let minimumContextPercent = 60.0

    let phase: Phase
    let contextTokens: Int

    /// `dismissedUsedAt` and `compactRequestedUsedAt` are the cache entries (by `usedAt`) the user
    /// closed or asked to compact from this notice; a later model request makes a new entry. A compaction
    /// that failed is not offered again for the same entry: its error is already in the conversation.
    init?(
        promptCache: PickyPromptCacheState?,
        contextUsage: PickyContextUsage?,
        status: PickySessionStatus,
        lastSummary: String,
        now: Date,
        dismissedUsedAt: Date?,
        compactRequestedUsedAt: Date?
    ) {
        guard let promptCache, promptCache.freeCompaction, let contextUsage, let tokens = contextUsage.tokens,
              contextUsage.contextWindow > 0 else { return nil }
        let percent = contextUsage.percent ?? Double(tokens) * 100 / Double(contextUsage.contextWindow)
        guard percent >= Self.minimumContextPercent else { return nil }
        let compaction = PickyHeaderContextCompactionPresentation(status: status, lastSummary: lastSummary)
        if compaction.actionState == .compacting {
            guard compactRequestedUsedAt == promptCache.usedAt else { return nil }
            phase = .compacting
        } else {
            guard compaction.isActionEnabled, now >= promptCache.expiresAt,
                  dismissedUsedAt != promptCache.usedAt, compactRequestedUsedAt != promptCache.usedAt else { return nil }
            phase = .offer
        }
        contextTokens = tokens
    }

    var tokenText: String { PickyCompactCompletionBubbleView.abbreviatedTokenCount(Double(contextTokens)) }
}

/// Narrow owner: reads only session metadata, so composer typing never re-renders it.
struct PickyPromptCacheExpiryNotice: View {
    let metaStore: PickySessionMetaStore
    let commands: PickySessionCommands
    /// Bumped by the card when the composer sends a message: going on without compacting closes the notice.
    let composerSendCount: Int
    @State private var dismissedUsedAt: Date?
    @State private var compactRequestedUsedAt: Date?
    /// Bumped when the cache entry lapses while the card is on screen, so the notice appears then.
    @State private var clock = Date()

    var body: some View {
        if case .loaded(let metadata) = metaStore.metadataState {
            // The zero-height anchor keeps the expiry timer alive while no notice shows; the card's stack has no spacing.
            ZStack(alignment: .topLeading) {
                Color.clear.frame(height: 0)
                if let presentation = PickyPromptCacheExpiryPresentation(
                    promptCache: metadata.promptCache,
                    contextUsage: metadata.contextUsage,
                    status: metadata.status,
                    lastSummary: metadata.lastSummary ?? "",
                    now: max(clock, Date()),
                    dismissedUsedAt: dismissedUsedAt,
                    compactRequestedUsedAt: compactRequestedUsedAt
                ), let usedAt = metadata.promptCache?.usedAt {
                    notice(presentation, sessionID: metadata.id, usedAt: usedAt)
                        .padding(.bottom, DS.Spacing.space2)
                }
            }
            .onChange(of: composerSendCount) { _, _ in dismissedUsedAt = metadata.promptCache?.usedAt }
            .task(id: metadata.promptCache?.expiresAt) {
                guard let expiresAt = metadata.promptCache?.expiresAt else { return }
                let wait = expiresAt.timeIntervalSinceNow
                if wait > 0 {
                    try? await Task.sleep(for: .seconds(wait))
                    guard !Task.isCancelled else { return }
                }
                clock = Date()
            }
        }
    }

    private func notice(_ presentation: PickyPromptCacheExpiryPresentation, sessionID: String, usedAt: Date) -> some View {
        HStack(alignment: .top, spacing: DS.Spacing.space2) {
            Image(systemName: "clock.arrow.circlepath")
                .font(PickyHUDTypography.labelSemibold)
                .foregroundStyle(DS.Colors.accentText)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    Text(L10n.t("hud.promptCacheExpiry.title"))
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundStyle(DS.Colors.textPrimary)
                    Text(L10n.t("hud.promptCacheExpiry.body", presentation.tokenText))
                        .font(PickyHUDTypography.status)
                        .foregroundStyle(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                switch presentation.phase {
                case .compacting:
                    HStack(spacing: DS.Spacing.space2) {
                        ProgressView().controlSize(.small).tint(DS.Colors.info)
                        Text(L10n.t("hud.compact.running"))
                            .font(PickyHUDTypography.statusSemibold)
                            .foregroundStyle(DS.Colors.textSecondary)
                    }
                    .accessibilityElement(children: .combine)
                case .offer:
                    HStack(spacing: DS.Spacing.space2) {
                        Button(L10n.t("hud.contextCompaction.action")) {
                            compactRequestedUsedAt = usedAt
                            Task { await commands.requestCompaction(sessionID: sessionID) }
                        }
                        .buttonStyle(PickyQuestionPrimaryButtonStyle())
                        Button(L10n.t("hud.promptCacheExpiry.dismiss")) { dismissedUsedAt = usedAt }
                            .buttonStyle(PickyQuestionSecondaryButtonStyle())
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10) // design-token-exception: same inset as PickyRuntimeRecoveryBanner so text aligns with the conversation column
        .padding(.vertical, DS.Spacing.space2)
        .background(DS.Colors.surface2.opacity(0.7))
        .overlay(
            RoundedRectangle(cornerRadius: DS.CornerRadius.medium)
                .stroke(DS.Colors.accentText.opacity(0.45), lineWidth: 0.5)
        )
        .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.medium))
        .accessibilityElement(children: .contain)
    }
}
