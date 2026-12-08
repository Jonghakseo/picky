//
//  PickyMeetingCallDetection.swift
//  Picky
//
//  Notices a call that Picky is not recording (docs/meeting-mode-plan.md 4.2, 8.6). A call app (Zoom, Teams, Slack, FaceTime,
//  Webex, Discord, or a browser, which could be on a meeting page) is using the microphone for more than a few seconds while no
//  meeting records: the dock asks "기록할까요?". Nothing is recorded until the user says so.
//
//  Who uses the microphone comes from Core Audio's process objects (`kAudioProcessPropertyIsRunningInput` and the bundle ID),
//  and the monitor listens for changes instead of polling (`PickyCoreAudioInputProcessMonitor`). The rules for which processes
//  count are `PickyCallDetectionPolicy`, pure and checked by bundle ID without any audio.
//

import Combine
import CoreAudio
import Foundation

/// One process that is running audio input right now.
nonisolated struct PickyAudioInputProcess: Equatable, Sendable {
    let pid: Int32
    let bundleID: String?

    init(pid: Int32 = 0, bundleID: String?) {
        self.pid = pid
        self.bundleID = bundleID
    }
}

/// A call the app noticed. `id` names this call, not the app: the same app starting a second call later has another id, so
/// "괜찮아요" closes only the call it was said about.
nonisolated struct PickyDetectedCall: Equatable, Identifiable, Sendable {
    let id: String
    /// "Zoom", "Slack", "Chrome": the app's name as people say it.
    let appName: String
    let bundleID: String
}

nonisolated struct PickyCallApp: Equatable, Sendable {
    let name: String
    /// Bundle IDs, each matching itself and its helpers (`com.google.Chrome` also matches `com.google.Chrome.helper`).
    let bundleIDs: [String]
    /// A browser may be on a meeting page, which Picky cannot know, so its microphone use counts as a call.
    let isBrowser: Bool
}

nonisolated enum PickyCallDetectionPolicy {
    /// How long a call app has to keep the microphone before the dock asks. A moment of microphone use (a test sound, a push-to-talk
    /// tap in a chat app) is not a call.
    static let minimumDuration: TimeInterval = 5

    static let apps: [PickyCallApp] = [
        PickyCallApp(name: "Zoom", bundleIDs: ["us.zoom.xos", "zoom.us"], isBrowser: false),
        PickyCallApp(name: "Teams", bundleIDs: ["com.microsoft.teams2", "com.microsoft.teams"], isBrowser: false),
        PickyCallApp(name: "Slack", bundleIDs: ["com.tinyspeck.slackmacgap"], isBrowser: false),
        PickyCallApp(name: "FaceTime", bundleIDs: ["com.apple.FaceTime", "com.apple.avconferenced"], isBrowser: false),
        PickyCallApp(name: "Webex", bundleIDs: ["com.cisco.webexmeetingsapp", "Cisco-Systems.Spark", "com.webex.meetingmanager"], isBrowser: false),
        PickyCallApp(name: "Discord", bundleIDs: ["com.hnc.Discord"], isBrowser: false),
        PickyCallApp(name: "Chrome", bundleIDs: ["com.google.Chrome"], isBrowser: true),
        PickyCallApp(name: "Safari", bundleIDs: ["com.apple.Safari", "com.apple.WebKit.WebContent"], isBrowser: true),
        PickyCallApp(name: "Arc", bundleIDs: ["company.thebrowser.Browser"], isBrowser: true),
        PickyCallApp(name: "Edge", bundleIDs: ["com.microsoft.edgemac"], isBrowser: true),
        PickyCallApp(name: "Brave", bundleIDs: ["com.brave.Browser"], isBrowser: true),
        PickyCallApp(name: "Firefox", bundleIDs: ["org.mozilla.firefox"], isBrowser: true),
    ]

    /// Never a call: Picky's own screen capture shows up as `replayd` while it records, and Picky's own microphone use is dictation
    /// or the meeting's microphone track.
    static let ignoredBundleIDs = ["com.apple.replayd"]

    /// `bundleID` is `id` or one of its helpers (`id.helper`, `id.helper.renderer`).
    static func matches(_ bundleID: String, _ id: String) -> Bool {
        bundleID == id || bundleID.hasPrefix(id + ".")
    }

    static func isIgnored(_ bundleID: String, ownBundleID: String?) -> Bool {
        if ignoredBundleIDs.contains(where: { matches(bundleID, $0) }) { return true }
        if let ownBundleID, matches(bundleID, ownBundleID) { return true }
        return false
    }

    /// The call app among the processes using the microphone, or nil. An app made for calls wins over a browser, which only might be
    /// on one; among equals the first in the list wins, so the answer does not flicker with the order Core Audio lists processes.
    static func callApp(in processes: [PickyAudioInputProcess], ownBundleID: String?) -> PickyCallApp? {
        let candidates = processes.compactMap { process -> PickyCallApp? in
            guard let bundleID = process.bundleID, !bundleID.isEmpty, !isIgnored(bundleID, ownBundleID: ownBundleID) else { return nil }
            return apps.first { app in app.bundleIDs.contains { matches(bundleID, $0) } }
        }
        return candidates.min { lhs, rhs in
            if lhs.isBrowser != rhs.isBrowser { return !lhs.isBrowser }
            return (apps.firstIndex(of: lhs) ?? 0) < (apps.firstIndex(of: rhs) ?? 0)
        }
    }
}

