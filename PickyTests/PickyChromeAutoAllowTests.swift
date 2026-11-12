import Foundation
import Testing
@testable import Picky

/// The auto-allow controller answers Chrome's "Allow remote debugging?" dialog only while picky chrome watches, and
/// only as the user set it. Chrome and the clock are fakes: the tests check what is pressed and what the card shows.
@MainActor
struct PickyChromeAutoAllowTests {
    final class FakeChrome: @unchecked Sendable {
        var dialog: PickyChromeConsentDialog? = PickyChromeConsentDialog()
        var allowSucceeds = true
        var finds = 0
        var allows = 0
        var denies = 0

        var access: PickyChromeConsentDialogAccess {
            PickyChromeConsentDialogAccess(
                find: { [self] in finds += 1; return dialog },
                isShowing: { [self] candidate in dialog.map { $0 == candidate } ?? false },
                allow: { [self] _ in
                    allows += 1
                    guard allowSucceeds else { return false }
                    dialog = nil
                    return true
                },
                deny: { [self] _ in
                    denies += 1
                    dialog = nil
                    return true
                }
            )
        }
    }

    final class Box<Value> { var value: Value; init(_ value: Value) { self.value = value } }

    @MainActor struct Harness {
        let chrome = FakeChrome()
        let mode: Box<PickyChromeAutoAllowMode>
        let saved = Box<[PickyChromeAutoAllowMode]>([])
        let shown = Box<[PickyChromeAutoAllowPresentation?]>([])
        let clock = Box<TimeInterval>(0)
        let trusted = Box(true)
        let controller: PickyChromeAutoAllowController

        init(mode: PickyChromeAutoAllowMode) {
            let modeBox = Box(mode)
            self.mode = modeBox
            let (saved, clock, trusted, chrome) = (self.saved, self.clock, self.trusted, self.chrome)
            controller = PickyChromeAutoAllowController(environment: .init(
                mode: { modeBox.value },
                setMode: { saved.value.append($0); modeBox.value = $0 },
                isAccessibilityTrusted: { trusted.value },
                dialogs: chrome.access,
                openSettings: {},
                openPermission: {},
                now: { clock.value },
                sleep: { duration in
                    clock.value += Double(duration.components.seconds) + Double(duration.components.attoseconds) / 1e18
                    await Task.yield()
                }
            ))
            let shown = self.shown
            controller.onPresentationChange = { shown.value.append($0) }
        }

        var phases: [PickyChromeAutoAllowPresentation.Phase?] { shown.value.map { $0?.phase } }

        func watch(label: String? = "Checkout review") {
            controller.setWatching(true, caller: .init(surface: .cli, origin: .desktop, sessionId: "pickle-1", label: label))
        }

        func endWatch() {
            controller.setWatching(false, caller: .init(surface: .cli, origin: .desktop, sessionId: "pickle-1"))
        }

        /// Lets the controller's task run until `done` holds.
        func settle(until done: () -> Bool) async {
            for _ in 0..<20_000 where !done() { await Task.yield() }
        }
    }

