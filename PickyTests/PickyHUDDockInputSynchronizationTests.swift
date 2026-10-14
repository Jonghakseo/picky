import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyHUDDockInputSynchronizationTests {
    @Test(arguments: PickyHUDDockSide.allCases, PickyHUDDockSizePreset.allCases)
    func coalescedRestoreAndMinimizeReclaimsUnchangedButtonBounds(
        side: PickyHUDDockSide,
        preset: PickyHUDDockSizePreset
    ) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("dock-input-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = PickySettingsStore(appSupportRoot: root)
        var settings = PickySettings.defaults(appSupportRoot: root, seedDefaultWorkspace: false)
        settings.defaultCwd = root.path
        settings.mainAgentCwd = root.path
        settings.worktreeParent = root.path
        settings.hudDockSizePreset = preset
        settings.hudDockPositions = ["777": .init(side: side, anchorPercent: 30, xOffset: 0)]
        try store.save(settings)
        let model = PickySessionListViewModel(
            client: FakePickyAgentClient(), notificationCenter: PickyNoopNotificationCenter(),
            pickleRuntimeDefaultsStore: store
        )
        let events = PickyProjectionEventFixtures()
        for id in ["first", "second", "third"] {
            model.apply(.protocolEvent(events.snapshotEnvelope(session: PickyAgentSession(
                id: id, title: id, status: .completed,
                createdAt: Date(timeIntervalSince1970: 1), updatedAt: Date(timeIntervalSince1970: 1),
                logs: [], tools: [], artifacts: [], changedFiles: []
            ))))
        }
        model.isLoadingInitialSessionSnapshot = false
        model.flushDockStateForTesting()
        let manager = PickyHUDOverlayManager(
            viewModel: model, appearanceStore: PickyAppearanceStore(settingsStore: store),
            fontScaleStore: PickyAppFontScaleStore(settingsStore: store),
            visibilityStore: PickyHUDVisibilityStore(settingsStore: store), settingsStore: store
        )
        let entry = manager.makePanelEntry(displayID: 777)
        manager.panelsByDisplayID[777] = entry
        let panel = entry.panel
        defer { panel.contentView = nil }
        panel.setFrame(CGRect(x: -10_000, y: -10_000, width: entry.placement.panelWidth, height: 700), display: false)
        let hosting = try #require(panel.contentView)
        try await layoutUntil(hosting) {
            guard let row = firstView(PickyHUDDockIconClickNSView.self, in: hosting) else { return false }
            return row.bounds.width > 0 && row.bounds.height > 0
        }
        let row = try #require(firstView(PickyHUDDockIconClickNSView.self, in: hosting))
        let rowFrame = panel.convertToScreen(row.convert(row.bounds, to: nil))

        func restoreButtonFrame() -> CGRect? {
            guard let handle = firstView(PickyHUDDockAnchorHandleNSView.self, in: hosting),
                  handle.bounds.size == CGSize(width: 32, height: 32) else { return nil }
            return panel.convertToScreen(handle.convert(handle.bounds, to: nil))
        }
        func restoreButtonAcceptsInput() -> Bool {
            guard let frame = restoreButtonFrame() else { return false }
            panel.updateDockPointer(CGPoint(x: frame.midX, y: frame.midY))
            return !panel.ignoresMouseEvents
        }

        manager.minimizeDock(displayID: 777)
        try await layoutUntil(hosting, until: restoreButtonAcceptsInput)
        let originalButtonFrame = try #require(restoreButtonFrame())
        // Do not commit a layout between these real presentation operations.
        // The final button geometry is unchanged, but minimization cleared input.
        _ = PickyHUDDockOpenRequestPolicy.apply(
            .init(sessionID: "first", targetDisplayID: 777), displayID: 777,
            openedSessionID: nil, placement: entry.placement
        )
        manager.minimizeDock(displayID: 777)
        try await layoutUntil(hosting, until: restoreButtonAcceptsInput)
        #expect(restoreButtonFrame() == originalButtonFrame)
        #expect(restoreButtonAcceptsInput())
        #expect(!panel.canBecomeKey)

        // Restoring the button must not retain the expanded rail's input region.
        panel.updateDockPointer(CGPoint(x: rowFrame.midX, y: rowFrame.midY))
        #expect(panel.ignoresMouseEvents)
        panel.updateDockPointer(CGPoint(x: panel.frame.midX, y: panel.frame.midY))
        #expect(panel.ignoresMouseEvents)
        #expect(!panel.isVisible)
    }

    private func layoutUntil(_ hosting: NSView, until condition: @escaping @MainActor () -> Bool) async throws {
        try await withPickyTestTimeout("HUD input matches the rendered restore button") {
            while true {
                hosting.needsLayout = true
                hosting.layoutSubtreeIfNeeded()
                if condition() { return }
                try await Task.sleep(for: .milliseconds(10))
            }
        }
    }

    private func firstView<View: NSView>(_ type: View.Type, in view: NSView) -> View? {
        if let match = view as? View { return match }
        return view.subviews.lazy.compactMap { firstView(type, in: $0) }.first
    }
}
