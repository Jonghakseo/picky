//
//  PickyGuideStepPillView.swift
//  Picky
//
//  The pill that stays up while a guide step waits for the user: "Guide 2/3 | Done | Stop guide".
//  Dark base, cursor-blue tint and hairline, label-size medium text, 26 pt height: the chrome the
//  stop pill (`PickyMainCancelPillView`) had until 2026-12, when that pill moved to the neutral
//  `PickyFloatingChromeSurface`. This pill was not part of that change and keeps the blue chrome,
//  so the two differ when both are up. Text and spacing come from the design tokens, and this view
//  follows the app's text size setting.
//

import Combine
import SwiftUI

private struct PickyGuidePillVisibleContentFramePreferenceKey: PreferenceKey {
    static var defaultValue = CGRect.null

    static func reduce(value: inout CGRect, nextValue: () -> CGRect) {
        value = value.union(nextValue())
    }
}

@MainActor
final class PickyGuideStepPillViewModel: ObservableObject {
    @Published var presentation = PickyGuidePillPresentation(phase: .waiting, stepNumber: 1)
    /// SwiftUI reports the rendered pill and hint in the hosting view's coordinate space so the
    /// transparent panel margins stay click-through.
    @Published var visibleContentFrame = CGRect.null
}

struct PickyGuideStepPillView: View {
    @ObservedObject var viewModel: PickyGuideStepPillViewModel
    let onDone: () -> Void
    let onStop: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var presentation: PickyGuidePillPresentation { viewModel.presentation }
    private var isEmphasized: Bool { presentation.phase == .emphasized }

    var body: some View {
        VStack(spacing: 5) {
            HStack(spacing: 0) {
                stepLabel
                divider
                if presentation.phase == .checking {
                    checkingLabel
                } else {
                    PickyGuidePillButton(
                        title: L10n.t("guide.pill.done"),
                        accessibilityLabel: L10n.t("guide.pill.accessibility.done"),
                        accessibilityHint: isEmphasized ? L10n.t("guide.pill.hint") : nil,
                        style: .primary(emphasized: isEmphasized),
                        reduceMotion: reduceMotion,
                        action: onDone
                    )
                    .padding(.horizontal, DS.Spacing.space1)
                    divider
                    PickyGuidePillButton(
                        title: L10n.t("guide.pill.stop"),
                        accessibilityLabel: L10n.t("guide.pill.accessibility.stop"),
                        accessibilityHint: nil,
                        style: .secondary,
                        reduceMotion: reduceMotion,
                        action: onStop
                    )
                    .padding(.leading, DS.Spacing.space1)
                    .padding(.trailing, DS.Spacing.space2)
                }
            }
            .frame(minHeight: 26)
            .background(
                ZStack {
                    Capsule(style: .continuous)
                        .fill(Color(hex: "#0A1423").opacity(0.72))
                    Capsule(style: .continuous)
                        .fill(DS.Colors.overlayCursorBlue.opacity(0.28))
                }
            )
            .overlay(
                Capsule(style: .continuous)
                    .strokeBorder(Color(hex: "#7FB2FF").opacity(isEmphasized ? 0.95 : 0.5), lineWidth: 0.8)
            )
            .accessibilityElement(children: .contain)
            .accessibilityLabel(Text(accessibilityLabel))
            .background(visibleContentFrameReporter)

            if presentation.showsHint {
                hint
                    .background(visibleContentFrameReporter)
            }
        }
        .fixedSize()
        // Top-aligned in the fixed panel so the pill does not jump when the hint comes and goes.
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .coordinateSpace(name: "PickyGuideStepPill")
        .onPreferenceChange(PickyGuidePillVisibleContentFramePreferenceKey.self) {
            viewModel.visibleContentFrame = $0.insetBy(dx: -4, dy: -4)
        }
        .animation(reduceMotion ? nil : .easeOut(duration: DS.Animation.fast), value: presentation)
    }

    private var stepLabel: some View {
        Text(stepText)
            .font(PickyHUDTypography.statusMedium)
            .monospacedDigit()
            .foregroundStyle(Color(hex: "#CFE1FF").opacity(0.8))
            .lineLimit(1)
            .fixedSize()
            .padding(.leading, DS.Spacing.space3)
            .padding(.trailing, DS.Spacing.space2)
            .accessibilityHidden(true)
    }