    @Test func countsDownThenPressesAllowAndSaysWhoConnected() async {
        let h = Harness(mode: .after3)
        h.watch()
        await h.settle { h.chrome.allows > 0 && h.shown.value.last??.phase == .allowed }
        #expect(h.chrome.allows == 1)
        #expect(h.phases.compactMap { $0 }.prefix(4) == [
            .countdown(remaining: 3, total: 3), .countdown(remaining: 2, total: 3), .countdown(remaining: 1, total: 3), .allowed,
        ])
        #expect(h.shown.value.first??.requester == "Checkout review")
        h.endWatch()
    }

    @Test func denyCountsDownThenPressesCancelInsteadOfAllow() async {
        let h = Harness(mode: .denyAfter3)
        h.watch()
        await h.settle { h.shown.value.last??.phase == .denied }
        #expect(h.chrome.denies == 1 && h.chrome.allows == 0)
        #expect(h.phases.compactMap { $0 }.prefix(4) == [
            .countdown(remaining: 3, total: 3), .countdown(remaining: 2, total: 3), .countdown(remaining: 1, total: 3), .denied,
        ])
        #expect(h.shown.value.compactMap { $0 }.allSatisfy { $0.answer == .deny })
        h.endWatch()
    }

    /// The deny card offers "Deny now"; an Allow request the card never shows does not flip the answer.
    @Test func denyNowPressesCancelAndAllowStaysOffTheTable() async {
        let h = Harness(mode: .denyAfter10)
        h.controller.onPresentationChange = { [shown = h.shown, controller = h.controller] presentation in
            shown.value.append(presentation)
            if case .countdown(10, _) = presentation?.phase { controller.perform(.allowAlways) }
            if case .countdown(9, _) = presentation?.phase { controller.perform(.denyNow) }
        }
        h.watch()
        await h.settle { h.chrome.denies > 0 }
        #expect(h.chrome.allows == 0 && h.saved.value.isEmpty)
        #expect(h.phases.compactMap { $0 }.filter { if case .countdown = $0 { true } else { false } }.count == 2)
        h.endWatch()
    }

    @Test func offNeverLooksForTheDialog() async {
        let h = Harness(mode: .off)
        h.watch()
        for _ in 0..<200 { await Task.yield() }
        #expect(h.chrome.finds == 0 && h.chrome.allows == 0)
        #expect(h.shown.value.isEmpty)
        h.endWatch()
    }

    @Test func cancelLeavesTheDialogToTheUser() async {
        let h = Harness(mode: .after5)
        h.controller.onPresentationChange = { [shown = h.shown, controller = h.controller] presentation in
            shown.value.append(presentation)
            if case .countdown(5, _) = presentation?.phase { controller.perform(.cancel) }
        }
        h.watch()
        await h.settle { h.shown.value.contains { $0?.phase == .cancelled } }
        // The same dialog is not counted down again while this command still watches.
        for _ in 0..<500 { await Task.yield() }
        #expect(h.chrome.allows == 0)
        #expect(h.phases.compactMap { $0 }.filter { if case .countdown = $0 { true } else { false } }.count == 1)
        h.endWatch()
    }

    @Test func theUserAnsweringChromeEndsTheCountdownWithoutPressing() async {
        let h = Harness(mode: .after5)
        h.controller.onPresentationChange = { [shown = h.shown, chrome = h.chrome] presentation in
            shown.value.append(presentation)
            if case .countdown(4, _) = presentation?.phase { chrome.dialog = nil }
        }
        h.watch()
        await h.settle { h.shown.value.count >= 3 }
        #expect(h.chrome.allows == 0)
        #expect(h.shown.value.last == .some(nil))
        h.endWatch()
    }

    @Test func theCommandEndingTakesTheCountdownAway() async {
        let h = Harness(mode: .after10)
        h.controller.onPresentationChange = { [shown = h.shown, controller = h.controller] presentation in
            shown.value.append(presentation)
            if case .countdown(9, _) = presentation?.phase {
                controller.setWatching(false, caller: .init(surface: .cli, origin: .desktop, sessionId: "pickle-1"))
            }
        }
        h.watch()
        await h.settle { h.shown.value.last == .some(nil) }
        #expect(h.chrome.allows == 0)
        #expect(!h.controller.isWatching)
    }

    @Test func allowAlwaysSavesRightAwayAndPressesNow() async {
        let h = Harness(mode: .after10)
        h.controller.onPresentationChange = { [shown = h.shown, controller = h.controller] presentation in
            shown.value.append(presentation)
            if case .countdown(10, _) = presentation?.phase { controller.perform(.allowAlways) }
        }
        h.watch()
        await h.settle { h.chrome.allows > 0 }
        #expect(h.saved.value == [.instant])
        #expect(h.chrome.allows == 1)
        #expect(h.phases.compactMap { $0 }.filter { if case .countdown = $0 { true } else { false } }.count == 1)
        h.endWatch()
    }

    @Test func rightAwayPressesWithoutACountdownAndStillSaysSo() async {
        let h = Harness(mode: .instant)
        h.watch(label: nil)
        await h.settle { h.shown.value.contains { $0?.phase == .allowedInstantly } }
        #expect(h.chrome.allows == 1)
        #expect(!h.phases.contains { if case .countdown = $0 { true } else { false } })
        #expect(h.shown.value.first??.requester == nil)
        h.endWatch()
    }

    @Test func withoutAccessibilityItAsksTheUserToPressAllow() async {
        let h = Harness(mode: .after3)
        h.trusted.value = false
        h.watch()
        await h.settle { !h.shown.value.isEmpty }
        for _ in 0..<500 { await Task.yield() }
        #expect(h.chrome.allows == 0)
        #expect(h.phases == [.failedPermission])
        h.endWatch()
    }

    @Test func aPressChromeIgnoredIsReportedOnceAndNotRetried() async {
        let h = Harness(mode: .instant)
        h.chrome.allowSucceeds = false
        h.watch()
        await h.settle { h.shown.value.contains { $0?.phase == .failedPress } }
        for _ in 0..<500 { await Task.yield() }
        #expect(h.chrome.allows == 1)
        h.endWatch()
    }

    /// Chrome leaves AXDefaultButton empty while the dialog's window is behind another one; Allow is still found.
    /// A sheet whose default button is not the last one, or that has another number of buttons, is not the dialog.
    @Test func findsAllowWithOrWithoutADefaultButton() {
        #expect(PickyChromeConsentDialogAX.allowButtonIndex(buttonCount: 3, defaultButtonIndex: nil, hasDefaultButton: false) == 2)
        #expect(PickyChromeConsentDialogAX.allowButtonIndex(buttonCount: 3, defaultButtonIndex: 2, hasDefaultButton: true) == 2)
        #expect(PickyChromeConsentDialogAX.allowButtonIndex(buttonCount: 3, defaultButtonIndex: 0, hasDefaultButton: true) == nil)
        #expect(PickyChromeConsentDialogAX.allowButtonIndex(buttonCount: 2, defaultButtonIndex: nil, hasDefaultButton: false) == nil)
    }

    @Test func aWatchWithNoEndStopsAtItsLimit() async {
        let h = Harness(mode: .after3)
        h.chrome.dialog = nil
        h.watch()
        #expect(h.controller.isWatching)
        h.clock.value += 300
        #expect(!h.controller.isWatching)
    }
}
