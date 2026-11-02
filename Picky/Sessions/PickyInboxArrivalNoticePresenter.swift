//
//  PickyInboxArrivalNoticePresenter.swift
//  Picky
//
//  Tells the user that mail arrived (docs/inbox-plan.md 4.4). The dock carries the notice: the newest arrival shows
//  as a row for a few seconds and goes away by itself, and the ones that come while it is up add to its "+N". The
//  countdown waits while the pointer is over the notice. With every dock hidden or minimized there is no dock to show
//  it in, so a macOS banner stands in; the user's "arrival notices" setting turns both off.
//
//  The presenter writes the notice into `PickyHUDDockMailState`, which only the dock views that read it observe, and
//  runs one countdown task that it cancels whenever the notice changes or goes away.
//

import Combine
import Foundation

/// A macOS banner for an arrival: the item's title, the inbox as the subtitle, and where it came from as the body.
struct PickyInboxArrivalBanner: Equatable {
    let title: String
    let subtitle: String
    let body: String
    /// `inbox:<item id>`. The same item arriving again replaces its banner; a click routes by the prefix.
    let identifier: String

    static let identifierPrefix = "inbox:"

    init(item: PickyInboxItemSummary, subtitle: String, sourceLabel: String) {
        title = item.title
        self.subtitle = subtitle
        body = sourceLabel
        identifier = Self.identifierPrefix + item.id
    }

    /// The item a banner's notification identifier stands for, or nil for notifications of other kinds.
    static func itemID(fromIdentifier identifier: String) -> String? {
        guard identifier.hasPrefix(identifierPrefix) else { return nil }
        let id = String(identifier.dropFirst(identifierPrefix.count))
        return id.isEmpty ? nil : id
    }
}

@MainActor
final class PickyInboxArrivalNoticePresenter {
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    struct Environment {
        var arrivals: AnyPublisher<PickyInboxItemSummary, Never>
        /// The "arrival notices" setting, read at every arrival so a change applies at once.
        var isEnabled: () -> Bool
        /// True while some display shows its dock: visible and not minimized.
        var isDockShown: () -> Bool
        var sourceLabel: (PickyInboxSource) -> String
        var postBanner: (PickyInboxArrivalBanner) -> Void
        /// Opens the inbox page with this item selected, the way `picky://inbox/<id>` does.
        var openItem: (String) -> Void
        var duration: Duration = PickyInboxArrivalNoticePresenter.defaultDuration
        /// Waits out the countdown. Tests replace it with one they release by hand.
        var sleep: @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    }

    static let defaultDuration: Duration = .seconds(8)

    /// What every display's dock draws.
    let state: PickyHUDDockMailState

    private let environment: Environment
    private var item: PickyInboxItemSummary?
    private var othersCount = 0
    private var hoveredParts: Set<PickyHUDDockMailHoverPart> = []
    private var countdown: Task<Void, Never>?
    private var countdownGeneration = 0
    private var subscription: AnyCancellable?

    init(environment: Environment, state: PickyHUDDockMailState? = nil) {
        self.environment = environment
        self.state = state ?? PickyHUDDockMailState()
        // The store is main-actor bound and sends arrivals on the main thread.
        subscription = environment.arrivals
            .sink { [weak self] item in
                MainActor.assumeIsolated { self?.receive(item) }
            }
    }

    // MARK: - Arrival

    func receive(_ arrival: PickyInboxItemSummary) {
        guard environment.isEnabled() else { return }
        guard environment.isDockShown() else {
            hide()
            environment.postBanner(PickyInboxArrivalBanner(
                item: arrival,
                subtitle: L10n.t("hub.nav.inbox"),
                sourceLabel: environment.sourceLabel(arrival.source)
            ))
            return
        }
        othersCount = item == nil ? 0 : othersCount + 1
        item = arrival
        publish()
        // A pointer already over the notice keeps it up; the new item replaces the old one under it.
        if hoveredParts.isEmpty { startCountdown() }
    }

    // MARK: - Pointer and buttons

    private func setHovered(_ part: PickyHUDDockMailHoverPart, _ inside: Bool) {
        guard item != nil else { return }
        if inside { hoveredParts.insert(part) } else { hoveredParts.remove(part) }
        if hoveredParts.isEmpty { startCountdown() } else { stopCountdown() }
    }

    private func dismiss() { hide() }

    private func open(itemID: String) {
        hide()
        environment.openItem(itemID)
    }

    // MARK: - State

    private func hide() {
        stopCountdown()
        item = nil
        othersCount = 0
        hoveredParts.removeAll()
        if state.presentation != nil { state.presentation = nil }
    }

    private func publish() {
        guard let item else { return }
        let itemID = item.id
        state.presentation = PickyHUDDockMailPresentation(
            itemID: itemID,
            title: item.title,
            sourceLabel: environment.sourceLabel(item.source),
            othersCount: othersCount,
            onDismiss: { [weak self] in self?.dismiss() },
            onOpen: { [weak self] in self?.open(itemID: itemID) },
            onHoverChanged: { [weak self] part, inside in self?.setHovered(part, inside) }
        )
    }

    // MARK: - Countdown

    private func startCountdown() {
        stopCountdown()
        countdownGeneration += 1
        let generation = countdownGeneration
        let sleep = environment.sleep
        let duration = environment.duration
        countdown = Task { @MainActor [weak self] in
            do { try await sleep(duration) } catch { return }
            guard let self, !Task.isCancelled, self.countdownGeneration == generation else { return }
            self.hide()
        }
    }

    private func stopCountdown() {
        countdown?.cancel()
        countdown = nil
        countdownGeneration += 1
    }
}
