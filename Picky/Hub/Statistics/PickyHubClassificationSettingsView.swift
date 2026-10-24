//
//  PickyHubClassificationSettingsView.swift
//  Picky
//

import SwiftUI

/// Privacy control for the optional model-backed work-category classifier.
/// The value shown here always comes from a daemon-confirmed snapshot.
struct PickyHubClassificationSettingsView: View {
    @ObservedObject var statisticsStore: PickyHubStatisticsStore

    /// Rows only; the settings page places them in its data card.
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubSettingsRow(
                title: "hub.settings.classification.title",
                detail: "hub.settings.classification.summary",
                showsDivider: false
            ) {
                if hasConfirmedSnapshot {
                    Toggle("hub.settings.classification.title", isOn: toggleBinding)
                        .labelsHidden()
                        .toggleStyle(.switch)
                        .tint(PickyHubTheme.Colors.action)
                        .disabled(statisticsStore.isUpdatingClassification || statisticsStore.isResetting)
                        .accessibilityHint(Text("hub.settings.classification.accessibilityHint"))
                } else {
                    PickyHubSettingsStatusText(text: Text("hub.settings.classification.unknown"))
                }
            }

            if hasStatus {
                PickyHubSettingsRowContent(showsDivider: false) {
                    if statisticsStore.isUpdatingClassification {
                        PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.settings.classification.saving"))
                    }
                    if case .failed(let error) = statisticsStore.state {
                        PickyHubInlineStatus(tone: .error, message: error, actionTitle: "hub.common.retry", action: { statisticsStore.refresh() })
                    } else if let error = statisticsStore.classificationUpdateError {
                        PickyHubInlineStatus(tone: .error, message: error)
                    }
                }
            }

            PickyHubSettingsDetails(
                title: Text("hub.settings.classification.disclosureTitle"),
                details: ["hub.settings.classification.disclosure"],
                showsDivider: true
            )
        }
        .onAppear { statisticsStore.refreshIfNeeded() }
    }

    private var hasStatus: Bool {
        if statisticsStore.isUpdatingClassification || statisticsStore.classificationUpdateError != nil { return true }
        if case .failed = statisticsStore.state { return true }
        return false
    }

    private var hasConfirmedSnapshot: Bool {
        if case .loaded = statisticsStore.state { return true }
        return false
    }

    private var toggleBinding: Binding<Bool> {
        Binding(
            get: { statisticsStore.classificationEnabled },
            set: { enabled in
                Task { await statisticsStore.setClassificationEnabled(enabled) }
            }
        )
    }
}
