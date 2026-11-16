//
//  PickyOnboardingComponents.swift
//  Picky
//
//  Building blocks shared by the setup screens: stepper, shell, card rows,
//  status labels. They compose the Hub tokens and controls (`PickyHubTheme`,
//  `PickyHubButton`, `PickyHubTextLink`, `pickyHubCard`, `pickyFont`) and add
//  no new colors, radii, or type sizes.
//

import SwiftUI

typealias PickyOnboardingColors = PickyHubTheme.Colors
typealias PickyOnboardingType = PickyHubTheme.Typography

enum PickyOnboardingTone {
    case success, info, warning, danger, neutral

    var color: Color {
        switch self {
        case .success: PickyHubTheme.Colors.success
        case .info: PickyHubTheme.Colors.action
        case .warning: PickyHubTheme.Colors.warning
        case .danger: PickyHubTheme.Colors.danger
        case .neutral: PickyHubTheme.Colors.textSecondary
        }
    }
}

// MARK: - Text and symbols

struct PickyOnboardingText: View {
    let text: String
    var size: CGFloat = PickyOnboardingType.bodySmall
    var weight: Font.Weight = .regular
    var color: Color = PickyOnboardingColors.textSecondary

    var body: some View {
        Text(verbatim: text)
            .pickyFont(size: size, weight: weight)
            .foregroundColor(color)
            .fixedSize(horizontal: false, vertical: true)
            .pickyHubSelectableText()
    }
}

/// SF Symbols ride inside `Text` so they also render in offscreen galleries.
struct PickyOnboardingGlyph: View {
    let name: String
    var color: Color = PickyOnboardingColors.textSecondary
    var size: CGFloat = 14
    var weight: Font.Weight = .medium

    var body: some View {
        Text(Image(systemName: name))
            .pickyFont(size: size, weight: weight)
            .foregroundColor(color)
            .accessibilityHidden(true)
    }
}

struct PickyOnboardingStatusLabel: View {
    let icon: String
    let text: String
    let tone: PickyOnboardingTone

    var body: some View {
        HStack(spacing: 6) {
            PickyOnboardingGlyph(name: icon, color: tone.color, size: 13)
            Text(verbatim: text)
                .pickyFont(size: 13, weight: .medium)
                .foregroundColor(tone.color)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}

struct PickyOnboardingProgressLine: View {
    let text: String

    var body: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            PickyOnboardingText(text: text)
        }
        .accessibilityElement(children: .combine)
    }
}

struct PickyOnboardingNotice: View {
    let text: String
    var icon = "info.circle"

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            PickyOnboardingGlyph(name: icon).padding(.top, 1)
            PickyOnboardingText(text: text)
        }
    }
}

struct PickyOnboardingHairline: View {
    var body: some View {
        Rectangle().fill(PickyOnboardingColors.borderSoft).frame(height: 1)
    }
}

struct PickyOnboardingTitle: View {
    let title: String
    let subtitle: String

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: title)
                .pickyFont(size: PickyOnboardingType.pageTitle, weight: .semibold)
                .tracking(-0.8)
                .foregroundColor(PickyOnboardingColors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            PickyOnboardingText(text: subtitle, size: PickyOnboardingType.body)
        }
    }
}

// MARK: - Buttons

/// A Hub button that looks its title up by localization key.
func pickyOnboardingButton(
    _ titleKey: String,
    role: PickyHubButtonRole = .primary,
    enabled: Bool = true,
    busy: Bool = false,
    minWidth: CGFloat? = nil,
    action: @escaping () -> Void
) -> some View {
    PickyHubButton(title: titleKey, role: role, isBusy: busy, isEnabled: enabled, minWidth: minWidth, action: action)
}

// MARK: - Card and rows

struct PickyOnboardingCard<Content: View>: View {
    let content: Content

    init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    var body: some View {
        VStack(spacing: 0) { content }
            .frame(maxWidth: .infinity)
            .pickyHubCard()
    }
}

struct PickyOnboardingRow<Trailing: View>: View {
    let icon: String?
    let iconTone: PickyOnboardingTone
    let title: String
    let detail: String?
    let dimmed: Bool
    let trailing: Trailing

    init(
        icon: String? = nil,
        iconTone: PickyOnboardingTone = .neutral,
        title: String,
        detail: String? = nil,
        dimmed: Bool = false,
        @ViewBuilder trailing: () -> Trailing
    ) {
        self.icon = icon
        self.iconTone = iconTone
        self.title = title
        self.detail = detail
        self.dimmed = dimmed
        self.trailing = trailing()
    }

    var body: some View {
        HStack(alignment: .center, spacing: 14) {
            if let icon {
                PickyOnboardingGlyph(name: icon, color: iconTone.color, size: 15).frame(width: 24)
            }
            VStack(alignment: .leading, spacing: 4) {
                PickyOnboardingText(
                    text: title,
                    size: PickyOnboardingType.body,
                    weight: .medium,
                    color: PickyOnboardingColors.textPrimary
                )
                if let detail { PickyOnboardingText(text: detail) }
            }
            Spacer(minLength: 12)
            trailing
        }
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .frame(maxWidth: .infinity, alignment: .leading)
        .opacity(dimmed ? PickyHubTheme.Control.disabledOpacity : 1)
        .accessibilityElement(children: .contain)
    }
}

// MARK: - Stepper

