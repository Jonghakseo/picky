import Combine
import Foundation
import SwiftUI

/// One deadline per rail. Re-entering cancels a pending collapse; interaction
/// holds open immediately, without waiting for the hover dwell.
struct PickyHUDDockExpansionState {
    private(set) var isExpanded = false
    private(set) var deadline: TimeInterval?
    private var pendingExpansion = false

    mutating func update(pointerInside: Bool, heldOpen: Bool, now: TimeInterval) {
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

    func preview(_ target: PickyHUDDockPreviewTarget) {
        if previewTarget != target { previewTarget = target }
    }
    private var state = PickyHUDDockExpansionState()
    private var pending: Task<Void, Never>?
    private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    func update(pointerInside: Bool, heldOpen: Bool) {
        pending?.cancel()
        pending = nil
        state.update(pointerInside: pointerInside, heldOpen: heldOpen, now: now)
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
