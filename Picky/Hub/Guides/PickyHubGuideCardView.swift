//
//  PickyHubGuideCardView.swift
//  Picky
//

import SwiftUI

struct PickyHubGuideCardView: View {
    let entry: PickyHubGuideEntry
    var isFocused = false
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovering = false

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 0) {
                thumbnail
                    .aspectRatio(PickyHubGuideViewerDialog.mediaAspectRatio, contentMode: .fit)

                VStack(alignment: .leading, spacing: 0) {
                    Text(entry.title.resolved(for: LocaleManager.shared.effectiveLocale))
                        .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                        .tracking(-0.4)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)

                    Text(entry.summary.resolved(for: LocaleManager.shared.effectiveLocale))
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, PickyHubTheme.Spacing.related)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(PickyHubTheme.Spacing.cardInset)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .pickyHubCard(
                radius: PickyHubTheme.Radius.card,
                fill: PickyHubTheme.Colors.surface,
                border: isHovering ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.border
            )
            .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
        }
        .buttonStyle(.plain)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.card)
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
        .accessibilityLabel(accessibilityLabel)
        .accessibilityHint(Text("hub.guides.card.openHint"))
    }

    private var thumbnail: some View {
        PickyHubGuideCoverImage(mediaName: entry.coverMediaName(for: LocaleManager.shared.effectiveLocale))
    }

    private var accessibilityLabel: Text {
        Text("\(entry.title.resolved(for: LocaleManager.shared.effectiveLocale)), \(L10n.t("hub.guides.card.openHint"))")
    }
}
