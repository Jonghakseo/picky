//
//  PickyMeetingLiveText.swift
//  Picky
//
//  The two rules around the live transcript that step 2 adds. While a meeting records, the worker sends the Host the final
//  live lines about every two minutes, so the Host can look for promises in them (`reportMeetingLiveText`); and the card
//  shows the promises the Host found as chips under the line they belong to. Both are pure, so the timing and the placement are
//  checked without a recorder or a window.
//

import Foundation

/// Which final live lines the worker reports next, and when.
nonisolated struct PickyMeetingLiveTextBatcher: Equatable, Sendable {
    /// About every two minutes (docs/meeting-mode-plan.md 4.2).
    static let interval: TimeInterval = 120
    /// The live transcript keeps 50 lines; a very talkative stretch is reported before older lines fall off the end.
    static let earlyLineCount = 40
    /// The Host takes at most 400 lines of at most 2,000 characters in one report.
    static let maximumLines = 400
    static let maximumTextLength = 2_000

    private(set) var lastReportedLineID = -1
    private(set) var lastReportedAt: Date

    init(startedAt: Date) {
        lastReportedAt = startedAt
    }

    /// The final lines not reported yet, when two minutes have passed since the last report (or enough lines piled up). Moves the
    /// batcher past them. A line still being revised is not final, so it waits for the next report.
    mutating func nextBatch(lines: [PickyMeetingLiveLine], now: Date) -> [PickyMeetingLiveTextLine]? {
        let pending = lines.filter { $0.isFinal && $0.id > lastReportedLineID }
        guard let newest = pending.last else { return nil }
        guard now.timeIntervalSince(lastReportedAt) >= Self.interval || pending.count >= Self.earlyLineCount else { return nil }
        lastReportedLineID = newest.id
        lastReportedAt = now
        return pending.suffix(Self.maximumLines).map {
            PickyMeetingLiveTextLine(
                atMs: $0.atMs,
                speaker: $0.speaker.flatMap { PickyMeetingSpeaker(rawValue: $0.rawValue) },
                text: String($0.text.prefix(Self.maximumTextLength))
            )
        }
    }
}

/// Where each promise the Host found goes on the card: under its nearest live line when that line is on the card, otherwise in
/// a short list under the lines.
nonisolated struct PickyMeetingCandidatePlacement: Equatable, Sendable {
    /// Candidate titles by the id of the live line they sit under.
    var byLineID: [Int: [String]] = [:]
    /// Candidates whose line has scrolled off the card (or there are no live lines to place them by).
    var stray: [String] = []

    var total: Int { byLineID.values.reduce(0) { $0 + $1.count } + stray.count }

    /// `visibleLineLimit` is how many of the newest lines the card shows. The nearest line is the one whose start is closest to
    /// the candidate's time; the earlier line wins a tie.
    static func place(_ candidates: [PickyMeetingLiveCandidate], lines: [PickyMeetingLiveLine], visibleLineLimit: Int) -> PickyMeetingCandidatePlacement {
        var placement = PickyMeetingCandidatePlacement()
        let visibleIDs = Set(lines.suffix(visibleLineLimit).map(\.id))
        for candidate in candidates {
            guard let nearest = lines.min(by: { abs($0.atMs - candidate.atMs) < abs($1.atMs - candidate.atMs) }),
                  visibleIDs.contains(nearest.id) else {
                placement.stray.append(candidate.title)
                continue
            }
            placement.byLineID[nearest.id, default: []].append(candidate.title)
        }
        return placement
    }
}
