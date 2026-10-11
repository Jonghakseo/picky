//
//  PickyHubGuideViewerDialog.swift
//  Picky
//
//  Steps through a guide one screen at a time: media on top, its caption
//  below, and Previous / Next underneath. GIFs play unless Reduce Motion is
//  on; the play control lets the reader choose either way.
//

import AppKit
import SwiftUI

struct PickyHubGuideViewerDialog: View {
    let entry: PickyHubGuideEntry
    @EnvironmentObject private var modalHost: PickyHubModalHost
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var index = 0
    /// nil follows Reduce Motion; set once the reader toggles playback.
    @State private var playbackChoice: Bool?

    /// Media aspect ratio produced by `tools/hub-guides`.
    static let mediaAspectRatio: CGFloat = 16 / 10

    /// nil only for an entry with no steps; the catalog drops those, but the
    /// dialog takes any entry.
    private var step: PickyHubGuideEntry.Step? {
        entry.steps.isEmpty ? nil : entry.steps[min(index, entry.steps.count - 1)]
    }
    private var isLastStep: Bool { index >= entry.steps.count - 1 }
    private var isPlaying: Bool { playbackChoice ?? !reduceMotion }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubModalHeader(
                meta: entry.steps.count > 1 ? progressText : nil,
                title: entry.title.resolved(for: locale),
                onClose: { modalHost.dismiss() }
            )

            media
                .padding(.top, PickyHubTheme.Spacing.field)

            Text(step?.caption.resolved(for: locale) ?? "")
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .pickyHubSelectableText()
                .padding(.top, PickyHubTheme.Spacing.field)
                .id(index)

            navigation
                .padding(.top, PickyHubTheme.Spacing.group)
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .onKeyPress(.leftArrow) { move(by: -1) ? .handled : .ignored }
        .onKeyPress(.rightArrow) { move(by: 1) ? .handled : .ignored }
    }

    private var progressText: String {
        L10n.t("hub.guides.viewer.progress", index + 1, entry.steps.count)
    }

    @ViewBuilder
    private var media: some View {
        let image = step.flatMap { PickyHubGuideMediaStore.image(named: $0.media.resolved(for: locale)) }
        ZStack(alignment: .bottomTrailing) {
            if let image {
                PickyHubGuideAnimatedImage(image: image, isPlaying: isPlaying)
                if Self.isAnimated(image) {
                    PickyHubIconCircleButton(
                        systemImage: isPlaying ? "pause.fill" : "play.fill",
                        accessibilityLabel: isPlaying ? "hub.guides.viewer.pause" : "hub.guides.viewer.play",
                        fill: PickyHubTheme.Colors.canvas,
                        foreground: PickyHubTheme.Colors.textPrimary,
                        size: 32
                    ) {
                        playbackChoice = !isPlaying
                    }
                    .padding(PickyHubTheme.Spacing.related)
                }
            } else {
                PickyHubPlaceholderVisual(systemImage: "photo")
            }
        }
        .frame(maxWidth: .infinity)
        .aspectRatio(Self.mediaAspectRatio, contentMode: .fit)
        .background(PickyHubTheme.Colors.canvas)
        .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.cardCompact, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.cardCompact, style: .continuous)
                .stroke(PickyHubTheme.Colors.border, lineWidth: 1)
        )
        .accessibilityElement(children: .contain)
    }

    private var navigation: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            Spacer(minLength: 0)
            if entry.steps.count > 1 {
                PickyHubButton(title: "hub.guides.viewer.previous", role: .secondary, systemImage: "chevron.left", isEnabled: index > 0) {
                    _ = move(by: -1)
                }
            }
            if isLastStep {
                PickyHubButton(title: "common.close", role: .primary) {
                    modalHost.dismiss()
                }
            } else {
                PickyHubButton(title: "hub.guides.viewer.next", role: .primary, systemImage: "chevron.right") {
                    _ = move(by: 1)
                }
            }
        }
    }

    private func move(by offset: Int) -> Bool {
        let next = min(max(index + offset, 0), entry.steps.count - 1)
        guard next != index else { return false }
        index = next
        return true
    }

    static func isAnimated(_ image: NSImage) -> Bool {
        image.representations.contains { rep in
            guard let bitmap = rep as? NSBitmapImageRep,
                  let frames = bitmap.value(forProperty: .frameCount) as? Int else { return false }
            return frames > 1
        }
    }
}
