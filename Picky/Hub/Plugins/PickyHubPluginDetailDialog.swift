//
//  PickyHubPluginDetailDialog.swift
//  Picky
//

import SwiftUI

struct PickyHubPluginDetailDialog: View {
    private let initialItem: PickyHubPluginItem
    private let onInstall: () -> Void
    private let onRemove: () -> Void
    @EnvironmentObject private var modalHost: PickyHubModalHost
    @EnvironmentObject private var pluginCatalog: PickyHubPluginCatalogViewModel
    @State private var confirmsRemoval = false

    init(item: PickyHubPluginItem, onInstall: @escaping () -> Void, onRemove: @escaping () -> Void) {
        self.initialItem = item
        self.onInstall = onInstall
        self.onRemove = onRemove
    }

    private var item: PickyHubPluginItem {
        pluginCatalog.item(id: initialItem.id) ?? initialItem
    }

    private var meta: String {
        var parts = [item.metadata.category.title, item.metadata.provider]
        if let version = item.installedVersion {
            parts.append("v\(version)")
        }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubModalHeader(meta: meta, title: item.title, onClose: { modalHost.dismiss() })

            Text(item.summary)
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
                .padding(.top, PickyHubTheme.Spacing.field)

            if !item.useCases.isEmpty {
                Text("hub.plugins.detail.useCases")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .padding(.top, PickyHubTheme.Spacing.group)

                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    ForEach(item.useCases, id: \.self) { useCase in
                        Label(useCase, systemImage: "circle.fill")
                            .labelStyle(PickyHubPluginUseCaseLabelStyle())
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    }
                }
                .pickyHubSelectableText()
                .padding(.top, PickyHubTheme.Spacing.related)
            }

            if let setup = item.setupInstructions {
                Text("hub.plugins.detail.setup")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .padding(.top, PickyHubTheme.Spacing.group)

                Text(setup)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
                    .padding(.top, PickyHubTheme.Spacing.related)
            }

