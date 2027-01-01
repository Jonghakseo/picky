//
//  PickyPermissionGuidePanel.swift
//  Picky
//
//  The panel that sits on System Settings: what to do, and Picky itself to drag to the list.
//

import AppKit
import Combine
import SwiftUI

@MainActor
final class PickyPermissionGuideModel: ObservableObject {
    enum Phase { case ready, dragging, dropped }

    @Published var phase = Phase.ready
    /// False when no System Settings window was found, so "the list above" would point nowhere.
    @Published var isAttached = true
    var onBack: () -> Void = {}
    var onOpenSettings: () -> Void = {}
    var onDragBegan: () -> Void = {}
    var onDragEnded: (_ accepted: Bool) -> Void = { _ in }

    var message: String {
        switch phase {
        case .ready, .dragging: L10n.t(isAttached ? "permissionGuide.drag" : "permissionGuide.drag.detached")
        case .dropped: L10n.t("permissionGuide.dropped")
        }
    }
}

/// Never key and never activating, so System Settings keeps the keyboard.
final class PickyPermissionGuidePanel: NSPanel {
    init(rootView: some View, appearance: NSAppearance?) {
        super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        animationBehavior = .none
        collectionBehavior = [.fullScreenAuxiliary, .ignoresCycle]
        self.appearance = appearance
        let host = NSHostingView(rootView: LocalizedHostingRoot { rootView })
        contentView = host
        setContentSize(host.fittingSize)
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

struct PickyPermissionGuideView: View {
    /// Fits the content column of System Settings, which is about 500pt wide.
    static let width: CGFloat = 440

    @ObservedObject var model: PickyPermissionGuideModel

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space3) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Button(action: model.onBack) {
                    PickyOnboardingGlyph(name: "chevron.left")
                        .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .hoverAffordance()
                .help(L10n.t("permissionGuide.back"))
                .accessibilityLabel(L10n.t("permissionGuide.back"))
                if model.phase != .dropped {
                    PickyOnboardingGlyph(name: "arrow.up", color: PickyHubTheme.Colors.action, size: 16, weight: .bold)
                }
                Text(verbatim: model.message)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if !model.isAttached {
                    PickyHubButton(title: "onboarding.permission.openSettings", role: .secondary, action: model.onOpenSettings)
                }
            }
            PickyPermissionGuideAppTile()
                .opacity(model.phase == .dragging ? PickyHubTheme.Control.disabledOpacity : 1)
                .overlay(PickyPermissionDragSource(model: model))
        }
        .padding(PickyHubTheme.Panel.inset)
        .frame(width: Self.width)
        .pickyHubCard(fill: PickyHubTheme.Colors.modal)
    }
}

/// Looks like a row of the list it is dropped on.
struct PickyPermissionGuideAppTile: View {
    var body: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            Image(nsImage: NSApp.applicationIconImage)
                .resizable()
                .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
                .accessibilityHidden(true)
            Text(verbatim: PickyPermissionGuideBundle.name)
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
        .padding(.vertical, PickyHubTheme.Panel.rowVertical)
        .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.surface)
    }
}

enum PickyPermissionGuideBundle {
    static var name: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String ?? "Picky" }
}

/// AppKit owns the drag because SwiftUI's `onDrag` does not report how the drop ended.
private struct PickyPermissionDragSource: NSViewRepresentable {
    let model: PickyPermissionGuideModel

    func makeNSView(context: Context) -> PickyPermissionDragView { PickyPermissionDragView(model: model) }
    func updateNSView(_ view: PickyPermissionDragView, context: Context) {
        view.fontScale = context.environment.pickyAppFontScale
    }
}

final class PickyPermissionDragView: PickyCursorOwningView, NSDraggingSource {
    override static var defaultCursor: NSCursor? { .openHand }

    private let model: PickyPermissionGuideModel
    private var pressed: NSEvent?
    var fontScale: CGFloat = 1

    init(model: PickyPermissionGuideModel) {
        self.model = model
        super.init(frame: .zero)
        setAccessibilityElement(true)
        setAccessibilityRole(.image)
        setAccessibilityLabel(L10n.t("permissionGuide.app.accessibility", PickyPermissionGuideBundle.name))
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { pressed = event }
    override func mouseUp(with event: NSEvent) { pressed = nil }

    override func mouseDragged(with event: NSEvent) {
        guard let start = pressed, hypot(
            event.locationInWindow.x - start.locationInWindow.x, event.locationInWindow.y - start.locationInWindow.y
        ) > 3 else { return }
        pressed = nil
        // Only the bundle's file URL, the same thing Finder hands over.
        let item = NSDraggingItem(pasteboardWriter: Bundle.main.bundleURL as NSURL)
        let tile = NSHostingView(rootView: PickyPermissionGuideAppTile()
            .environment(\.pickyAppFontScale, fontScale).frame(width: bounds.width))
        tile.appearance = effectiveAppearance
        tile.frame = bounds
        tile.layoutSubtreeIfNeeded()
        item.setDraggingFrame(bounds, contents: tile.pickySnapshot(of: tile.bounds))
        beginDraggingSession(with: [item], event: start, source: self)
    }

    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        context == .outsideApplication ? [.copy, .link, .generic] : []
    }

    func draggingSession(_ session: NSDraggingSession, willBeginAt screenPoint: NSPoint) { model.onDragBegan() }

    func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) {
        model.onDragEnded(!operation.isEmpty)
    }
}

extension NSView {
    func pickySnapshot(of rect: CGRect) -> NSImage? {
        guard let bitmap = bitmapImageRepForCachingDisplay(in: rect) else { return nil }
        cacheDisplay(in: rect, to: bitmap)
        let image = NSImage(size: rect.size)
        image.addRepresentation(bitmap)
        return image
    }
}
