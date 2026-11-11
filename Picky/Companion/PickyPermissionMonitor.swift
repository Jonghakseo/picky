//
//  PickyPermissionMonitor.swift
//  Picky
//
//  Single owner of the macOS permission flags the setup surface renders.
//  Probes system state, polls for live updates, persists the one-time screen
//  content grant, and publishes transitions so effect owners (PTT monitor,
//  cursor overlay) can react without owning the flags themselves.
//

import AVFoundation
import Combine
import Foundation
import ScreenCaptureKit
import Speech

@MainActor
final class PickyPermissionMonitor: ObservableObject {
    struct Probes {
        var accessibility: @MainActor () -> Bool = { WindowPositionManager.hasAccessibilityPermission() }
        var screenRecording: @MainActor () -> Bool = { WindowPositionManager.hasScreenRecordingPermission() }
        var microphone: @MainActor () -> Bool = { AVCaptureDevice.authorizationStatus(for: .audio) == .authorized }
        var speechRecognition: @MainActor () -> SFSpeechRecognizerAuthorizationStatus = {
            PickyRuntimeEnvironment.isRunningUnitTests ? .authorized : SFSpeechRecognizer.authorizationStatus()
        }
        var persistedScreenContent: @MainActor () -> Bool = { PickyRuntimeEnvironment.userDefaults.bool(forKey: screenContentDefaultsKey) }
        var persistScreenContent: @MainActor () -> Void = { PickyRuntimeEnvironment.userDefaults.set(true, forKey: screenContentDefaultsKey) }
        var forgetScreenContent: @MainActor () -> Void = { PickyRuntimeEnvironment.userDefaults.removeObject(forKey: screenContentDefaultsKey) }
    }

    static let screenContentDefaultsKey = "hasScreenContentPermission"
    static let pollingInterval: TimeInterval = 1.5

    @Published private(set) var hasAccessibility = false
    @Published private(set) var hasScreenRecording = false
    @Published private(set) var hasMicrophone = false
    @Published private(set) var hasScreenContent = false
    @Published private(set) var isRequestingScreenContent = false
    @Published private(set) var speechRecognitionStatus: SFSpeechRecognizerAuthorizationStatus = .notDetermined
    @Published private(set) var screenContentError: String?

    /// Emitted after all flags have been assigned, never from @Published's willSet.
    let readinessChanged = PassthroughSubject<Void, Never>()

    /// Emits after every refresh with the current accessibility state, so the
    /// global event-tap owners can start or stop on each probe.
    let accessibilityProbed = PassthroughSubject<Bool, Never>()
    /// Posted when the Accessibility grant flips, for owners that hold no reference to this
    /// monitor (each HUD panel starts its pointer tap once the grant arrives).
    static let accessibilityGrantChanged = Notification.Name("PickyPermissionMonitor.accessibilityGrantChanged")
    /// Emits once per false → true transition of `allGranted`.
    let becameAllGranted = PassthroughSubject<Void, Never>()

    var allGranted: Bool {
        hasAccessibility && hasScreenRecording && hasMicrophone && hasScreenContent
    }

    private let probes: Probes
    /// `PICKY_FORCE_PERMISSIONS_MISSING=1` reports every flag as false after the
    /// real probe so the panel renders the full setup surface without revoking
    /// real grants. Side effects still follow real macOS state.
    private let forceMissing: Bool
    private var pollingTimer: Timer?

    init(
        probes: Probes = Probes(),
        forceMissing: Bool = ProcessInfo.processInfo.environment["PICKY_FORCE_PERMISSIONS_MISSING"] == "1"
    ) {
        self.probes = probes
        self.forceMissing = forceMissing
    }