            if let change = pluginCatalog.recommendationChange(for: item.id) {
                recommendationNote(change)
                    .padding(.top, PickyHubTheme.Spacing.group)
            }

            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubBadgePill(text: item.statusLabel)
                if item.isBusy {
                    ProgressView()
                        .controlSize(.small)
                        .accessibilityLabel(Text("hub.plugins.detail.actionInProgress"))
                }
            }
            .padding(.top, PickyHubTheme.Spacing.group)

            if let explanation = item.statusExplanation {
                PickyHubInlineStatus(tone: item.statusTone, message: explanation)
                    .padding(.top, PickyHubTheme.Spacing.field)
            }

            if let error = item.errorMessage {
                PickyHubInlineStatus(tone: .error, message: error)
                    .padding(.top, PickyHubTheme.Spacing.field)
            }

            if confirmsRemoval && item.canRemove {
                inlineRemovalConfirmation
                    .padding(.top, PickyHubTheme.Spacing.field)
            }

            actionRow
                .padding(.top, PickyHubTheme.Spacing.group)
                .overlay(alignment: .top) {
                    Rectangle()
                        .fill(PickyHubTheme.Colors.borderSoft)
                        .frame(height: 1)
                }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }

    /// Stays after "keep using" hides the page notice, so the reason is never lost.
    private func recommendationNote(_ change: PickyHubPluginRecommendation) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Image(systemName: "arrow.triangle.swap")
                    .accessibilityHidden(true)
                Text("hub.plugins.recommendation.label")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
            }
            .foregroundColor(PickyHubTheme.Colors.textSecondary)

            Text(L10n.t(change.recommendation.reasonKey))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()

            if let replacement = change.replacement, let replacementState = change.replacementStateLabel {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Image(systemName: replacement.metadata.systemImage)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .accessibilityHidden(true)
                    Text(replacement.title)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    PickyHubBadgePill(text: replacementState)
                }
                .accessibilityElement(children: .combine)

                Text(replacement.summary)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()

                if let error = replacement.errorMessage {
                    PickyHubInlineStatus(tone: .error, message: error)
                } else if let explanation = replacement.statusExplanation {
                    PickyHubInlineStatus(tone: replacement.statusTone, message: explanation)
                }

                if change.isInstallingReplacement {
                    PickyHubButton(
                        title: L10n.t("hub.plugins.recommendation.action.installing", replacement.title),
                        role: .secondary, isBusy: true, action: {}
                    )
                } else if change.canInstallReplacement {
                    PickyHubButton(
                        title: L10n.t("hub.plugins.recommendation.action.install", replacement.title),
                        role: .secondary,
                        action: { pluginCatalog.installReplacement(for: change.id) }
                    )
                }
            }
        }
        .padding(PickyHubTheme.Spacing.field)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                .fill(PickyHubTheme.Colors.canvas)
        )
        .accessibilityElement(children: .contain)
    }

    private var actionRow: some View {
        ViewThatFits(in: .horizontal) {
            actionLayout(isVertical: false)
            actionLayout(isVertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    @ViewBuilder
    private func actionLayout(isVertical: Bool) -> some View {
        if isVertical {
            VStack(alignment: .trailing, spacing: PickyHubTheme.Spacing.related) {
                PickyHubButton(title: "hub.plugins.detail.done", role: .secondary, action: { modalHost.dismiss() })
                mutationButton
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        } else {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                PickyHubButton(title: "hub.plugins.detail.done", role: .secondary, action: { modalHost.dismiss() })
                mutationButton
            }
            .fixedSize(horizontal: true, vertical: false)
        }
    }

    @ViewBuilder
    private var mutationButton: some View {
        if item.canRemoveDuplicates {
            PickyHubButton(title: "hub.plugins.duplicate.remove", role: .danger, isBusy: item.isBusy) {
                pluginCatalog.removeDuplicates(item)
            }
            .accessibilityLabel(Text(L10n.t("hub.plugins.duplicate.remove.accessibility", item.title)))
        }
        if item.allowsBulkUpdate {
            PickyHubButton(title: "hub.plugins.card.update", role: .secondary, isBusy: item.isBusy) {
                pluginCatalog.update(item)
            }
        }
        if item.canRemove {
            PickyHubButton(
                title: confirmsRemoval ? "hub.plugins.detail.confirmRemove" : "hub.plugins.detail.remove",
                role: .danger,
                isBusy: item.isBusy,
                action: { confirmsRemoval ? remove() : (confirmsRemoval = true) }
            )
        } else if item.canInstall {
            PickyHubButton(
                title: "hub.plugins.detail.install",
                role: .primary,
                isBusy: item.isBusy,
                action: onInstall
            )
        }
    }

    private var inlineRemovalConfirmation: some View {
        ViewThatFits(in: .horizontal) {
            removalConfirmationLayout(isVertical: false)
            removalConfirmationLayout(isVertical: true)
        }
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .pickyHubCard(fill: PickyHubTheme.Colors.dangerTint, border: PickyHubTheme.Colors.danger)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private func removalConfirmationLayout(isVertical: Bool) -> some View {
        if isVertical {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                removalPrompt
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    PickyHubButton(title: "common.cancel", role: .secondary, action: { confirmsRemoval = false })
                    PickyHubButton(title: "hub.plugins.detail.remove", role: .danger, isBusy: item.isBusy, action: remove)
                }
            }
        } else {
            HStack(alignment: .center, spacing: PickyHubTheme.Spacing.related) {
                removalPrompt
                Spacer(minLength: PickyHubTheme.Spacing.related)
                PickyHubButton(title: "common.cancel", role: .secondary, action: { confirmsRemoval = false })
                PickyHubButton(title: "hub.plugins.detail.remove", role: .danger, isBusy: item.isBusy, action: remove)
            }
            .fixedSize(horizontal: true, vertical: false)
        }
    }

    private var removalPrompt: some View {
        Text("hub.plugins.detail.remove.prompt")
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .pickyHubSelectableText()
    }

    private func remove() {
        confirmsRemoval = false
        onRemove()
    }
}

private struct PickyHubPluginUseCaseLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
            configuration.icon
                .pickyFont(size: 5, weight: .semibold)
                .accessibilityHidden(true)
            configuration.title
        }
    }
}
