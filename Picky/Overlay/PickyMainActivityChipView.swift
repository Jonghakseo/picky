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

    /// When each running tool call was first seen, for the elapsed time on long steps.
    private var startedAt: [String: Date] = [:]

    func update(
        activities: [PickyMainActivity],
        isQuestionPending: Bool,
        deviceControl: PickyDeviceControlActivity? = nil,
        now: Date = Date()
    ) {
        let runningIDs = Set(activities.filter { $0.status == "running" }.compactMap(\.toolCallId))
        startedAt = startedAt.filter { runningIDs.contains($0.key) }
        for id in runningIDs where startedAt[id] == nil { startedAt[id] = now }
        var models = PickyMainActivityConcisePolicy.models(for: activities, startedAt: startedAt)
        if let deviceControl {
            let device = deviceControl.chipModel
            // A `picky chrome` line can say exactly what the device control chip says; one line is
            // enough, and the chip's live state replaces it once it has finished. Any other wording
            // (another tab, waiting for the next step) is news the chip alone carries.
            if let index = models.lastIndex(where: { Self.sameApp($0.icon, device.icon) && $0.label == device.label }) {
                if !models[index].isRunning { models[index] = device }
            } else {
                models.append(device)
            }
        }
        let updated = PickyMainActivityChipPresentation(
            models: models,
            isQuestionPending: isQuestionPending
        )
        guard updated != presentation else { return }
        presentation = updated
    }

    private static func sameApp(_ lhs: PickyMainActivityIcon?, _ rhs: PickyMainActivityIcon?) -> Bool {
        guard case .app(let left, _) = lhs, case .app(let right, _) = rhs else { return false }
        return left == right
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
            if model.isRunning, let startedAt = model.startedAt {
                PickyMainActivityElapsedTime(startedAt: startedAt)
            }
            if !model.isRunning, model.icon != nil {
                // The mark stays to say what finished; the check says it finished.
                Text(Image(systemName: "checkmark"))
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundStyle(DS.Colors.textTertiary)
                    .accessibilityHidden(true)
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
        } else if let icon = model.icon, model.category == .normal {
            PickyMainActivityIconView(icon: icon)
                .pickyRepeatingPulse(isActive: model.isRunning, dimmedOpacity: Self.iconPulseOpacity, halfPeriod: 0.75)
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

    /// A logo fades less than the plain dot: at the dot's depth it reads as blinking.
    private static let iconPulseOpacity = 0.55

    private var accessibilityLabel: String {
        [model.label, model.detail].compactMap { $0 }.joined(separator: ": ")
    }
}

/// The app, service, or step mark in front of an activity line.
private struct PickyMainActivityIconView: View {
    let icon: PickyMainActivityIcon

    var body: some View {
        switch icon {
        case .app(let name, let bundleID):
            if let image = PickyMainActivityAppIcons.icon(name: name, bundleID: bundleID) {
                Image(nsImage: image).resizable().interpolation(.high).scaledToFit()
            } else {
                symbol("macwindow")
            }
        case .brand(let asset, let template):
            Image(asset)
                .renderingMode(template ? .template : .original)
                .resizable()
                .scaledToFit()
                .foregroundStyle(DS.Colors.textPrimary)
                .padding(PickyMainActivityAppIcons.brandInset)
        case .symbol(let name):
            symbol(name)
        }
    }

    private func symbol(_ name: String) -> some View {
        Text(Image(systemName: name))
            .font(PickyHUDTypography.labelMedium)
            .foregroundStyle(DS.Colors.textSecondary)
    }
}

/// App icons by name, looked up once: the card redraws on every activity change.
@MainActor
enum PickyMainActivityAppIcons {
    /// Brand marks fill their box, app icons carry a margin; the inset lines their artwork up.
    static let brandInset: CGFloat = 1 // design-token-exception: optical inset that matches a brand mark to an app icon's built-in margin
    private static var cache: [String: NSImage] = [:]

    static func icon(name: String, bundleID: String?) -> NSImage? {
        let key = bundleID ?? name
        if let cached = cache[key] { return cached }
        let workspace = NSWorkspace.shared
        let url = bundleID.flatMap { workspace.urlForApplication(withBundleIdentifier: $0) }
            ?? workspace.runningApplications.first { $0.localizedName == name }?.bundleURL
        let image = url.map { workspace.icon(forFile: $0.path) }
        // A miss is not kept: an app named before it launches is found once it runs.
        if let image { cache[key] = image }
        return image
    }
}

/// Elapsed time of a running step, shown only once it has run for `threshold`: short steps
/// would only flash a number.
private struct PickyMainActivityElapsedTime: View {
    static let threshold: TimeInterval = 10
    let startedAt: Date
    @State private var isShown = false

    var body: some View {
        Group {
            if isShown {
                Text(startedAt, style: .timer)
                    .font(PickyHUDTypography.metaMonospacedMedium)
                    .monospacedDigit()
                    .foregroundStyle(DS.Colors.textTertiary)
                    .fixedSize()
                    .accessibilityHidden(true)
            }
        }
        .task(id: startedAt) {
            let remaining = startedAt.addingTimeInterval(Self.threshold).timeIntervalSinceNow
            if remaining > 0 {
                isShown = false
                try? await Task.sleep(for: .seconds(remaining))
                guard !Task.isCancelled else { return }
            }
            isShown = true
        }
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
