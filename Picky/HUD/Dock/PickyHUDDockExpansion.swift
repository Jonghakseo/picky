import Combine
import Foundation
import SwiftUI

/// One deadline per rail. Re-entering cancels a pending collapse; interaction
/// holds open immediately, without waiting for the hover dwell.
struct PickyHUDDockExpansionState {
    private(set) var isExpanded = false
    private(set) var deadline: TimeInterval?
    private var pendingExpansion = false

    /// `keepsExpanded` is the pointer over something that belongs to the dock without being in it (the meeting card
    /// beside it). It keeps an expanded dock expanded and cancels a pending collapse, but never opens a resting one:
    /// the card is anchored to the dock's visible edge, so opening the dock from the card would push the card away.
    mutating func update(pointerInside: Bool, heldOpen: Bool, keepsExpanded: Bool = false, now: TimeInterval) {
        let pointerInside = pointerInside || (keepsExpanded && isExpanded)
        if heldOpen {
            isExpanded = true
            deadline = nil
        } else if pointerInside == isExpanded {
            deadline = nil
        } else if deadline == nil || pendingExpansion != pointerInside {
            pendingExpansion = pointerInside
            deadline = now + (pointerInside ? 0.2 : 0.3)
        }
    }

    mutating func advance(now: TimeInterval) {
        guard let deadline, now >= deadline else { return }
        isExpanded = pendingExpansion
        self.deadline = nil
    }
}

enum PickyHUDDockPreviewTarget: Equatable {
    case session(String)
    case group(String)
    /// The `+` slot at the end of an expanded group in the horizontal rail.
    case groupAdd(String)
    case newPickle
    case archive
    /// The ringing or missed alarm at the start of the horizontal rail.
    case alarm
    /// The mailbox's arrival notice, after the alarm.
    case mail
    /// The meeting row (recording, summarizing, or ready), after the mailbox.
    case meeting
    /// The reminder that the user paused Picky's shortcuts, before the alarm. It shows in the name row only while hovered.
    case shortcutPause
}

/// Which target the horizontal rail's name row shows.
enum PickyHUDDockPreviewTargetPolicy {
    /// A ringing or missed alarm owns the name row until the user acts on it;
    /// the mailbox's arrival notice owns it next, for as long as it shows.
    /// Hovering another cell only borrows the row while the pointer is there.
    /// A meeting row stays for as long as a recording or its notes do, so it
    /// never outranks the open Pickle; it only fills the row when nothing else would.
    /// Otherwise the open Pickle, then whatever the pointer last hovered.
    static func resolve(
        isDockHovered: Bool,
        hasAlarm: Bool,
        hasMail: Bool = false,
        hasMeeting: Bool = false,
        activeSessionID: String?,
        hovered: PickyHUDDockPreviewTarget?
    ) -> PickyHUDDockPreviewTarget {
        if !isDockHovered, hasAlarm { return .alarm }
        if !isDockHovered, hasMail { return .mail }
        if !isDockHovered, let activeSessionID { return .session(activeSessionID) }
        return hovered ?? (hasAlarm ? .alarm : nil) ?? (hasMail ? .mail : nil)
            ?? activeSessionID.map(PickyHUDDockPreviewTarget.session) ?? (hasMeeting ? .meeting : nil) ?? .newPickle
    }
}

/// What re-evaluates the rail's expansion besides its own hover: the holds, the open Pickle, the hovered target, the
/// dock side, a ringing alarm, and the pointer over the meeting card on this display.
struct PickyHUDDockExpansionTriggers: ViewModifier {
    let holdsExpansion: Bool
    let activeSessionID: String?
    let dockSide: PickyHUDDockSide
    let alarm: PickyAlarm?
    let expansion: PickyHUDDockExpansionController
    let update: () -> Void
    @Environment(\.pickyDockMeetingCardHovered) private var isMeetingCardHovered

    func body(content: Content) -> some View {
        content
            .onChange(of: holdsExpansion) { _, _ in update() }
            .onChange(of: activeSessionID) { _, _ in update() }
            .onChange(of: expansion.previewTarget) { _, _ in update() }
            .onChange(of: dockSide) { _, _ in update() }
            .onChange(of: alarm) { _, _ in update() }
            .onChange(of: isMeetingCardHovered) { _, hovered in
                expansion.isMeetingCardHovered = hovered
                update()
            }
            .onAppear {
                expansion.isMeetingCardHovered = isMeetingCardHovered
                update()
            }
    }
}

/// Centers a list entry, without animation under Reduce Motion.
enum PickyHUDDockScrollReveal {
    @MainActor
    static func center<ID: Hashable>(_ targetID: ID, in proxy: ScrollViewProxy, reduceMotion: Bool) {
        DispatchQueue.main.async {
            if reduceMotion {
                var transaction = Transaction(animation: nil)
                transaction.disablesAnimations = true
                withTransaction(transaction) { proxy.scrollTo(targetID, anchor: .center) }
            } else {
                withAnimation(.easeOut(duration: 0.18)) { proxy.scrollTo(targetID, anchor: .center) }
            }
        }
    }
}

@MainActor
final class PickyHUDDockExpansionController: ObservableObject {
    @Published private(set) var isExpanded = false
    @Published private(set) var previewTarget: PickyHUDDockPreviewTarget?
    /// The pointer is over the meeting card beside this rail. Set by `PickyHUDDockExpansionTriggers`.
    var isMeetingCardHovered = false

    func preview(_ target: PickyHUDDockPreviewTarget) {
        if previewTarget != target { previewTarget = target }
    }
    private var state = PickyHUDDockExpansionState()
    private var pending: Task<Void, Never>?
    private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    func update(pointerInside: Bool, heldOpen: Bool, keepsExpanded: Bool = false) {
        pending?.cancel()
        pending = nil
        state.update(pointerInside: pointerInside, heldOpen: heldOpen, keepsExpanded: keepsExpanded, now: now)
        publish()
        guard let deadline = state.deadline else { return }
        let duration = Duration.seconds(max(0, deadline - now))
        pending = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: duration) } catch { return }
            guard !Task.isCancelled, let self else { return }
            self.state.advance(now: self.now)
            self.publish()
            self.pending = nil
        }
    }

    func stop() {
        pending?.cancel()
        pending = nil
    }

    private func publish() {
        if isExpanded != state.isExpanded {
            isExpanded = state.isExpanded
            if !isExpanded { previewTarget = nil }
        }
    }
}
