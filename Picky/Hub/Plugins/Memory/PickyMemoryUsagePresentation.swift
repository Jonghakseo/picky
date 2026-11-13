//
//  PickyMemoryUsagePresentation.swift
//  Picky
//
//  Sentences about how a memory has been used, from the daemon's access
//  records. Pure, so the copy can be checked without a view.
//

import Foundation

enum PickyMemoryUsagePresentation {
    /// The measured facts behind an "unused" deletion that memory cleanup recommends, or nil for any other memory.
    /// Shown under the model's own reason, so the numbers do not depend on what the model wrote.
    static func unusedReason(for entry: PickyMemoryEntry) -> String? {
        guard let cleanup = entry.cleanup else { return nil }
        return L10n.t("hub.memory.unused.reason", cleanup.idleDays, cleanup.indexedSessions)
    }

    /// "Saved Nov 1 · Reads: 3, last Nov 9", from whatever is known. Nil when nothing is.
    static func usageLine(for entry: PickyMemoryEntry) -> String? {
        guard let usage = entry.usage else { return nil }
        var parts: [String] = []
        if let savedAt = usage.savedAt {
            parts.append(L10n.t(usage.savedAtApprox ? "hub.memory.usage.savedApprox" : "hub.memory.usage.saved", day(savedAt)))
        }
        if let lastRecalledAt = usage.lastRecalledAt, usage.recallCount > 0 {
            parts.append(L10n.t("hub.memory.usage.recalled", usage.recallCount, day(lastRecalledAt)))
        } else if let trackedSince = usage.trackedSince {
            // Reads before tracking began are unknown, so the sentence names the day counting started.
            parts.append(L10n.t("hub.memory.usage.neverRecalled", day(trackedSince)))
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    static func day(_ iso: String) -> String {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let date = parser.date(from: iso) ?? ISO8601DateFormatter().date(from: iso) else { return iso }
        return date.formatted(.dateTime.year().month(.abbreviated).day().locale(LocaleManager.nonisolatedEffectiveLocale))
    }
}
