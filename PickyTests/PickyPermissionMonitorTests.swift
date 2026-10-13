import Combine
import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyPermissionMonitorTests {
    private final class ProbeState {
        var accessibility = false
        var screenRecording = false
        var microphone = false
        var persistedScreenContent = false
        var persistCalls = 0
        var forgetCalls = 0
    }

    private func makeMonitor(forceMissing: Bool = false) -> (PickyPermissionMonitor, ProbeState) {
        let state = ProbeState()
        var probes = PickyPermissionMonitor.Probes()
        probes.accessibility = { state.accessibility }
        probes.screenRecording = { state.screenRecording }
        probes.microphone = { state.microphone }
        probes.persistedScreenContent = { state.persistedScreenContent }
        probes.persistScreenContent = { state.persistCalls += 1 }
        probes.forgetScreenContent = {
            state.forgetCalls += 1
            state.persistedScreenContent = false
        }
        return (PickyPermissionMonitor(probes: probes, forceMissing: forceMissing), state)
    }

    /// A capture macOS refused must bring the screen-content row back to the
    /// setup surfaces, and granting it again must count as a new grant.
    @Test func invalidatedScreenContentGrantStaysForgottenUntilGrantedAgain() {
        let (monitor, state) = makeMonitor()
        state.accessibility = true
        state.screenRecording = true
        state.microphone = true
        state.persistedScreenContent = true
        monitor.refresh()
        #expect(monitor.allGranted)
        var fired = 0
        let cancellable = monitor.becameAllGranted.sink { fired += 1 }
        defer { cancellable.cancel() }

        monitor.invalidateScreenContentGrant()
        monitor.refresh()

        #expect(!monitor.hasScreenContent)
        #expect(!monitor.allGranted)
        #expect(state.forgetCalls == 1)

        monitor.markScreenContentGranted()
        #expect(monitor.allGranted)
        #expect(fired == 1)
    }

    @Test func refreshPublishesAccessibilityOnEveryProbe() {
        let (monitor, state) = makeMonitor()
        var probed: [Bool] = []
        let cancellable = monitor.accessibilityProbed.sink { probed.append($0) }
        defer { cancellable.cancel() }

        monitor.refresh()
        state.accessibility = true
        monitor.refresh()
        monitor.refresh()

        #expect(probed == [false, true, true])
        #expect(monitor.hasAccessibility)
    }

    @Test func becameAllGrantedFiresOnceAcrossRefreshAndScreenContentGrant() {
        let (monitor, state) = makeMonitor()
        var fired = 0
        let cancellable = monitor.becameAllGranted.sink { fired += 1 }
        defer { cancellable.cancel() }

        state.accessibility = true
        state.screenRecording = true
        state.microphone = true
        monitor.refresh()
        #expect(fired == 0)
        #expect(!monitor.allGranted)

        monitor.markScreenContentGranted()
        #expect(fired == 1)
        #expect(monitor.allGranted)
        #expect(state.persistCalls == 1)

        monitor.refresh()
        #expect(fired == 1)
    }

    @Test func persistedScreenContentGrantIsReadOnceAndSticks() {
        let (monitor, state) = makeMonitor()
        state.persistedScreenContent = true
        monitor.refresh()
        #expect(monitor.hasScreenContent)

        state.persistedScreenContent = false
        monitor.refresh()
        #expect(monitor.hasScreenContent)
    }

    @Test func unchangedRefreshDoesNotInvalidateObserversButStillEmitsAccessibilityProbe() {
        let (monitor, state) = makeMonitor()
        state.accessibility = true
        state.screenRecording = true
        state.microphone = true
        state.persistedScreenContent = true
        monitor.refresh()

        var invalidations = 0
        var probed: [Bool] = []
        var fired = 0
        let willChange = monitor.objectWillChange.sink { invalidations += 1 }
        let probe = monitor.accessibilityProbed.sink { probed.append($0) }
        let allGranted = monitor.becameAllGranted.sink { fired += 1 }
        defer {
            willChange.cancel()
            probe.cancel()
            allGranted.cancel()
        }

        monitor.refresh()
        monitor.refresh()

        #expect(invalidations == 0)
        #expect(probed == [true, true])
        #expect(fired == 0)
        #expect(monitor.allGranted)
    }

    @Test func realPermissionChangesStillPublishOnlyTheChangedField() {
        let (monitor, state) = makeMonitor()
        monitor.refresh()

        var invalidations = 0
        var microphoneValues: [Bool] = []
        var accessibilityValues: [Bool] = []
        let willChange = monitor.objectWillChange.sink { invalidations += 1 }
        let microphone = monitor.$hasMicrophone.dropFirst().sink { microphoneValues.append($0) }
        let accessibility = monitor.$hasAccessibility.dropFirst().sink { accessibilityValues.append($0) }
        defer {
            willChange.cancel()
            microphone.cancel()
            accessibility.cancel()
        }

        state.microphone = true
        monitor.refresh()
        #expect(invalidations == 1)
        #expect(microphoneValues == [true])
        #expect(accessibilityValues.isEmpty)

        state.microphone = false
        monitor.refresh()
        #expect(invalidations == 2)
        #expect(microphoneValues == [true, false])
        #expect(!monitor.hasMicrophone)
    }

    @Test func forceMissingNeverPublishesRealGrantsAndStaysQuiet() {
        let (monitor, state) = makeMonitor(forceMissing: true)
        var invalidations = 0
        var accessibilityValues: [Bool] = []
        var probed: [Bool] = []
        var fired = 0
        let willChange = monitor.objectWillChange.sink { invalidations += 1 }
        let accessibility = monitor.$hasAccessibility.dropFirst().sink { accessibilityValues.append($0) }
        let probe = monitor.accessibilityProbed.sink { probed.append($0) }
        let allGranted = monitor.becameAllGranted.sink { fired += 1 }
        defer {
            willChange.cancel()
            accessibility.cancel()
            probe.cancel()
            allGranted.cancel()
        }

        state.accessibility = true
        state.screenRecording = true
        state.microphone = true
        state.persistedScreenContent = true
        monitor.refresh()
        monitor.refresh()

        #expect(invalidations == 0)
        #expect(accessibilityValues.isEmpty)
        #expect(probed == [true, true])
        #expect(fired == 0)
        #expect(!monitor.hasScreenContent)
    }

    @Test func forceMissingReportsFalseButStillProbesRealState() {
        let (monitor, state) = makeMonitor(forceMissing: true)
        var probed: [Bool] = []
        let cancellable = monitor.accessibilityProbed.sink { probed.append($0) }
        defer { cancellable.cancel() }

        state.accessibility = true
        state.screenRecording = true
        state.microphone = true
        state.persistedScreenContent = true
        monitor.refresh()

        #expect(probed == [true])
        #expect(!monitor.hasAccessibility)
        #expect(!monitor.allGranted)
    }
}
