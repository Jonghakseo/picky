//
//  PickyInboxArrivalNoticePresenter.swift
//  Picky
//
//  Tells the user that mail arrived (docs/inbox-plan.md 4.4). The dock carries the notice: the newest arrival shows
//  as a row for a few seconds and goes away by itself, and the ones that come while it is up add to its "+N". The
//  countdown waits while the pointer is over the notice. With every dock hidden or minimized there is no dock to show
//  it in, so a macOS banner stands in (arrivals within a few seconds of each other share one banner, for the newest
//  item); the user's "arrival notices" setting turns both off.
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
    /// How many items arrived together with this one and share its banner.
    let othersCount: Int
    /// The identifier of the earlier banner of the same burst, which this one takes the place of.
    let replacing: String?

    nonisolated static let identifierPrefix = "inbox:"

    init(
        item: PickyInboxItemSummary, subtitle: String, sourceLabel: String,
        othersCount: Int = 0, replacing: String? = nil
    ) {
        title = item.title
        self.subtitle = subtitle
        body = sourceLabel
        identifier = Self.identifierPrefix + item.id
        self.othersCount = othersCount
        self.replacing = replacing
    }

    /// The item a banner's notification identifier stands for, or nil for notifications of other kinds.
    nonisolated static func itemID(fromIdentifier identifier: String) -> String? {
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
        /// The "arrival notices" setting, read at every arrival, so a change applies from the next arrival (a notice already showing stays).
        var isEnabled: () -> Bool
        /// True while some display shows its dock: visible and not minimized.
        var isDockShown: () -> Bool
        var sourceLabel: (PickyInboxSource) -> String
        /// Shows a banner, first removing the earlier one it names in `replacing`.
        var postBanner: (PickyInboxArrivalBanner) -> Void
        /// Opens the inbox page with this item selected, the way `picky://inbox/<id>` does.
        var openItem: (String) -> Void
        /// The dock already tells this arrival in a row of its own: a planned meeting's briefing, while that meeting's upcoming row
        /// says "브리핑 있어요" with a button that opens it. The notice would say the same thing twice, so it is left out.
        var isToldByDock: (PickyInboxItemSummary) -> Bool = { _ in false }
        var duration: Duration = PickyInboxArrivalNoticePresenter.defaultDuration
        var now: () -> Date = Date.init
        /// Banners that follow one another within this many seconds merge into one.
        var bannerCoalescingWindow: TimeInterval = PickyInboxArrivalNoticePresenter.defaultBannerCoalescingWindow
        /// Waits out the countdown. Tests replace it with one they release by hand.
        var sleep: @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    }

    static let defaultDuration: Duration = .seconds(8)
    static let defaultBannerCoalescingWindow: TimeInterval = 5

    /// What every display's dock draws.
    let state: PickyHUDDockMailState

    private let environment: Environment
    private var item: PickyInboxItemSummary?
    private var othersCount = 0
    private var hoveredParts: Set<PickyHUDDockMailHoverPart> = []
    private var countdown: Task<Void, Never>?
    private var countdownGeneration = 0
    private var subscription: AnyCancellable?
    /// The banner this presenter posted last, while arrivals keep folding into it.
    private var lastBanner: (identifier: String, postedAt: Date, othersCount: Int)?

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
            postBanner(for: arrival)
            return
        }
        if environment.isToldByDock(arrival) { return }
        lastBanner = nil
        othersCount = item == nil ? 0 : othersCount + 1
        item = arrival
        publish()
        // A pointer already over the notice keeps it up; the new item replaces the old one under it.
        if hoveredParts.isEmpty { startCountdown() }
    }

    /// One banner stands for a burst: an arrival that follows the last banner within the window replaces it, so a
    /// backlog released at launch does not become a banner per item. A click still opens the newest item.
    private func postBanner(for arrival: PickyInboxItemSummary) {
        let now = environment.now()
        var others = 0
        var replacing: String?
        if let last = lastBanner, now.timeIntervalSince(last.postedAt) < environment.bannerCoalescingWindow {
            others = last.othersCount + 1
            replacing = last.identifier
        }
        let banner = PickyInboxArrivalBanner(
            item: arrival,
            subtitle: others == 0
                ? L10n.t("hub.nav.inbox")
                : L10n.t("hub.inbox.banner.subtitleMore", Int64(others)),
            sourceLabel: environment.sourceLabel(arrival.source),
            othersCount: others,
            replacing: replacing
        )
        lastBanner = (banner.identifier, now, others)
        environment.postBanner(banner)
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
