//
//  GlobalPushToTalkShortcutMonitor.swift
//  Picky
//
//  Captures push-to-talk keyboard shortcuts while Picky is running in the
//  background. Uses a listen-only CGEvent tap so modifier-only shortcuts like
//  ctrl + option behave more like a real system-wide voice tool.
//

import AppKit
import Combine
import CoreGraphics
import Foundation

final class GlobalPushToTalkShortcutMonitor: ObservableObject {
    let shortcutTransitionPublisher = PassthroughSubject<PickyGlobalPushToTalkEvent, Never>()

    /// Production installs one deterministic arbiter for PTT, Quick Input,
    /// and Focus Pickle. The callback remains synchronous because the event tap
    /// and all three recognizers run on the main run loop.
    var eventArbiter: ((PickyGlobalShortcutRawEvent, Bool) -> BuddyPushToTalkShortcut.ShortcutTransition)?
    var eventTapDidReset: (() -> Void)?

    /// Currently-active push-to-talk shortcut. Mutated by CompanionManager
    /// whenever the user saves a new spec in Settings.
    var currentShortcutSpec: PickyShortcutSpec = .defaultPushToTalk {
        didSet {
            isShortcutCurrentlyPressed = false
            shortcutPauseGate.reset()
            physicalModifierStateTracker.reset()
            eventTapDidReset?()
        }
    }

    /// Set to true while the user is recording a new shortcut in Settings.
    /// While paused the tap stays installed (so we don't lose accessibility
    /// permission state) but neither raw events nor PTT transitions are
    /// forwarded — otherwise pressing the existing shortcut during capture
    /// would close the Settings panel and start a voice session.
    var isCapturePaused: Bool = false {
        didSet {
            if isCapturePaused {
                isShortcutCurrentlyPressed = false
                shortcutPauseGate.reset()
                physicalModifierStateTracker.reset()
                eventTapDidReset?()
            }
        }
    }

    /// True while the user or the app in front paused Picky's shortcuts (PickyShortcutPause.swift). Unlike
    /// `isCapturePaused` the events still reach the recognizers, so a press of a paused shortcut is known and can
    /// be announced; only its effect is dropped. A recording already in progress keeps its release.
    var isShortcutPaused = false
    /// A Push to Talk press was dropped because shortcuts are paused.
    var onBlockedPress: (() -> Void)?
    private var shortcutPauseGate = PickyShortcutPauseGate()

    private var globalEventTap: CFMachPort?
    private var globalEventTapRunLoopSource: CFRunLoopSource?
    private var physicalModifierStateTracker = PickyPhysicalModifierStateTracker()
    /// Mutated exclusively from the CGEvent tap callback, which runs on
    /// `CFRunLoopGetMain()` and therefore always executes on the main thread.
    /// Published so the overlay can hide immediately on key release without
    /// waiting for the async dictation state pipeline to catch up.
    @Published private(set) var isShortcutCurrentlyPressed = false

    deinit {
        stop()
    }

    func start() {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        // If the event tap is already running, don't restart it.
        // Restarting resets isShortcutCurrentlyPressed, which would kill
        // the waveform overlay mid-press when the permission poller calls
        // refreshAllPermissions → start() every few seconds.
        guard globalEventTap == nil else { return }

        let monitoredEventTypes: [CGEventType] = [.flagsChanged, .keyDown, .keyUp]
        let eventMask = monitoredEventTypes.reduce(CGEventMask(0)) { currentMask, eventType in
            currentMask | (CGEventMask(1) << eventType.rawValue)
        }

        let eventTapCallback: CGEventTapCallBack = { _, eventType, event, userInfo in
            guard let userInfo else {
                return Unmanaged.passUnretained(event)
            }

            let globalPushToTalkShortcutMonitor = Unmanaged<GlobalPushToTalkShortcutMonitor>
                .fromOpaque(userInfo)
                .takeUnretainedValue()

            return globalPushToTalkShortcutMonitor.handleGlobalEventTap(
                eventType: eventType,
                event: event
            )
        }

        guard let globalEventTap = CGEvent.tapCreate(
            tap: .cgSessionEventTap,
            place: .headInsertEventTap,
            options: .listenOnly,
            eventsOfInterest: eventMask,
            callback: eventTapCallback,
            userInfo: Unmanaged.passUnretained(self).toOpaque()
        ) else {
            print("⚠️ Global push-to-talk: couldn't create CGEvent tap")
            return
        }

        guard let globalEventTapRunLoopSource = CFMachPortCreateRunLoopSource(
            kCFAllocatorDefault,
            globalEventTap,
            0
        ) else {
            CFMachPortInvalidate(globalEventTap)
            print("⚠️ Global push-to-talk: couldn't create event tap run loop source")
            return
        }

        self.globalEventTap = globalEventTap
        self.globalEventTapRunLoopSource = globalEventTapRunLoopSource

        CFRunLoopAddSource(CFRunLoopGetMain(), globalEventTapRunLoopSource, .commonModes)
        CGEvent.tapEnable(tap: globalEventTap, enable: true)
    }

