//
//  PickyScreenContextThumbnailsView.swift
//  Picky
//
//  Thumbnails of the screenshots that went with a user message, drawn under
//  the user bubble in the Pickle HUD and in Hub → Conversation. Clicking one
//  opens the file. The other details (app, window, URL, selection) stay out of
//  sight: an info button appears only while the pointer is over a thumbnail,
//  and the context menu offers the same popover. Screenshots live in a
//  temporary folder, so a file that is gone is simply not drawn.
//

import AppKit
import SwiftUI

struct PickyScreenContextThumbnailsView: View {
    enum Style {
        case hud
        case hub

        var singleWidth: CGFloat { self == .hud ? 132 : 176 }
        var maxHeight: CGFloat { self == .hud ? 120 : 160 }
        var cornerRadius: CGFloat { DS.CornerRadius.control }
    }

    let attachment: PickyScreenContextAttachment
    var style: Style = .hud
    /// Space above the row, applied only when something is drawn so a gone
    /// file leaves no gap under the bubble.
    var topSpacing: CGFloat = 0

    @State private var shots: [Shot]
    @State private var hoveredPath: String?
    @State private var isShowingDetails = false

    init(attachment: PickyScreenContextAttachment, style: Style = .hud, topSpacing: CGFloat = 0) {
        self.attachment = attachment
        self.style = style
        self.topSpacing = topSpacing
        _shots = State(initialValue: Self.knownShots(for: attachment))
    }

    var body: some View {
        let visible = shots.filter { $0.pixelSize != nil }
        if !visible.isEmpty {
            HStack(spacing: DS.Spacing.space1) {
                ForEach(visible) { shot in
                    thumbnail(shot, width: visible.count > 1 ? (style.singleWidth * 0.78).rounded() : style.singleWidth)
                }
            }
            .pickyInstantPopover(isPresented: $isShowingDetails, arrowEdge: .bottom) {
                PickyScreenContextDetailsView(attachment: attachment, isPresented: $isShowingDetails)
            }
            .padding(.top, topSpacing)
            .task(id: attachment.screenshots.map(\.path)) { await revalidate() }
        }
    }

    private func thumbnail(_ shot: Shot, width: CGFloat) -> some View {
        let size = Self.displaySize(pixelSize: shot.pixelSize ?? .zero, width: width, maxHeight: style.maxHeight)
        let shape = RoundedRectangle(cornerRadius: style.cornerRadius, style: .continuous)
        let isHovered = hoveredPath == shot.path
        return ZStack(alignment: .bottomTrailing) {
            Button {
                NSWorkspace.shared.open(URL(fileURLWithPath: shot.path))
            } label: {
                ZStack {
                    shape.fill(DS.Colors.surface2)
                    if let image = shot.thumbnail {
                        Image(nsImage: image)
                            .resizable()
                            .interpolation(.high)
                            .aspectRatio(contentMode: .fill)
                    }
                    shape.fill(Color.black.opacity(isHovered ? 0.16 : 0))
                }
                .frame(width: size.width, height: size.height)
                .clipShape(shape)
                .overlay(shape.stroke(DS.Colors.borderSubtle, lineWidth: 0.5))
                .contentShape(shape)
            }
            .buttonStyle(.plain)
            .help(L10n.t("hud.toolImage.open.help"))
            .accessibilityLabel(L10n.t("hud.screenContext.thumbnail.accessibilityLabel", Self.screenName(shot.screenshot)))
            .accessibilityHint(L10n.t("hud.toolImage.open.help"))

            if isHovered || isShowingDetails {
                Button {
                    isShowingDetails = true
                } label: {
                    Image(systemName: "info.circle.fill")
                        .font(PickyHUDTypography.bodySemibold)
                        .symbolRenderingMode(.palette)
                        .foregroundStyle(Color.white, Color.black.opacity(0.55))
                        .padding(DS.Spacing.space1)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(L10n.t("hud.screenContext.showDetails"))
                .accessibilityLabel(L10n.t("hud.screenContext.showDetails"))
            }
        }
        .frame(width: size.width, height: size.height)
        .onHover { hovering in
            if hovering { hoveredPath = shot.path } else if hoveredPath == shot.path { hoveredPath = nil }
        }
        .contextMenu {
            Button(L10n.t("hud.toolImage.open.help")) {
                NSWorkspace.shared.open(URL(fileURLWithPath: shot.path))
            }
            Button(L10n.t("hud.screenContext.showDetails")) { isShowingDetails = true }
            Divider()
            Button(L10n.t("hud.artifacts.action.reveal")) {
                NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: shot.path)])
            }
            Button(L10n.t("hud.artifacts.action.copyPath")) {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(shot.path, forType: .string)
            }
        }
        // VoiceOver reaches the details through an action instead of hover.
        .accessibilityAction(named: L10n.t("hud.screenContext.showDetails")) { isShowingDetails = true }
    }

    private func revalidate() async {
        var next: [Shot] = []
        for screenshot in attachment.screenshots {
            let state = PickyToolImageLoader.revalidatedState(path: screenshot.path, maxPixel: Self.maxThumbnailPixel)
            next.append(Shot(screenshot: screenshot, pixelSize: state.pixelSize, thumbnail: state.thumbnail))
        }
        shots = next
        for (index, shot) in next.enumerated() where shot.pixelSize != nil && shot.thumbnail == nil {
            let image = await PickyToolImageLoader.thumbnail(path: shot.screenshot.path, maxPixel: Self.maxThumbnailPixel)
            guard !Task.isCancelled else { return }
            guard index < shots.count, shots[index].screenshot.path == shot.screenshot.path else { continue }
            shots[index].thumbnail = image
        }
    }

    // MARK: - Model

    struct Shot: Identifiable {
        let screenshot: PickyScreenContextAttachment.Screenshot
        var pixelSize: CGSize?
        var thumbnail: NSImage?
        var id: String { screenshot.path }
        var path: String { screenshot.path }
    }

    /// 2x the largest box so Retina screens stay sharp.
    static let maxThumbnailPixel = 400

    /// Header-only lookup so the row has its final size on the first frame.
    static func knownShots(for attachment: PickyScreenContextAttachment) -> [Shot] {
        attachment.screenshots.map { screenshot in
            let state = PickyToolImageLoader.knownState(path: screenshot.path, maxPixel: maxThumbnailPixel)
            return Shot(screenshot: screenshot, pixelSize: state.pixelSize, thumbnail: state.thumbnail)
        }
    }

    static func displaySize(pixelSize: CGSize, width: CGFloat, maxHeight: CGFloat) -> CGSize {
        guard pixelSize.width > 0, pixelSize.height > 0 else { return CGSize(width: width, height: (width * 0.625).rounded()) }
        let height = min(maxHeight, (width * pixelSize.height / pixelSize.width).rounded())
        return CGSize(width: width, height: max(32, height))
    }

    static func screenName(_ screenshot: PickyScreenContextAttachment.Screenshot) -> String {
        let name = screenshot.isCursorScreen == true
            ? L10n.t("hud.screenContext.details.screen.cursor")
            : L10n.t("hud.screenContext.details.screen.other")
        guard let width = screenshot.widthInPixels, let height = screenshot.heightInPixels else { return name }
        return "\(name) \(width)×\(height)"
    }
}

