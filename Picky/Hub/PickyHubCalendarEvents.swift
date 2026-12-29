import Combine
import Foundation

/// The events of the days the Hub calendar shows, from each place that has some: the connected Google calendar and Picky itself. Each is read
/// on its own and keeps its own state, so one that is not connected, slow, or failing takes nothing away from the other. Another source
/// would be one more read here.
@MainActor
final class PickyHubCalendarEvents: ObservableObject {
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    /// Set this before the reads for a newly shown period.
    @Published var interval: DateInterval
    @Published private(set) var listing: PickyCalendarListing?
    @Published private(set) var listingFailed = false
    @Published private(set) var localEvents: [PickyLocalCalendarEvent] = []
    @Published private(set) var localEventsFailed = false

    private let meetings: PickyMeetingStore
    private let localCalendar: PickyLocalCalendarStore
    private var listedInterval: DateInterval?
    private var googleReads = Reads()
    private var localReads = Reads()

    /// Every read gets a number; an answer older than one already applied is dropped, so a slow read (the 30-second refresh, a
    /// retry) can never replace a newer answer, including with a failure (tools/meeting-spike/tla/CalendarListing.tla).
    private struct Reads {
        private var last = 0
        private var applied = 0
        mutating func begin() -> Int { last += 1; return last }
        mutating func accepts(_ read: Int) -> Bool {
            guard read > applied else { return false }
            applied = read
            return true
        }
    }

    init(meetings: PickyMeetingStore, localCalendar: PickyLocalCalendarStore, interval: DateInterval) {
        self.meetings = meetings
        self.localCalendar = localCalendar
        self.interval = interval
    }

    var googleStatus: PickyCalendarGoogleStatus {
        if listingFailed { return .failed }
        switch listing?.state {
        case nil: return .loading
        case .listed: return .listed
        case .notConnected: return .notConnected
        }
    }

    var items: [PickyCalendarItem] {
        PickyCalendarItems.make(meetings: meetings.meetings, events: listing?.events ?? [], localEvents: localEvents, interval: interval)
    }

    /// Reads the Google events of the shown period. The Host answers a range it read in the last minute from memory, so the
    /// 30-second refresh costs Google one request a minute at most.
    func loadGoogle(force: Bool = false) async {
        let asked = interval
        if force { listingFailed = false }
        let read = googleReads.begin()
        do {
            let answer = try await meetings.calendarEvents(from: asked.start, to: asked.end)
            guard asked == interval, googleReads.accepts(read) else { return }
            listing = answer
            listedInterval = asked
            listingFailed = false
        } catch {
            guard asked == interval, googleReads.accepts(read) else { return }
            // Keep what was shown for this period; a first read that fails says so.
            if listedInterval != asked { listing = nil }
            listingFailed = true
        }
    }

    /// Reads the events kept in Picky. A failed read keeps what was shown; `items` drops what is outside the period.
    func loadLocal() async {
        let asked = interval
        let read = localReads.begin()
        do {
            let answer = try await localCalendar.events(in: asked)
            guard asked == interval, localReads.accepts(read) else { return }
            localEvents = answer
            localEventsFailed = false
        } catch {
            guard asked == interval, localReads.accepts(read) else { return }
            localEventsFailed = true
        }
    }
}
