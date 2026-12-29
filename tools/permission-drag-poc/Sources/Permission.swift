import AppKit
import ApplicationServices
import AVFoundation
import CoreGraphics
import ScreenCaptureKit
import Speech

let isKorean = Locale.preferredLanguages.first?.hasPrefix("ko") ?? false
func tr(_ korean: String, _ english: String) -> String { isKorean ? korean : english }

/// `accessibility` and `screenRecording` are the two grants Picky can receive by drag.
/// The others exist to prove what System Settings does with a drop (`--probe-all`).
enum Permission: String, CaseIterable {
    case accessibility, screenRecording, microphone, speechRecognition

    /// Screen Recording comes last: its grant leaves a sheet on System Settings that blocks the link
    /// to another page, and macOS 14 also refuses to quit System Settings while the sheet is up.
    static let supported: [Permission] = [.accessibility, .screenRecording]

    private var pane: String {
        switch self {
        case .screenRecording: "ScreenCapture"
        case .accessibility: "Accessibility"
        case .microphone: "Microphone"
        case .speechRecognition: "SpeechRecognition"
        }
    }

    var settingsURL: URL { URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_\(pane)")! }

    var symbol: String {
        switch self {
        case .screenRecording: "record.circle"
        case .accessibility: "keyboard"
        case .microphone: "mic"
        case .speechRecognition: "waveform"
        }
    }

    var title: String {
        let major = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
        switch self {
        case .screenRecording:
            return major >= 15 ? tr("화면 및 시스템 오디오 녹음", "Screen & System Audio Recording") : tr("화면 기록", "Screen Recording")
        case .accessibility:
            return major >= 27 ? tr("기기 제어 및 데이터 접근", "Device Control and Data Access") : tr("손쉬운 사용", "Accessibility")
        case .microphone: return tr("마이크", "Microphone")
        case .speechRecognition: return tr("음성 인식", "Speech Recognition")
        }
    }

    /// Reads the grant without ever showing a macOS prompt.
    @MainActor var isGranted: Bool {
        switch self {
        case .screenRecording: CGPreflightScreenCaptureAccess() || Self.canReadForeignWindowTitles
        case .accessibility: AXIsProcessTrusted()
        case .microphone: AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
        case .speechRecognition: SFSpeechRecognizer.authorizationStatus() == .authorized
        }
    }
}

extension Permission {
    /// `CGPreflightScreenCaptureAccess` keeps answering false in the process that was running when
    /// the switch was turned on. The window list does not: macOS fills in other apps' window titles
    /// as soon as the grant exists. Only Dock and System Settings count, because the menu bar and
    /// wallpaper windows carry a title without the grant.
    @MainActor static var canReadForeignWindowTitles: Bool {
        let owners = Set(["com.apple.dock", SettingsWindowLocator.bundleIdentifier]
            .flatMap(NSRunningApplication.runningApplications(withBundleIdentifier:)).map(\.processIdentifier))
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
        return windows.contains {
            guard let owner = $0[kCGWindowOwnerPID as String] as? pid_t, owners.contains(owner),
                  let layer = $0[kCGWindowLayer as String] as? Int, layer >= 0,
                  let title = $0[kCGWindowName as String] as? String else { return false }
            return !title.isEmpty
        }
    }

    /// Proves the grant is usable in this process, not only visible.
    static func logCapture() {
        Task {
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                guard let display = content.displays.first else { return Log.write("capture: no display") }
                let configuration = SCStreamConfiguration()
                configuration.width = 320
                configuration.height = 240
                let image = try await SCScreenshotManager.captureImage(
                    contentFilter: SCContentFilter(display: display, excludingWindows: []), configuration: configuration
                )
                Log.write("capture ok \(image.width)x\(image.height) preflight=\(CGPreflightScreenCaptureAccess())")
            } catch {
                Log.write("capture failed: \(error.localizedDescription)")
            }
        }
    }
}

/// One line per event, so a run can be judged from the log as well as from the screen.
enum Log {
    static let url = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/PickyDragPOC.log")
    private static let formatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm:ss.SSS"
        return formatter
    }()

    static func write(_ message: String) {
        let line = Data("\(formatter.string(from: Date())) \(message)\n".utf8)
        guard let handle = try? FileHandle(forWritingTo: url) else {
            try? line.write(to: url)
            return
        }
        handle.seekToEndOfFile()
        handle.write(line)
        try? handle.close()
    }
}