    func refresh() {
        let previouslyHadAccessibility = hasAccessibility
        let previouslyHadScreenRecording = hasScreenRecording
        let previouslyHadMicrophone = hasMicrophone
        let previouslyHadAll = allGranted
        let previousFlags = [hasAccessibility, hasScreenRecording, hasMicrophone, hasScreenContent]
        let previousSpeechStatus = speechRecognitionStatus

        // Probe into locals and assign once at the end. Polling runs every
        // 1.5s, and a `@Published` assignment invalidates every observer
        // (including hidden Hub pages) even when the value is unchanged.
        let probedAccessibility = probes.accessibility()
        accessibilityProbed.send(probedAccessibility)
        if previouslyHadAccessibility != probedAccessibility {
            NotificationCenter.default.post(name: Self.accessibilityGrantChanged, object: self)
        }
        let probedScreenRecording = probes.screenRecording()
        let probedMicrophone = probes.microphone()
        let probedSpeech = forceMissing ? .notDetermined : probes.speechRecognition()

        if previouslyHadAccessibility != probedAccessibility
            || previouslyHadScreenRecording != probedScreenRecording
            || previouslyHadMicrophone != probedMicrophone {
            print("🔑 Permissions — accessibility: \(probedAccessibility), screen: \(probedScreenRecording), mic: \(probedMicrophone), screenContent: \(hasScreenContent)")
        }

        if !previouslyHadAccessibility && probedAccessibility {
            PickyAnalytics.trackPermissionGranted(permission: "accessibility")
        }
        if !previouslyHadScreenRecording && probedScreenRecording {
            PickyAnalytics.trackPermissionGranted(permission: "screen_recording")
        }
        if !previouslyHadMicrophone && probedMicrophone {
            PickyAnalytics.trackPermissionGranted(permission: "microphone")
        }
        // The SCShareableContent picker grant is persisted; never re-probe it.
        var probedScreenContent = hasScreenContent
        if !probedScreenContent {
            probedScreenContent = probes.persistedScreenContent()
        }

        // Publish the final public values only, so forceMissing never flashes
        // the real value (true) before the forced one (false).
        let published = forceMissing
            ? (accessibility: false, screenRecording: false, microphone: false, screenContent: false)
            : (accessibility: probedAccessibility, screenRecording: probedScreenRecording, microphone: probedMicrophone, screenContent: probedScreenContent)
        if hasAccessibility != published.accessibility { hasAccessibility = published.accessibility }
        if hasScreenRecording != published.screenRecording { hasScreenRecording = published.screenRecording }
        if hasMicrophone != published.microphone { hasMicrophone = published.microphone }
        if hasScreenContent != published.screenContent { hasScreenContent = published.screenContent }
        if speechRecognitionStatus != probedSpeech { speechRecognitionStatus = probedSpeech }
        if previousFlags != [hasAccessibility, hasScreenRecording, hasMicrophone, hasScreenContent]
            || previousSpeechStatus != speechRecognitionStatus {
            readinessChanged.send()
        }

        if !previouslyHadAll && allGranted {
            PickyAnalytics.trackAllPermissionsGranted()
            becameAllGranted.send()
        }
    }

    /// Screen Recording is the exception to live polling: macOS requires an app
    /// restart for that grant to take effect.
    func startPolling() {
        guard pollingTimer == nil else { return }
        pollingTimer = Timer.scheduledTimer(withTimeInterval: Self.pollingInterval, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.refresh()
            }
        }
    }

    func stopPolling() {
        pollingTimer?.invalidate()
        pollingTimer = nil
    }

    /// Triggers the macOS screen content picker by performing a dummy capture.
    /// A non-empty image means the user approved; the grant is then persisted.
    func requestScreenContent() {
        guard !isRequestingScreenContent else { return }
        isRequestingScreenContent = true
        screenContentError = nil
        Task {
            do {
                let content = try await PickySystemPermissionGateway.shared.screenShareableContent()
                guard let display = content.displays.first else {
                    screenContentError = L10n.t("onboarding.permission.captureFailed")
                    isRequestingScreenContent = false
                    return
                }
                let filter = SCContentFilter(display: display, excludingWindows: [])
                let config = SCStreamConfiguration()
                config.width = 320
                config.height = 240
                let image = try await PickySystemPermissionGateway.shared.captureScreenshot(contentFilter: filter, configuration: config)
                let didCapture = image.width > 0 && image.height > 0
                print("🔑 Screen content capture result — width: \(image.width), height: \(image.height), didCapture: \(didCapture)")
                isRequestingScreenContent = false
                guard didCapture else {
                    screenContentError = L10n.t("onboarding.permission.captureFailed")
                    return
                }
                markScreenContentGranted()
            } catch {
                print("⚠️ Screen content permission request failed: \(error)")
                screenContentError = L10n.t("onboarding.permission.captureFailed")
                isRequestingScreenContent = false
            }
        }
    }

    /// A capture macOS refused proves the persisted grant no longer holds (the
    /// grant was revoked, or its periodic re-approval was not given). Forget it
    /// so setup surfaces show the row again; granting it re-runs the same
    /// capture request.
    func invalidateScreenContentGrant() {
        probes.forgetScreenContent()
        if hasScreenContent {
            hasScreenContent = false
            readinessChanged.send()
        }
    }

    /// Names a screen-capture failure the user can fix, and forgets a refused
    /// screen-content grant so Picky Hub asks for it again. Nil for any other
    /// capture or context error, whose callers keep their existing message.
    func screenCaptureFailureMessage(for error: Error) -> String? {
        guard let failure = PickyScreenCaptureFailure(error: error, hasScreenRecordingPermission: hasScreenRecording) else { return nil }
        if failure == .permissionDenied { invalidateScreenContentGrant() }
        return failure.userMessage
    }

    func markScreenContentGranted() {
        let previouslyHadAll = allGranted
        hasScreenContent = true
        probes.persistScreenContent()
        screenContentError = nil
        readinessChanged.send()
        PickyAnalytics.trackPermissionGranted(permission: "screen_content")
        if !previouslyHadAll && allGranted {
            becameAllGranted.send()
        }
    }
}
