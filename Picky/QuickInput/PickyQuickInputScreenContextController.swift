//
//  PickyQuickInputScreenContextController.swift
//  Picky
//
//  Owns Quick Input's screen-context button: which display Quick Input was
//  opened on, how many displays the next request attaches, and what a click
//  does. The per-request display choices stay in CompanionManager's
//  `screenContextDisplayOverrides`, shared with the status pills.
//

import AppKit
import Combine
import CoreGraphics

@MainActor
final class PickyQuickInputScreenContextController: ObservableObject {
    /// Display Quick Input was opened on, while it is open. Its own button
    /// replaces that display's status pill.
    @Published private(set) var displayID: CGDirectDisplayID?
    /// True only while an open Quick Input draft can still change its screen choices.
    @Published private(set) var isControlsVisible = false
    /// Display topology; tests substitute fixed displays.
    var displays: () -> [PickyScreenContextDisplaySelectionSnapshot.Display] = {
        NSScreen.screens.compactMap { screen in
            screen.pickyDisplayID.map { .init(id: $0, frame: screen.frame) }
        }
    }

    private weak var companion: CompanionManager?
    private var cancellable: AnyCancellable?

    func begin(at mouseLocation: CGPoint) {
        displayID = displays().first(where: { $0.frame.contains(mouseLocation) })?.id
    }

    /// Follows the panel's logical visibility. Closing ends this request's
    /// display choices.
    func setPanelVisible(_ isVisible: Bool) {
        isControlsVisible = isVisible
        guard !isVisible else { return }
        displayID = nil
        companion?.resetScreenContextDisplayOverrides()
    }

    /// The submission froze its displays; later clicks must not look like
    /// they change what was already captured.
    func freezeForSubmission() {
        isControlsVisible = false
    }

    /// Pushes the attached-display count to Quick Input while its controls are
    /// live, and routes the button's click here.
    func bind(companion: CompanionManager, panel: QuickInputPanelManager) {
        self.companion = companion
        panel.onToggleScreenContext = { [weak self] in self?.toggle() }
        let settings = Publishers.CombineLatest4(
            companion.$screenContextDisplayOverrides,
            companion.$screenContextFocusedDisplayID,
            companion.$screenContextScope,
            companion.$attachScreenshotsOnlyWhenInked
        )
        let topology = NotificationCenter.default
            .publisher(for: NSApplication.didChangeScreenParametersNotification)
            .map { _ in () }
            .prepend(())
        // `@Published` emits before storing, so values come from the stream.
        cancellable = Publishers.CombineLatest4(
            settings,
            companion.inkOverlayStore.$state,
            $isControlsVisible,
            topology
        )
        .map { [weak self] settings, ink, isVisible, _ -> Int? in
            guard let self, isVisible else { return nil }
            let (overrides, focusedID, scope, onlyWhenInked) = settings
            return self.includedDisplayIDs(
                overrides: overrides,
                focusedDisplayID: focusedID,
                scope: scope,
                onlyWhenInked: onlyWhenInked,
                ink: ink
            ).count
        }
        .removeDuplicates()
        .sink { [weak panel] count in
            panel?.updateScreenContextIncludedCount(count)
        }
    }

    /// With any display attached, removes every display; with none, attaches
    /// Quick Input's display.
    func toggle() {
        guard let companion else { return }
        let included = includedDisplayIDs(
            overrides: companion.screenContextDisplayOverrides,
            focusedDisplayID: companion.screenContextFocusedDisplayID,
            scope: companion.screenContextScope,
            onlyWhenInked: companion.attachScreenshotsOnlyWhenInked,
            ink: companion.inkOverlayStore.latestState
        )
        companion.screenContextDisplayOverrides = PickyQuickInputScreenContextTogglePolicy.toggledOverrides(
            companion.screenContextDisplayOverrides,
            includedDisplayIDs: included,
            allDisplayIDs: displays().map(\.id),
            quickInputDisplayID: displayID
        )
    }

    /// Same selection the submission freezes, so the count matches what is sent.
    private func includedDisplayIDs(
        overrides: PickyScreenContextDisplayOverrides,
        focusedDisplayID: CGDirectDisplayID?,
        scope: PickyScreenContextScope,
        onlyWhenInked: Bool,
        ink: PickyInkOverlayState
    ) -> Set<CGDirectDisplayID> {
        PickyScreenContextDisplaySelectionSnapshot.capture(
            scope: scope,
            onlyWhenInked: onlyWhenInked,
            displays: displays(),
            pointerLocation: nil,
            focusedDisplayID: focusedDisplayID ?? displayID,
            inkGlobalPoints: ink.strokes.flatMap { stroke in
                stroke.points.map { CGPoint(x: $0.x, y: $0.y) }
            },
            displayOverrides: overrides
        ).includedDisplayIDs
    }
}