    func stop() {
        isShortcutCurrentlyPressed = false
        shortcutPauseGate.reset()
        physicalModifierStateTracker.reset()

        if let globalEventTapRunLoopSource {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), globalEventTapRunLoopSource, .commonModes)
            self.globalEventTapRunLoopSource = nil
        }

        if let globalEventTap {
            CFMachPortInvalidate(globalEventTap)
            self.globalEventTap = nil
        }
    }

    /// Pure decision for whether the monitor should synthesize a `.released`
    /// transition after the tap was disabled (timeout or user-input). When the
    /// tap is briefly disabled we may have missed the real keyUp/flagsChanged
    /// release; without recovery `isShortcutCurrentlyPressed` stays stuck and
    /// every subsequent PTT press decodes as `.none`, leaving the user with a
    /// dead shortcut and a cursor stuck in `.listening` until they relaunch.
    ///
    /// Guarded by the actual modifier state so we never cut off a recording the
    /// user is still actively holding: only synthesize release when the spec's
    /// required modifiers are no longer held in the live `NSEvent.modifierFlags`.
    /// For combos with a keyCode we cannot probe the key itself, so we trust the
    /// modifier check — if modifiers were dropped, the spec is definitely not
    /// satisfied and a release is correct.
    static func reconcileStuckPressedState(
        spec: PickyShortcutSpec,
        isShortcutCurrentlyPressed: Bool,
        currentModifierFlags: NSEvent.ModifierFlags
    ) -> Bool {
        guard isShortcutCurrentlyPressed else { return false }
        let requiredModifiers: NSEvent.ModifierFlags
        switch spec {
        case .modifierCombo(let modifiers, _):
            requiredModifiers = modifiers
        case .doubleTapModifier(let modifier):
            requiredModifiers = modifier
        case .physicalModifierChord(let keys):
            requiredModifiers = keys.reduce(into: NSEvent.ModifierFlags()) { flags, key in
                flags.insert(key.modifierFlag)
            }
        }
        guard !requiredModifiers.isEmpty else { return true }
        let cleanedFlags = currentModifierFlags.intersection(.deviceIndependentFlagsMask)
        let modifiersStillHeld = cleanedFlags.isSuperset(of: requiredModifiers)
        return !modifiersStillHeld
    }

    private func handleGlobalEventTap(
        eventType: CGEventType,
        event: CGEvent
    ) -> Unmanaged<CGEvent>? {
        if eventType == .tapDisabledByTimeout || eventType == .tapDisabledByUserInput {
            if let globalEventTap {
                CGEvent.tapEnable(tap: globalEventTap, enable: true)
            }
            physicalModifierStateTracker.reset()
            shortcutPauseGate.reset()
            eventTapDidReset?()
            let reasonLabel = eventType == .tapDisabledByTimeout ? "timeout" : "user-input"
            let shouldSynthesizeRelease = Self.reconcileStuckPressedState(
                spec: currentShortcutSpec,
                isShortcutCurrentlyPressed: isShortcutCurrentlyPressed,
                currentModifierFlags: NSEvent.modifierFlags
            )
            print("⚠️ Global push-to-talk: tap re-enabled (\(reasonLabel)); pressed=\(isShortcutCurrentlyPressed) synthesizedRelease=\(shouldSynthesizeRelease)")
            if shouldSynthesizeRelease {
                isShortcutCurrentlyPressed = false
                shortcutTransitionPublisher.send(.released)
            }
            return Unmanaged.passUnretained(event)
        }

        if isCapturePaused {
            return Unmanaged.passUnretained(event)
        }

        let eventKeyCode = UInt16(event.getIntegerValueField(.keyboardEventKeycode))
        let modifierFlagsRawValue = event.flags.rawValue
        let isAutorepeat = event.getIntegerValueField(.keyboardEventAutorepeat) != 0
        let isPhysicalModifierDown: Bool?
        if eventType == .flagsChanged {
            isPhysicalModifierDown = physicalModifierStateTracker.handleFlagsChanged(
                keyCode: eventKeyCode,
                modifierFlagsRawValue: modifierFlagsRawValue
            )?.isDown
        } else {
            isPhysicalModifierDown = nil
        }
        let rawEvent = PickyGlobalShortcutRawEvent(
            eventType: eventType,
            keyCode: eventKeyCode,
            modifierFlagsRawValue: modifierFlagsRawValue,
            isAutorepeat: isAutorepeat,
            isPhysicalModifierDown: isPhysicalModifierDown,
            mouseLocation: NSEvent.mouseLocation,
            observedAt: Date()
        )
        // A press dropped by the pause still counts as held, so the recognizers see one press and one release.
        let wasShortcutPressed = isShortcutCurrentlyPressed || shortcutPauseGate.isBlockedPressHeld
        let shortcutTransition = eventArbiter?(
            rawEvent,
            wasShortcutPressed
        ) ?? BuddyPushToTalkShortcut.shortcutTransition(
            for: eventType,
            keyCode: eventKeyCode,
            modifierFlagsRawValue: modifierFlagsRawValue,
            wasShortcutPreviouslyPressed: wasShortcutPressed,
            spec: currentShortcutSpec
        )

        switch shortcutPauseGate.resolve(shortcutTransition, isPaused: isShortcutPaused) {
        case .deliver:
            break
        case .blockedPress:
            onBlockedPress?()
            return Unmanaged.passUnretained(event)
        case .dropped:
            return Unmanaged.passUnretained(event)
        }

        switch shortcutTransition {
        case .none:
            break
        case .pressed:
            isShortcutCurrentlyPressed = true
            shortcutTransitionPublisher.send(.pressed(PickyPTTPressObservation(
                screenPoint: NSEvent.mouseLocation,
                observedAt: Date(),
                source: .keyboardShortcut
            )))
        case .released:
            isShortcutCurrentlyPressed = false
            shortcutTransitionPublisher.send(.released)
        }

        return Unmanaged.passUnretained(event)
    }
}