/// Where the detector learns who uses the microphone. The real one is Core Audio; a test plays the processes itself.
@MainActor
protocol PickyAudioInputProcessSource: AnyObject {
    /// Starts telling `onChange` when the set of processes using audio input may have changed.
    func start(onChange: @escaping @MainActor () -> Void)
    func stop()
    func currentProcesses() -> [PickyAudioInputProcess]
}

/// Watches the microphone users and says which call, if any, Picky should ask about. It only reads the source when the source says
/// something changed (and once more when a call has lasted long enough), so a quiet Mac costs nothing.
@MainActor
final class PickyMeetingCallDetector: ObservableObject {
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    /// The call to ask about, or nil.
    @Published private(set) var call: PickyDetectedCall?

    private let source: any PickyAudioInputProcessSource
    private let ownBundleID: String?
    private let minimumDuration: TimeInterval
    private let now: () -> Date
    private var candidate: (app: PickyCallApp, since: Date)?
    private var sessionCounter = 0
    private var wakeUp: Task<Void, Never>?
    private var isRunning = false

    init(
        source: any PickyAudioInputProcessSource,
        ownBundleID: String? = Bundle.main.bundleIdentifier,
        minimumDuration: TimeInterval = PickyCallDetectionPolicy.minimumDuration,
        now: @escaping () -> Date = { Date() }
    ) {
        self.source = source
        self.ownBundleID = ownBundleID
        self.minimumDuration = minimumDuration
        self.now = now
    }

    /// Starts or stops watching: "통화 감지" is off, or the Host's settings are not known yet, means no listening at all.
    func setEnabled(_ enabled: Bool) {
        guard enabled != isRunning else { return }
        isRunning = enabled
        if enabled {
            source.start { [weak self] in self?.refresh() }
            refresh()
        } else {
            source.stop()
            wakeUp?.cancel()
            wakeUp = nil
            candidate = nil
            call = nil
        }
    }

    /// Reads the microphone users and moves the detected call: a new candidate starts its clock, one that held on long enough becomes
    /// the call, and no candidate clears it.
    func refresh() {
        guard isRunning else { return }
        let current = now()
        guard let app = PickyCallDetectionPolicy.callApp(in: source.currentProcesses(), ownBundleID: ownBundleID) else {
            candidate = nil
            wakeUp?.cancel()
            wakeUp = nil
            if call != nil { call = nil }
            return
        }
        if candidate?.app != app {
            candidate = (app, current)
            sessionCounter += 1
        }
        guard let since = candidate?.since else { return }
        let waited = current.timeIntervalSince(since)
        if waited >= minimumDuration {
            let id = "\(app.bundleIDs[0])#\(sessionCounter)"
            if call?.id != id { call = PickyDetectedCall(id: id, appName: app.name, bundleID: app.bundleIDs[0]) }
        } else {
            scheduleWakeUp(after: minimumDuration - waited)
        }
    }

    /// One look when the candidate will have held on long enough; nothing else runs while a call app has the microphone.
    private func scheduleWakeUp(after delay: TimeInterval) {
        wakeUp?.cancel()
        wakeUp = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(delay + 0.05))
            guard !Task.isCancelled else { return }
            self?.refresh()
        }
    }
}

// MARK: - Core Audio

