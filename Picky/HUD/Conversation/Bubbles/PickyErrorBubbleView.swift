//
//  PickyErrorBubbleView.swift
//  Picky
//
//  Runtime error bubble for conversation cards.
//

import SwiftUI

struct PickyErrorBubbleView: View {
    let message: PickySessionMessage
    // Only set for the latest error while its session is still failed. The
    // caller chooses whether Retry must resend an undelivered request or send a
    // short continuation prompt for an accepted runtime failure.
    var onRetry: (() -> Void)? = nil
    // Set with `onRetry` when no AI account could authenticate: opens the
    // connected accounts in Hub settings before the user tries again.
    var onConnectAccount: (() -> Void)? = nil
    // Set with `onRetry` when this account only has to be signed in again: that
    // happens from here, without leaving the conversation.
    var signInTarget: PickySignInTarget? = nil
    var onCopyDetails: ((String) -> Void)? = nil
    @ObservedObject var recovery: PickySignInRecovery = .shared
    @State var showsDetails = false

    @Environment(\.pickyHUDDetailWidth) private var pickyHUDDetailWidth

    var body: some View {
        HStack(spacing: PickyConversationBubbleLayout.horizontalStackSpacing) {
            VStack(alignment: .leading, spacing: 8) {
                Label {
                    Text("hud.error.header")
                } icon: {
                    Image(systemName: "exclamationmark.triangle")
                }
                .font(PickyHUDTypography.metaBold)
                .foregroundColor(DS.Colors.destructiveText)
                .lineLimit(1)
                if let titleText {
                    Text(titleText)
                        .font(PickyHUDTypography.bodyCompactMedium)
                        .foregroundColor(DS.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let errorMessage = displayedErrorMessage, !errorMessage.isEmpty {
                    Text(errorMessage)
                        .font(PickyHUDTypography.bodyCompactMedium)
                        .foregroundColor(DS.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let errorContext = message.errorContext, !errorContext.isEmpty {
                    Text(errorContext)
                        .font(PickyHUDTypography.labelMedium)
                        .foregroundColor(DS.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let signInStatusText {
                    Text(signInStatusText)
                        .font(PickyHUDTypography.bodyCompactMedium)
                        .foregroundColor(signInPhase == .signedIn ? DS.Colors.successText : DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                let chips = recoveryChips
                if !chips.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(chips, id: \.labelKey) { chip in
                            recoveryChip(chip, color: DS.Colors.accentText)
                        }
                    }
                }
                if let errorDetails {
                    PickyErrorDetailsView(details: errorDetails, isExpanded: $showsDetails, onCopy: onCopyDetails)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 9)
            .frame(
                maxWidth: PickyConversationBubbleLayout.maxBubbleWidth(
                    forDetailWidth: pickyHUDDetailWidth,
                    fraction: 0.88,
                    oppositeSideReserve: 36
                ),
                alignment: .leading
            )
            .background(
                PickyConversationBubbleLayout.bubbleShape(side: .agent)
                    .fill(DS.Colors.destructiveText.opacity(0.07))
            )
            .overlay(
                PickyConversationBubbleLayout.bubbleShape(side: .agent)
                    .stroke(DS.Colors.destructiveText.opacity(0.58), lineWidth: 1)
            )
            Spacer(minLength: 36)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Every failure has a code, so this is Picky's sentence; the raw `errorMessage` stays behind
    /// "Show details". Only an entry saved before failures had codes still shows its own text.
    var displayedErrorMessage: String? {
        message.localizedPresentationText ?? message.errorMessage
    }

    /// The original text, when the bubble says something else.
    var errorDetails: String? {
        guard message.presentation?.failureSentence != nil,
              let raw = message.errorMessage?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
        return raw
    }

    var signInPhase: PickySignInRecovery.Phase {
        signInTarget.map { recovery.phase(for: $0, failedAt: message.createdAt) } ?? .idle
    }

    var signInStatusText: String? { signInPhase.statusText }

    private var recoveryLabelKey: String {
        Self.resendsOriginalRequest(message) ? "hud.error.retry" : "hud.error.continue"
    }

    /// One recovery action under the error, in the order the bubble draws them.
    struct RecoveryChip {
        let labelKey: String
        let systemImage: String
        var accessibilityText: String? = nil
        let action: () -> Void

        var accessibilityLabel: String { accessibilityText ?? L10n.t(labelKey + ".accessibilityLabel") }
    }

    /// The chips the bubble draws. `body` renders exactly this list, so the labels read from it are
    /// the labels on screen.
    var recoveryChips: [RecoveryChip] {
        var chips: [RecoveryChip] = []
        if let signInTarget {
            switch signInPhase {
            case .waiting:
                // Continuing now would fail on the same account again.
                return [RecoveryChip(labelKey: "hud.error.signIn.cancel", systemImage: "xmark", accessibilityText: L10n.t("hud.error.signIn.cancel")) { recovery.cancel(signInTarget) }]
            case .signedIn:
                break
            case .idle, .failed, .otherAccount:
                chips.append(RecoveryChip(
                    labelKey: "hud.error.signInAgain",
                    systemImage: "person.crop.circle.badge.checkmark",
                    accessibilityText: L10n.t("hud.error.signInAgain.accessibilityLabel", message.presentation?.failedAccountName ?? "")
                ) { recovery.signIn(signInTarget) })
            }
        }
        if let onConnectAccount {
            chips.append(RecoveryChip(
                labelKey: "hud.error.connectAccount",
                systemImage: "person.crop.circle.badge.plus",
                action: onConnectAccount
            ))
        }
        if let onRetry {
            chips.append(RecoveryChip(labelKey: recoveryLabelKey, systemImage: "arrow.clockwise", action: onRetry))
        }
        return chips
    }

    var recoveryChipLabels: [String] {
        recoveryChips.map { L10n.t($0.labelKey) }
    }

    /// Whether the failed request never reached the model, so recovery must
    /// resend it (Retry) instead of continuing the transcript (Continue). The
    /// bubble label and the conversation's recovery action both read this.
    static func resendsOriginalRequest(_ message: PickySessionMessage) -> Bool {
        isRecoverableRuntimeRace(errorMessage: message.errorMessage)
            || message.presentation?.code == .providerAuthRequired
    }

    // Pi SDK `Session.prompt()` re-checks `isStreaming` only before its first
    // await, then runs `_checkCompaction` / `emitBeforeAgentStart` before
    // finally calling `agent.prompt()`. An extension callback firing inside one
    // of those awaits can claim `agent.activeRun` first, which surfaces here as
    // "Agent is already processing a prompt." The user's text was never
    // delivered, so resending it now queues safely behind the in-flight run.
    static func isRecoverableRuntimeRace(errorMessage: String?) -> Bool {
        guard let errorMessage else { return false }
        return errorMessage.localizedCaseInsensitiveContains("Agent is already processing a prompt")
    }

    var titleText: String? {
        let text = message.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !text.isEmpty else { return nil }
        guard text.localizedCaseInsensitiveCompare("Runtime error") != .orderedSame else { return nil }
        return text
    }

    private func recoveryChip(_ chip: RecoveryChip, color: Color) -> some View {
        Button(action: chip.action) {
            Label(LocalizedStringKey(chip.labelKey), systemImage: chip.systemImage)
                .font(PickyHUDTypography.statusSemibold)
                .foregroundColor(color)
                .lineLimit(1)
                .padding(.horizontal, 7)
                .padding(.vertical, 4)
                .background(Capsule().fill(color.opacity(0.10)))
                .overlay(Capsule().stroke(color.opacity(0.32), lineWidth: 0.5))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: chip.accessibilityLabel))
    }
}