/// The hidden details: everything else that went with the screenshots.
struct PickyScreenContextDetailsView: View {
    let attachment: PickyScreenContextAttachment
    @Binding var isPresented: Bool

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.extraLarge, style: .continuous)
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            Text(L10n.t("hud.screenContext.details.title"))
                .font(PickyHUDTypography.supportingSemibold)
                .foregroundStyle(DS.Colors.textPrimary)
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: DS.Spacing.space3, verticalSpacing: 6) {
                ForEach(PickyScreenContextDetailsPresentation.rows(for: attachment), id: \.label) { row in
                    GridRow {
                        Text(row.label)
                            .font(PickyHUDTypography.labelMedium)
                            .foregroundStyle(DS.Colors.textTertiary)
                            .gridColumnAlignment(.trailing)
                        Text(row.value)
                            .font(PickyHUDTypography.supporting)
                            .foregroundStyle(DS.Colors.textSecondary)
                            .lineLimit(row.lineLimit)
                            .truncationMode(.tail)
                            .fixedSize(horizontal: false, vertical: true)
                            .textSelection(.enabled)
                            .help(row.value)
                    }
                }
            }
            if let path = attachment.screenshots.first?.path {
                Divider()
                HStack(spacing: DS.Spacing.space2) {
                    Text(path)
                        .font(PickyHUDTypography.supportingMonospaced)
                        .foregroundStyle(DS.Colors.textTertiary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .help(path)
                    Spacer(minLength: 0)
                    Button(L10n.t("hud.artifacts.action.reveal")) {
                        NSWorkspace.shared.activateFileViewerSelecting(attachment.screenshots.map { URL(fileURLWithPath: $0.path) })
                    }
                    .buttonStyle(.link)
                    .font(PickyHUDTypography.labelMedium)
                }
            }
        }
        .padding(DS.Spacing.space3)
        .frame(width: 320, alignment: .leading)
        .background(PickyHUDMaterialFill(shape: shape, fallback: DS.Colors.surface1))
        .overlay(shape.stroke(DS.Colors.borderSubtle.opacity(0.7), lineWidth: 0.8))
        .clipShape(shape)
        .onExitCommand { isPresented = false }
    }
}

/// Rows of the details popover, in reading order. Empty fields are left out.
@MainActor
enum PickyScreenContextDetailsPresentation {
    struct Row: Equatable {
        let label: String
        let value: String
        var lineLimit = 3
    }

    /// A long selection shows two lines; the full text is in the row's help.
    static let selectionLineLimit = 2

    static func rows(for attachment: PickyScreenContextAttachment, locale: Locale? = nil) -> [Row] {
        let locale = locale ?? LocaleManager.shared.effectiveLocale
        var rows: [Row] = []
        func add(_ key: String, _ value: String?, lineLimit: Int = 3) {
            guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return }
            rows.append(Row(label: L10n.t(key), value: value, lineLimit: lineLimit))
        }
        add("hud.screenContext.details.app", attachment.appName)
        add("hud.screenContext.details.window", attachment.windowTitle)
        add("hud.screenContext.details.url", attachment.url)
        add("hud.screenContext.details.selection", attachment.selectedText.map { "“\($0)”" }, lineLimit: selectionLineLimit)
        add("hud.screenContext.details.screens",
            attachment.screenshots.map(PickyScreenContextThumbnailsView.screenName).joined(separator: " · "))
        add("hud.screenContext.details.captured", capturedText(attachment.capturedAt, locale: locale))
        return rows
    }

    static func capturedText(_ value: String?, locale: Locale) -> String? {
        guard let value else { return nil }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let date = fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value) else { return nil }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.doesRelativeDateFormatting = true
        formatter.dateStyle = .medium
        formatter.timeStyle = .short
        return formatter.string(from: date)
    }
}
