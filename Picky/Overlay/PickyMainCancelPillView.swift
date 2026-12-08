//
//  PickyMainCancelPillView.swift
//  Picky
//
//  The pill at the top of the screen while the main agent works: stop, with the
//  Escape shortcut beside it, and close the reply. One capsule on the surface
//  of the reply card (`PickyFloatingChromeSurface`). Until 2026-12 it was two
//  navy capsules and a caption capsule under them that said the shortcut.
//

import SwiftUI

private struct PickyMainCancelPillVisibleContentFramePreferenceKey: PreferenceKey {
    static var defaultValue = CGRect.null

    static func reduce(value: inout CGRect, nextValue: () -> CGRect) {
        value = value.union(nextValue())
    }
}

struct PickyMainCancelPillView: View {
    @ObservedObject var viewModel: PickyMainCancelPillViewModel
    let onHoverChanged: (Bool) -> Void
    let onCancel: () -> Void
    let onDismissReplyHoverChanged: (Bool) -> Void
    let onDismissReply: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var state: PickyMainCancelPillState { viewModel.state }

    /// The cursor overlay does not follow the HUD text size, so the pill's sizes are fixed.
    private static let segmentHeight: CGFloat = 28
    private static let labelSize: CGFloat = 11.5
    private static let hintSize: CGFloat = 10

    var body: some View {
        VStack(spacing: 5) {
            HStack(spacing: 0) {
                stopButton
                if viewModel.replyControl != .hidden {
                    divider
                    replyControl
                }
            }
            .font(.system(size: Self.labelSize, weight: .medium)) // design-token-exception: fixed label size; the cursor overlay does not follow HUD text scale
            .clipShape(Capsule(style: .continuous))
            .pickyFloatingChromeSurface(Capsule(style: .continuous))
            .background(visibleContentFrameReporter)

            if state == .rest, viewModel.isDismissReplyHovered {
                dismissReplyHint
                    .background(visibleContentFrameReporter)
            }
        }
        .fixedSize()
        // Top-aligned within the fixed panel so the pill does not jump
        // vertically when the hint appears and disappears.
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .coordinateSpace(name: "PickyMainCancelPill")
        .onPreferenceChange(PickyMainCancelPillVisibleContentFramePreferenceKey.self) {
            viewModel.visibleContentFrame = $0.insetBy(dx: -4, dy: -4)
        }
        .animation(reduceMotion ? nil : .easeOut(duration: DS.Animation.fast), value: state)
        .animation(reduceMotion ? nil : .easeOut(duration: DS.Animation.fast), value: viewModel.replyControl)
        .animation(reduceMotion ? nil : .easeOut(duration: DS.Animation.fast), value: viewModel.isDismissReplyHovered)
    }