enum PickyOnboardingStepState {
    case done, active, pending, attention

    var accessibilityKey: String {
        switch self {
        case .done: "onboarding.step.state.done"
        case .active: "onboarding.step.state.active"
        case .pending: "onboarding.step.state.pending"
        case .attention: "onboarding.step.state.attention"
        }
    }
}

private struct PickyOnboardingStepMarker: View {
    let number: Int
    let state: PickyOnboardingStepState
    @Environment(\.pickyAppFontScale) private var scale

    var body: some View {
        ZStack {
            switch state {
            case .done:
                Circle().fill(PickyOnboardingColors.successBackground)
                PickyOnboardingGlyph(name: "checkmark", color: PickyOnboardingColors.success, size: 11, weight: .bold)
            case .active:
                Circle().fill(PickyOnboardingColors.action)
                Text(verbatim: "\(number)")
                    .pickyFont(size: 13, weight: .semibold)
                    .foregroundColor(PickyOnboardingColors.textOnAction)
            case .pending:
                Circle().stroke(PickyOnboardingColors.border, lineWidth: 1)
                Text(verbatim: "\(number)")
                    .pickyFont(size: 13, weight: .medium)
                    .foregroundColor(PickyOnboardingColors.textSecondary)
            case .attention:
                Circle().stroke(PickyHubTheme.Colors.danger, lineWidth: 1.5)
                PickyOnboardingGlyph(name: "exclamationmark", color: PickyHubTheme.Colors.danger, size: 12, weight: .bold)
            }
        }
        .frame(width: 24 * scale, height: 24 * scale)
    }
}

struct PickyOnboardingStepper: View {
    let states: [PickyOnboardingStepState]
    private let titleKeys = ["onboarding.step.account", "onboarding.step.permissions", "onboarding.step.request"]

    var body: some View {
        HStack(spacing: 12) {
            ForEach(Array(titleKeys.enumerated()), id: \.offset) { index, key in
                let state = index < states.count ? states[index] : .pending
                HStack(spacing: 8) {
                    PickyOnboardingStepMarker(number: index + 1, state: state)
                    Text(verbatim: L10n.t(key))
                        .pickyFont(size: 13, weight: state == .active ? .semibold : .regular)
                        .foregroundColor(state == .pending
                            ? PickyOnboardingColors.textSecondary
                            : PickyOnboardingColors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel(L10n.t("onboarding.step.accessibility", index + 1, L10n.t(key), L10n.t(state.accessibilityKey)))
                if index < titleKeys.count - 1 {
                    Rectangle().fill(PickyOnboardingColors.border).frame(width: 28, height: 1)
                }
            }
        }
    }
}

// MARK: - Shell

/// Window chrome of every setup screen: stepper on top, scrolling content that
/// centers when short, and a footer that keeps Help and Settings reachable.
struct PickyOnboardingShell<Content: View>: View {
    let states: [PickyOnboardingStepState]
    var maxColumn: CGFloat = 560
    let persistenceFailed: Bool
    var showsContinueLater = false
    let actions: PickyOnboardingActions
    let content: Content
    @Environment(\.pickyAppFontScale) private var scale

    init(
        states: [PickyOnboardingStepState],
        maxColumn: CGFloat = 560,
        persistenceFailed: Bool,
        showsContinueLater: Bool = false,
        actions: PickyOnboardingActions,
        @ViewBuilder content: () -> Content
    ) {
        self.states = states
        self.maxColumn = maxColumn
        self.persistenceFailed = persistenceFailed
        self.showsContinueLater = showsContinueLater
        self.actions = actions
        self.content = content()
    }

    var body: some View {
        VStack(spacing: 0) {
            PickyOnboardingStepper(states: states)
                .padding(.top, 28)
                .padding(.horizontal, PickyHubTheme.Layout.contentHorizontalPadding)
            GeometryReader { proxy in
                let column = max(280, min(proxy.size.width - PickyHubTheme.Layout.contentHorizontalPadding * 2,
                                          maxColumn * min(scale, 1.25)))
                ScrollView(.vertical) {
                    VStack(alignment: .leading, spacing: 20) { content }
                        .frame(width: column, alignment: .leading)
                        .padding(.vertical, 20)
                        .frame(maxWidth: .infinity)
                        .frame(minHeight: proxy.size.height)
                }
            }
            footer
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(PickyOnboardingColors.canvas)
    }

    private var footer: some View {
        HStack(spacing: 12) {
            PickyHubTextLink(title: "onboarding.footer.help", action: actions.openHelp)
            PickyHubTextLink(title: "onboarding.footer.settings", action: actions.openSettings)
            if showsContinueLater {
                PickyHubTextLink(title: "onboarding.unavailable.later", action: actions.continueLater)
            }
            Spacer(minLength: 8)
            if persistenceFailed {
                PickyOnboardingStatusLabel(
                    icon: "exclamationmark.triangle.fill",
                    text: L10n.t("onboarding.footer.saveFailed"),
                    tone: .warning
                )
                PickyHubTextLink(title: "onboarding.footer.retrySave", action: actions.retrySave)
            } else {
                PickyOnboardingText(text: L10n.t("onboarding.footer.saved"))
            }
        }
        .padding(.horizontal, PickyHubTheme.Layout.contentHorizontalPadding)
        .padding(.bottom, 12)
    }
}
