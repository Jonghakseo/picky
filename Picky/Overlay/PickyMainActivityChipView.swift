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

struct PickyMainActivityChipStackView: View, Equatable {
    let presentation: PickyMainActivityChipPresentation

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.xs) {
            if presentation.isQuestionPending {
                PickyMainActivityWaitingChipView()
            } else {
                ForEach(Array(presentation.models.enumerated()), id: \.offset) { index, model in
                    PickyMainActivityChipView(model: model)
                        .opacity(index == 0 && presentation.models.count > 1 ? 0.55 : 1)
                }
            }
        }
        .fixedSize(horizontal: true, vertical: true)
        .accessibilityElement(children: .combine)
    }
}

private struct PickyMainActivityChipView: View {
    let model: PickyMainActivityChipModel

    private var colors: PickyMainActivityChipColors {
        model.category == .pickle ? .pickle : .standard
    }

    var body: some View {
        HStack(spacing: 6) {
            leadingIndicator
            Text(model.label)
                .pickyFont(size: 11, weight: .medium)
                .lineLimit(1)
            if let detail = model.detail, !detail.isEmpty {
                Text(detail)
                    .pickyFont(size: 11, weight: .regular, design: .monospaced)
                    .italic(model.category == .thinking)
                    .foregroundStyle(colors.detail)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
        }
        .foregroundStyle(colors.label)
        .padding(.horizontal, DS.Spacing.sm)
        .frame(minWidth: 132, maxWidth: 300, minHeight: 30, maxHeight: 30, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(colors.background)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(colors.border, lineWidth: 0.8)
        )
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
            .foregroundStyle(colors.label)
            .frame(width: 13)
        } else if model.isRunning {
            PickyMainActivityPulsingDot(color: colors.label)
        } else {
            Image(systemName: "checkmark")
                .pickyFont(size: 9, weight: .semibold)
                .frame(width: 9, height: 9)
        }
    }

    private var accessibilityLabel: String {
        [model.label, model.detail].compactMap { $0 }.joined(separator: ": ")
    }
}

private struct PickyMainActivityWaitingChipView: View {
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "questionmark.circle.fill")
                .pickyFont(size: 11, weight: .semibold)
            Text(L10n.t("overlay.question.waiting"))
                .pickyFont(size: 11, weight: .medium)
        }
        .foregroundStyle(PickyMainActivityChipColors.waiting.label)
        .padding(.horizontal, DS.Spacing.sm)
        .frame(minWidth: 132, minHeight: 30, maxHeight: 30, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(PickyMainActivityChipColors.waiting.background)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(PickyMainActivityChipColors.waiting.border, lineWidth: 0.8)
        )
        .accessibilityLabel(L10n.t("overlay.question.waiting.accessibility"))
    }
}

private struct PickyMainActivityPulsingDot: View {
    let color: Color

    var body: some View {
        Circle()
            .fill(color)
            .frame(width: 6, height: 6)
            .pickyRepeatingPulse(dimmedOpacity: 0.38, halfPeriod: 0.75)
    }
}

private struct PickyMainActivityChipColors {
    let background: Color
    let border: Color
    let label: Color
    let detail: Color

    // These component-specific colors are the approved cursor-overlay palette;
    // no existing semantic token represents its translucent desktop layer.
    static let standard = Self(
        background: Color(red: 28 / 255, green: 30 / 255, blue: 36 / 255).opacity(0.92),
        border: Color.white.opacity(0.22),
        label: Color.white.opacity(0.92),
        detail: Color.white.opacity(0.5)
    )
    static let pickle = Self(
        background: Color(red: 23 / 255, green: 52 / 255, blue: 102 / 255).opacity(0.95),
        border: Color(red: 120 / 255, green: 170 / 255, blue: 1).opacity(0.5),
        label: Color(hex: "#D6E5FF"),
        detail: Color(hex: "#D6E5FF").opacity(0.7)
    )
    static var waiting: Self {
        Self(
            background: DS.Colors.surface1.opacity(0.97),
            border: Color(red: 250 / 255, green: 199 / 255, blue: 117 / 255).opacity(0.55),
            label: Color(hex: "#FAC775"),
            detail: Color(hex: "#FAC775")
        )
    }
}
