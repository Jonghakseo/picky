import AppKit
import Testing
@testable import Picky

// These tests change the test host's Dock presence and key window. Only the
// pre-push WindowServer gate may run them, never an ordinary unit-test command.
@Suite(.serialized)
@MainActor
struct PickyHubWindowLifecycleTests {
    @Test(.enabled(if: PickyRuntimeEnvironment.runsPrePushUIEffectTests))
    func openMinimizeReopenAndClosePreserveTheHubApplicationLifecycle() async throws {
        let fixture = try PickyHubRenderGalleryFixture()
        let originalPolicy = NSApp.activationPolicy()
        let originalForeground = NSWorkspace.shared.frontmostApplication
        let controller = PickyHubWindowController(dependencies: fixture.dependencies)
        defer {
            controller.close()
            NSApp.setActivationPolicy(originalPolicy)
            originalForeground?.activate(options: [])
            fixture.removeTemporaryState()
        }

        controller.show()
        let window = try #require(fixture.dependencies.modalHost.window)
        try await waitUntil {
            window.isKeyWindow && window.isMainWindow && NSApp.isActive
                && !window.collectionBehavior.contains(.moveToActiveSpace)
        }
        #expect(NSApp.activationPolicy() == .regular)
        #expect(controller.isVisible)
        #expect(fixture.navigator.isWindowVisible)

        window.miniaturize(nil)
        try await waitUntil { window.isMiniaturized && !fixture.navigator.isWindowVisible }
        #expect(NSApp.activationPolicy() == .regular)

        controller.show()
        controller.show() // Repeated explicit opens must not leave a sticky Space policy.
        try await waitUntil {
            !window.isMiniaturized && window.isKeyWindow && window.isMainWindow
                && !window.collectionBehavior.contains(.moveToActiveSpace)
        }
        #expect(NSApp.activationPolicy() == .regular)
        #expect(fixture.navigator.isWindowVisible)

        controller.close()
        #expect(!controller.isVisible)
        #expect(!fixture.navigator.isWindowVisible)
        #expect(NSApp.activationPolicy() == .accessory)

        controller.show()
        try await waitUntil {
            window.isKeyWindow && window.isMainWindow && NSApp.isActive
                && !window.collectionBehavior.contains(.moveToActiveSpace)
        }
        #expect(NSApp.activationPolicy() == .regular)
        #expect(fixture.navigator.isWindowVisible)
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(3))
        while !condition(), ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        try #require(condition(), "The isolated Hub window did not reach the expected AppKit state")
    }
}
