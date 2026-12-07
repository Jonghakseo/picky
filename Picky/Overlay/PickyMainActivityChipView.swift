//
//  PickyMainActivityChipView.swift
//  Picky
//
//  Cursor-overlay projection for live main-agent activity.
//

import Combine
import SwiftUI

struct PickyMainActivityChipPresentation: Equatable {
    let models: [PickyMainActivityChipModel]
    let isQuestionPending: Bool

    init(models: [PickyMainActivityChipModel], isQuestionPending: Bool) {
        self.models = models
        self.isQuestionPending = isQuestionPending
    }
}

@MainActor
final class PickyMainActivityChipPresentationCache: ObservableObject {
    @Published private(set) var presentation = PickyMainActivityChipPresentation(
        models: [],
        isQuestionPending: false
    )

    func update(activities: [PickyMainActivity], isQuestionPending: Bool, deviceControl: PickyDeviceControlActivity? = nil) {
        var models = PickyMainActivityConcisePolicy.models(for: activities)
        if let deviceControl { models.append(deviceControl.chipModel) }
        let updated = PickyMainActivityChipPresentation(
            models: models,
            isQuestionPending: isQuestionPending
        )
        guard updated != presentation else { return }
        presentation = updated
    }
}

/// Pure projection rules shared by the cursor overlay and its focused tests.
enum PickyMainActivityOverlayPolicy {
    static func shouldShow(
        hasActivities: Bool,
        hasPendingQuestion: Bool,
        questionPanelIsOnThisScreen: Bool
    ) -> Bool {
        // The chips are drawn one window level above the main question panel and follow the
        // pointer, so on the panel's own screen they covered the options and buttons beside it
        // (VM check, 2026-11-14). There the panel already says a question is waiting. On another
        // display the chip stays: it is what tells the user a question is up elsewhere.
        guard !questionPanelIsOnThisScreen else { return false }
        // Purely presence-based, independent of voiceState. Main turns launched from
        // typed input keep the cursor `.idle`, so gating on `.processing` hid the
        // chips for those. Chips are also intentionally kept through `.responding`
        // (they briefly linger beside the response bubble — which anchors bottom
        // while chips anchor top — then fade). CompanionManager bounds staleness by
        // deferring the clear a short beat instead of wiping on response start.
        return hasActivities || hasPendingQuestion
    }
}

/// What the main agent is doing, above the pointer: one card with a line per activity, or the line
/// that says a question is waiting. Until 2026-12 each activity was a dark chip of its own (the type
/// names keep "chip"); the card uses the reply card's surface, so the two read as one family.
struct PickyMainActivityChipStackView: View, Equatable {
    let presentation: PickyMainActivityChipPresentation

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            if presentation.isQuestionPending {
                PickyMainActivityWaitingLine()
            } else {
                ForEach(Array(presentation.models.enumerated()), id: \.offset) { index, model in
                    // The line that started first steps back once a newer one is under it.
                    PickyMainActivityLine(model: model)
                        .opacity(index == 0 && presentation.models.count > 1 ? 0.55 : 1)
                }
            }
        }
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, DS.Spacing.space2)
        .frame(minWidth: 132, maxWidth: 300, alignment: .leading)
        .fixedSize(horizontal: true, vertical: true)
        .pickyFloatingChromeSurface(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

private struct PickyMainActivityLine: View {
    let model: PickyMainActivityChipModel

    var body: some View {
        HStack(spacing: 6) {
            leadingIndicator
                .frame(width: 13)
            Text(model.label)
                .pickyFont(size: 11, weight: .medium)
                .foregroundStyle(DS.Colors.textPrimary)
                .lineLimit(1)
            if let detail = model.detail, !detail.isEmpty {
                Text(detail)
                    .pickyFont(size: 11, weight: .regular, design: .monospaced)
                    .italic(model.category == .thinking)
                    .foregroundStyle(DS.Colors.textSecondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
        }
        .accessibilityLabel(accessibilityLabel)
        .accessibilityValue(model.isRunning ? L10n.t("hud.conversation.status.running") : L10n.t("hud.activity.summary.completed"))
    }

    @ViewBuilder
    private var leadingIndicator: some View {
        if model.category == .thinking {
            HStack(spacing: 2) {
                Circle().frame(width: 3, height: 3)
                Circle().frame(width: 3, height: 3)
                Circle().frame(width: 3, height: 3)
            }
            .foregroundStyle(DS.Colors.textSecondary)
        } else if !model.isRunning {
            Image(systemName: "checkmark")
                .pickyFont(size: 9, weight: .semibold)
                .foregroundStyle(DS.Colors.textSecondary)
        } else if model.category == .pickle {
            // Handing work to a Pickle is told apart by its glyph, where the chip had a blue fill.
            PickyThemeGlyph(slot: .pickle, tint: DS.Colors.accentText)
                .frame(width: 11, height: 11)
                .pickyRepeatingPulse(dimmedOpacity: 0.38, halfPeriod: 0.75)
        } else {
            Circle()
                .fill(DS.Colors.info)
                .frame(width: 6, height: 6)
                .pickyRepeatingPulse(dimmedOpacity: 0.38, halfPeriod: 0.75)
        }
    }

    private var accessibilityLabel: String {
        [model.label, model.detail].compactMap { $0 }.joined(separator: ": ")
    }
}

private struct PickyMainActivityWaitingLine: View {
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "questionmark.circle.fill")
                .pickyFont(size: 11, weight: .semibold)
            Text(L10n.t("overlay.question.waiting"))
                .pickyFont(size: 11, weight: .medium)
        }
        .foregroundStyle(DS.Colors.warningText)
        .accessibilityLabel(L10n.t("overlay.question.waiting.accessibility"))
    }
}
