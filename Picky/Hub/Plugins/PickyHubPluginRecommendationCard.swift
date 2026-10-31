//
//  PickyHubPluginRecommendationCard.swift
//  Picky
//
//  Neutral "recommendation changed" notice on the Plugins page. It renders the
//  catalog's own state (install, removal, errors) and never decides policy:
//  every button forwards to the catalog through a callback.
//

import SwiftUI

extension PickyHubPluginRecommendation {
    /// The old plugin can be removed: its replacement is installed cleanly, or there is none to install.
    var replacementIsReady: Bool {
        canRemoveCurrent
    }

    /// Only the replacement is being installed. Any other busy combination is
    /// reported as generic progress because the model cannot name the action.
    var isInstallingReplacement: Bool {
        guard let replacement else { return false }
        return replacement.isBusy && !replacement.isInstalled && !current.isBusy
    }

    /// Badge text under the replacement: the real status once it is installed or
    /// blocked, otherwise the recommendation itself. `nil` when nothing replaces the plugin.
    var replacementStateLabel: String? {
        guard let replacement else { return nil }
        return replacement.canInstall ? L10n.t("hub.plugins.recommendation.pair.recommended") : replacement.statusLabel
    }
}

struct PickyHubPluginRecommendationCard: View {
    let change: PickyHubPluginRecommendation
    let onInstall: () -> Void
    let onRemove: () -> Void
    let onKeepUsing: () -> Void
    let onReplacementDetail: () -> Void
    @FocusState.Binding var focusedControl: String?

    /// Focus target of the main action. The page restores it after the removal
    /// confirmation closes, since the notice (not a grid card) stays on screen.
    static func primaryControlID(for recommendationID: String) -> String {
        "recommendation.\(recommendationID).primary"
    }

    private var primaryControlID: String { Self.primaryControlID(for: change.id) }
    private var keepControlID: String { "recommendation.\(change.id).keep" }

    private enum PrimaryAction {
        case busy, install, retryInstall, remove, retryRemove, review
    }

    private var primaryAction: PrimaryAction? {
        if change.isBusy { return .busy }
        if change.canRemoveCurrent { return change.current.errorMessage == nil ? .remove : .retryRemove }
        if let replacement = change.replacement {
            if change.canInstallReplacement { return replacement.errorMessage == nil ? .install : .retryInstall }
            return .review
        }
        return nil
    }

    private var heading: String {
        guard let replacement = change.replacement, !change.replacementIsReady else {
            return L10n.t("hub.plugins.recommendation.heading.ready", change.current.title)
        }
        return L10n.t("hub.plugins.recommendation.heading.recommend", change.current.title, replacement.title)
    }

    private var step: String? {
        guard let replacement = change.replacement else { return nil }
        if change.replacementIsReady {
            return L10n.t("hub.plugins.recommendation.step.ready", replacement.title)
        }
        if !replacement.isInstalled, replacement.canInstall {
            return L10n.t("hub.plugins.recommendation.step.install", replacement.title)
        }
        return nil
    }

    /// Existing installer text only. A blocked or failed replacement shows its
    /// real status instead of pretending install or removal is ready.
    private var attentionMessage: String? {
        guard change.needsReplacementAttention else { return nil }
        return change.replacement?.statusExplanation ?? change.current.statusExplanation
    }