    private var checkingLabel: some View {
        HStack(spacing: 6) {
            PickyGuidePillProgressDots(reduceMotion: reduceMotion)
            Text(L10n.t("guide.pill.checking"))
                .lineLimit(1)
                .fixedSize()
        }
        .font(PickyHUDTypography.labelMedium)
        .foregroundStyle(.white.opacity(0.85))
        .padding(.horizontal, DS.Spacing.space3)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(L10n.t("guide.pill.checking")))
    }

    private var hint: some View {
        Text(L10n.t("guide.pill.hint"))
            .font(PickyHUDTypography.minimum)
            .foregroundStyle(Color(hex: "#CFE1FF").opacity(0.7))
            .multilineTextAlignment(.center)
            .lineLimit(2)
            .frame(maxWidth: 300)
            .padding(.horizontal, DS.Spacing.space2)
            .padding(.vertical, DS.Spacing.space1)
            .background(
                // Own backdrop: the hint floats over arbitrary desktops.
                RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous)
                    .fill(Color(hex: "#0A1423").opacity(0.55))
            )
            .accessibilityHidden(true)
    }

    private var divider: some View {
        Rectangle()
            .fill(.white.opacity(0.18))
            .frame(width: 0.8, height: 12)
            .accessibilityHidden(true)
    }

    private var stepText: String {
        L10n.t("guide.pill.stepNumber", presentation.stepNumber)
    }

    private var accessibilityLabel: String {
        L10n.t("guide.pill.stepNumber", presentation.stepNumber)
    }

    private var visibleContentFrameReporter: some View {
        GeometryReader { proxy in
            Color.clear.preference(
                key: PickyGuidePillVisibleContentFramePreferenceKey.self,
                value: proxy.frame(in: .named("PickyGuideStepPill"))
            )
        }
    }
}

/// One of the pill's two buttons. Hover brightens it and a press fills it, with no motion.
private struct PickyGuidePillButton: View {
    enum Style: Equatable {
        case primary(emphasized: Bool)
        case secondary
    }

    let title: String
    let accessibilityLabel: String
    let accessibilityHint: String?
    let style: Style
    let reduceMotion: Bool
    let action: () -> Void

    @State private var isHovering = false

    var body: some View {
        Button(action: action) {
            Text(title)
        }
        .buttonStyle(PickyGuidePillButtonStyle(style: style, isHovering: isHovering))
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : .easeOut(duration: DS.Animation.fast), value: isHovering)
        .accessibilityLabel(Text(accessibilityLabel))
        .modifier(PickyGuidePillHintModifier(hint: accessibilityHint))
    }
}

private struct PickyGuidePillHintModifier: ViewModifier {
    let hint: String?

    func body(content: Content) -> some View {
        if let hint {
            content.accessibilityHint(Text(hint))
        } else {
            content
        }
    }
}

private struct PickyGuidePillButtonStyle: ButtonStyle {
    let style: PickyGuidePillButton.Style
    let isHovering: Bool

    func makeBody(configuration: Configuration) -> some View {
        let pressed = configuration.isPressed
        return configuration.label
            .font(isPrimary ? PickyHUDTypography.labelSemibold : PickyHUDTypography.labelMedium)
            // A button label never shortens to an ellipsis; the pill grows to fit it.
            .lineLimit(1)
            .fixedSize()
            .foregroundStyle(foreground(pressed: pressed))
            .padding(.horizontal, isPrimary ? DS.Spacing.space3 : DS.Spacing.space2)
            .frame(height: 20)
            .background(Capsule(style: .continuous).fill(fill(pressed: pressed)))
            .contentShape(Capsule(style: .continuous))
    }

    private var isPrimary: Bool {
        if case .primary = style { return true }
        return false
    }

    private func foreground(pressed: Bool) -> Color {
        switch style {
        case .primary:
            return .white
        case .secondary:
            return Color(hex: "#CFE1FF").opacity(pressed || isHovering ? 1 : 0.75)
        }
    }

    private func fill(pressed: Bool) -> Color {
        switch style {
        case .primary(let emphasized):
            let base = emphasized ? 0.95 : 0.55
            let opacity = pressed ? 1 : (isHovering ? min(1, base + 0.25) : base)
            return DS.Colors.overlayCursorBlue.opacity(opacity)
        case .secondary:
            return Color.white.opacity(pressed ? 0.16 : (isHovering ? 0.09 : 0))
        }
    }
}

/// Three dots with a moving highlight. A clock drives it (no repeating animation); Reduce Motion holds it still.
private struct PickyGuidePillProgressDots: View {
    let reduceMotion: Bool

    var body: some View {
        if reduceMotion {
            dots(highlighted: 0)
        } else {
            TimelineView(.animation(minimumInterval: 0.3)) { timeline in
                dots(highlighted: Int(timeline.date.timeIntervalSinceReferenceDate / 0.3) % 3)
            }
        }
    }

    private func dots(highlighted: Int) -> some View {
        HStack(spacing: 2) {
            ForEach(0..<3, id: \.self) { index in
                Circle()
                    .fill(.white.opacity(index == highlighted ? 0.9 : 0.4))
                    .frame(width: 3, height: 3)
            }
        }
        .accessibilityHidden(true)
    }
}