/// Core Audio process objects, with property listeners instead of polling: the system object's process list tells when a process
/// starts or stops using audio at all, and each process object's `kAudioProcessPropertyIsRunningInput` tells when it opens or
/// closes the microphone. (A 3-second timer is the fallback only if a listener cannot be installed.)
@MainActor
final class PickyCoreAudioInputProcessMonitor: PickyAudioInputProcessSource {
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    private let log: (String) -> Void
    private let queue = DispatchQueue(label: "day.picky.call-detection")
    private var onChange: (@MainActor () -> Void)?
    private var listListener: AudioObjectPropertyListenerBlock?
    private var processListeners: [AudioObjectID: AudioObjectPropertyListenerBlock] = [:]
    private var pendingNotification: Task<Void, Never>?
    private var fallbackTimer: Timer?

    /// A burst of Core Audio notifications (a process appears and starts input within milliseconds) is one change.
    private static let coalescing: Duration = .milliseconds(300)
    private static let fallbackInterval: TimeInterval = 3

    init(log: @escaping (String) -> Void = { _ in }) {
        self.log = log
    }

    func start(onChange: @escaping @MainActor () -> Void) {
        stop()
        self.onChange = onChange
        var address = Self.address(kAudioHardwarePropertyProcessObjectList)
        let block: AudioObjectPropertyListenerBlock = { @Sendable [weak self] _, _ in
            Task { @MainActor [weak self] in
                self?.syncProcessListeners()
                self?.scheduleNotification()
            }
        }
        let status = AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &address, queue, block)
        if status == noErr {
            listListener = block
            syncProcessListeners()
        } else {
            log("call detection: process list listener failed status=\(status); polling every \(Int(Self.fallbackInterval)) s")
            fallbackTimer = Timer.scheduledTimer(withTimeInterval: Self.fallbackInterval, repeats: true) { [weak self] _ in
                Task { @MainActor [weak self] in self?.onChange?() }
            }
        }
    }

    func stop() {
        pendingNotification?.cancel()
        pendingNotification = nil
        fallbackTimer?.invalidate()
        fallbackTimer = nil
        if let listListener {
            var address = Self.address(kAudioHardwarePropertyProcessObjectList)
            AudioObjectRemovePropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &address, queue, listListener)
        }
        listListener = nil
        for (object, block) in processListeners {
            var address = Self.address(kAudioProcessPropertyIsRunningInput)
            AudioObjectRemovePropertyListenerBlock(object, &address, queue, block)
        }
        processListeners = [:]
        onChange = nil
    }

    func currentProcesses() -> [PickyAudioInputProcess] {
        Self.processObjects().compactMap { object in
            guard Self.value(object, kAudioProcessPropertyIsRunningInput, UInt32(0)) ?? 0 != 0 else { return nil }
            let pid: pid_t = Self.value(object, kAudioProcessPropertyPID, pid_t(0)) ?? 0
            let bundle: CFString? = Self.value(object, kAudioProcessPropertyBundleID, nil as CFString?) ?? nil
            return PickyAudioInputProcess(pid: pid, bundleID: bundle.map { $0 as String })
        }
    }

    /// One listener per live process object; the ones whose process ended are let go.
    private func syncProcessListeners() {
        let objects = Set(Self.processObjects())
        for (object, block) in processListeners where !objects.contains(object) {
            var address = Self.address(kAudioProcessPropertyIsRunningInput)
            AudioObjectRemovePropertyListenerBlock(object, &address, queue, block)
            processListeners[object] = nil
        }
        for object in objects where processListeners[object] == nil {
            var address = Self.address(kAudioProcessPropertyIsRunningInput)
            let block: AudioObjectPropertyListenerBlock = { @Sendable [weak self] _, _ in
                Task { @MainActor [weak self] in self?.scheduleNotification() }
            }
            if AudioObjectAddPropertyListenerBlock(object, &address, queue, block) == noErr { processListeners[object] = block }
        }
    }

    private func scheduleNotification() {
        pendingNotification?.cancel()
        pendingNotification = Task { @MainActor [weak self] in
            try? await Task.sleep(for: Self.coalescing)
            guard !Task.isCancelled else { return }
            self?.onChange?()
        }
    }

    // MARK: Property reads

    private nonisolated static func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    }

    private nonisolated static func processObjects() -> [AudioObjectID] {
        var address = address(kAudioHardwarePropertyProcessObjectList)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size) == noErr, size > 0 else { return [] }
        var objects = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &objects) == noErr else { return [] }
        return objects
    }

    private nonisolated static func value<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ initial: T) -> T? {
        var address = address(selector)
        var value = initial
        var size = UInt32(MemoryLayout<T>.size)
        let status = withUnsafeMutableBytes(of: &value) { bytes in
            AudioObjectGetPropertyData(object, &address, 0, nil, &size, bytes.baseAddress!)
        }
        return status == noErr ? value : nil
    }
}