    private var attentionTone: PickyHubInlineStatusTone {
        if let replacement = change.replacement, replacement.statusExplanation != nil { return replacement.statusTone }
        return change.current.statusTone
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Image(systemName: "arrow.triangle.swap")
                    .accessibilityHidden(true)
                Text("hub.plugins.recommendation.label")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                Spacer(minLength: 0)
            }
            .foregroundColor(PickyHubTheme.Colors.textSecondary)

            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                Text(heading)
                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                Text(L10n.t(change.recommendation.reasonKey))
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
                if let step {
                    Text(step)
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .pickyHubSelectableText()
                }
            }

            packages

            if let error = change.errorMessage {
                PickyHubInlineStatus(tone: .error, message: error)
            } else if let attentionMessage {
                PickyHubInlineStatus(tone: attentionTone, message: attentionMessage)
            } else if change.isBusy, let progress = change.replacement?.progressMessage ?? change.current.progressMessage {
                PickyHubInlineStatus(tone: .neutral, message: progress)
            }

            actions

            if change.isInstallingReplacement {
                Text("hub.plugins.recommendation.installing.note")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard(radius: PickyHubTheme.Radius.card)
        .accessibilityElement(children: .contain)
    }

    // MARK: - Package pair

    @ViewBuilder
    private var packages: some View {
        if let replacement = change.replacement, let replacementState = change.replacementStateLabel {
            packagePair(replacement, replacementState: replacementState)
        } else {
            package(change.current, state: change.current.statusLabel)
                .padding(PickyHubTheme.Spacing.field)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                        .fill(PickyHubTheme.Colors.canvas)
                )
        }
    }

    private func packagePair(_ replacement: PickyHubPluginItem, replacementState: String) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: PickyHubTheme.Spacing.field) {
                package(change.current, state: change.current.statusLabel)
                Image(systemName: "arrow.right")
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .accessibilityHidden(true)
                package(replacement, state: replacementState)
            }
            .fixedSize(horizontal: true, vertical: false)
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                package(change.current, state: change.current.statusLabel)
                Image(systemName: "arrow.down")
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .accessibilityHidden(true)
                package(replacement, state: replacementState)
            }
        }
        .padding(PickyHubTheme.Spacing.field)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                .fill(PickyHubTheme.Colors.canvas)
        )
    }

    private func package(_ item: PickyHubPluginItem, state: String) -> some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            Image(systemName: item.metadata.systemImage)
                .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                Text(item.title)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Text(state)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    // MARK: - Actions

    private var actions: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                primaryButton
                keepButton
            }
            .fixedSize(horizontal: true, vertical: false)
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                primaryButton
                keepButton
            }
        }
    }

    @ViewBuilder
    private var primaryButton: some View {
        switch primaryAction {
        case nil:
            EmptyView()
        case .busy:
            if change.isInstallingReplacement, let replacement = change.replacement {
                PickyHubButton(
                    title: L10n.t("hub.plugins.recommendation.action.installing", replacement.title),
                    isBusy: true,
                    action: {}
                )
                .focused($focusedControl, equals: primaryControlID)
            } else {
                PickyHubButton(title: "hub.plugins.recommendation.action.busy", role: .secondary, isBusy: true, action: {})
                    .focused($focusedControl, equals: primaryControlID)
            }
        case .install:
            PickyHubButton(
                title: L10n.t("hub.plugins.recommendation.action.install", change.replacement?.title ?? ""),
                action: onInstall
            )
            .focused($focusedControl, equals: primaryControlID)
        case .retryInstall:
            PickyHubButton(
                title: L10n.t("hub.plugins.recommendation.action.retryInstall", change.replacement?.title ?? ""),
                action: onInstall
            )
            .focused($focusedControl, equals: primaryControlID)
        case .remove:
            PickyHubButton(
                title: L10n.t("hub.plugins.recommendation.action.remove", change.current.title),
                role: .danger,
                action: onRemove
            )
            .focused($focusedControl, equals: primaryControlID)
        case .retryRemove:
            PickyHubButton(
                title: L10n.t("hub.plugins.recommendation.action.retryRemove", change.current.title),
                role: .danger,
                action: onRemove
            )
            .focused($focusedControl, equals: primaryControlID)
        case .review:
            PickyHubButton(
                title: "hub.plugins.recommendation.action.review",
                role: .secondary,
                action: onReplacementDetail
            )
            .accessibilityLabel(Text(L10n.t("hub.plugins.recommendation.action.review.accessibility", change.replacement?.title ?? "")))
            .focused($focusedControl, equals: primaryControlID)
        }
    }

    private var keepButton: some View {
        PickyHubButton(
            title: "hub.plugins.recommendation.action.keep",
            role: .secondary,
            isEnabled: !change.isBusy,
            action: onKeepUsing
        )
        .accessibilityLabel(Text(L10n.t("hub.plugins.recommendation.action.keep.accessibility", change.current.title)))
        .focused($focusedControl, equals: keepControlID)
    }
}