    private var stopButton: some View {
        Button(action: onCancel) {
            stopLabel
                .lineLimit(1)
                .fixedSize()
                .padding(.horizontal, DS.Spacing.space3)
                .frame(height: Self.segmentHeight)
                .background(stopFill)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover(perform: onHoverChanged)
        .accessibilityLabel(Text(accessibilityLabel))
    }

    @ViewBuilder
    private var replyControl: some View {
        switch viewModel.replyControl {
        case .available:
            Button(action: onDismissReply) {
                Text(L10n.t("overlay.mainCancel.dismissReply"))
                    .lineLimit(1)
                    .fixedSize()
                    .foregroundStyle(viewModel.isDismissReplyHovered ? DS.Colors.textPrimary : DS.Colors.textSecondary)
                    .padding(.horizontal, DS.Spacing.space3)
                    .frame(height: Self.segmentHeight)
                    .background(viewModel.isDismissReplyHovered ? DS.Colors.surface3 : Color.clear)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover(perform: onDismissReplyHoverChanged)
            .accessibilityLabel(Text(L10n.t("overlay.mainCancel.accessibility.dismissReply")))
        case .dismissedConfirmation:
            HStack(spacing: 5) {
                Image(systemName: "checkmark")
                    .font(.system(size: 9, weight: .semibold)) // design-token-exception: checkmark glyph sized to the fixed 11.5pt pill label
                Text(L10n.t("overlay.mainCancel.replyDismissed"))
                    .lineLimit(1)
                    .fixedSize()
            }
            .foregroundStyle(DS.Colors.textTertiary)
            .padding(.horizontal, DS.Spacing.space3)
            .frame(height: Self.segmentHeight)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(L10n.t("overlay.mainCancel.accessibility.replyDismissed")))
        case .hidden:
            EmptyView()
        }
    }

    /// What a click does, what one more press of Escape does, or that the work stopped.
    @ViewBuilder
    private var stopLabel: some View {
        switch state {
        case .rest, .hover:
            HStack(spacing: 6) {
                stopIcon(DS.Colors.textPrimary)
                Text(L10n.t("overlay.mainCancel.stop"))
                    .foregroundStyle(DS.Colors.textPrimary)
                // The shortcut, where a caption under the pill used to say it.
                HStack(spacing: 3) {
                    keycap(tint: DS.Colors.textTertiary, isPressed: false)
                    Text(verbatim: "×2")
                        .font(.system(size: Self.hintSize, weight: .medium)) // design-token-exception: fixed hint size; the cursor overlay does not follow HUD text scale
                        .foregroundStyle(DS.Colors.textTertiary)
                }
                .padding(.leading, 2) // design-token-exception: sets the key hint a little apart from the label it explains
                .accessibilityHidden(true)
            }
        case .escapeArmed:
            HStack(spacing: 6) {
                stopIcon(DS.Colors.accentText)
                keycap(tint: DS.Colors.accentText, isPressed: true)
                Text(L10n.t("overlay.mainCancel.escapeArmed"))
            }
            .foregroundStyle(DS.Colors.accentText)
        case .cancelled:
            HStack(spacing: 6) {
                stopIcon(DS.Colors.textTertiary)
                Text(L10n.t("overlay.mainCancel.cancelled"))
            }
            .foregroundStyle(DS.Colors.textTertiary)
        }
    }

    /// Hover is a neutral fill; the first press of Escape tints the control so the second press is expected.
    private var stopFill: Color {
        switch state {
        case .rest, .cancelled: Color.clear
        case .hover: DS.Colors.surface3
        case .escapeArmed: DS.Colors.accentSubtle
        }
    }

    private var divider: some View {
        Rectangle()
            .fill(DS.Colors.borderStrong)
            .frame(width: 1, height: 14)
            .accessibilityHidden(true)
    }

    private var visibleContentFrameReporter: some View {
        GeometryReader { proxy in
            Color.clear.preference(
                key: PickyMainCancelPillVisibleContentFramePreferenceKey.self,
                value: proxy.frame(in: .named("PickyMainCancelPill"))
            )
        }
    }

    private var accessibilityLabel: String {
        switch state {
        case .rest, .hover:
            L10n.t("overlay.mainCancel.accessibility")
        case .escapeArmed:
            L10n.t("overlay.mainCancel.accessibility.escapeArmed")
        case .cancelled:
            L10n.t("overlay.mainCancel.accessibility.cancelled")
        }
    }

    private func stopIcon(_ color: Color) -> some View {
        RoundedRectangle(cornerRadius: 2, style: .continuous) // design-token-exception: 7pt stop glyph; the 6pt compact radius would make it a circle
            .fill(color)
            .frame(width: 7, height: 7)
    }

    /// Under the pill only while the pointer is on "close reply": what that leaves running.
    private var dismissReplyHint: some View {
        Text(L10n.t("overlay.mainCancel.dismissReplyHint"))
            .lineLimit(1)
            .fixedSize()
            .font(.system(size: Self.hintSize, weight: .regular)) // design-token-exception: fixed hint size; the cursor overlay does not follow HUD text scale
            .foregroundStyle(DS.Colors.textSecondary)
            .padding(.horizontal, DS.Spacing.space2)
            .frame(height: 22)
            .pickyFloatingChromeSurface(Capsule(style: .continuous))
            .accessibilityHidden(true)
    }

    private func keycap(tint: Color, isPressed: Bool) -> some View {
        Text(L10n.t("overlay.mainCancel.escapeKey"))
            .font(.system(size: Self.hintSize, weight: .medium, design: .monospaced)) // design-token-exception: fixed hint size; the cursor overlay does not follow HUD text scale
            .foregroundStyle(tint)
            .fixedSize()
            .padding(.horizontal, DS.Spacing.space1)
            .frame(height: 16)
            .background(
                RoundedRectangle(cornerRadius: 4, style: .continuous) // design-token-exception: 16pt keycap; the 6pt compact radius reads as a pill at this height
                    .fill(tint.opacity(isPressed ? 0.18 : 0))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 4, style: .continuous) // design-token-exception: 16pt keycap; the 6pt compact radius reads as a pill at this height
                    .strokeBorder(tint.opacity(0.45), lineWidth: 0.8)
            )
    }
}
