//
//  PickyMeetingCopy.swift
//  Picky
//
//  Small value types the meeting HUD policies return instead of finished
//  strings. A policy names the catalog key and its arguments; the view turns
//  that into text. Tests can then check which copy a state picks without
//  depending on the catalog, which the merge step fills in after the units land.
//

import Foundation

/// One printf argument of a catalog entry.
enum PickyMeetingCopyArgument: Equatable {
    case string(String)
    case count(Int)

    fileprivate var cVarArg: CVarArg {
        switch self {
        case .string(let value): value as NSString
        case .count(let value): Int64(value)
        }
    }
}

/// A catalog key with the arguments it formats.
struct PickyMeetingCopy: Equatable {
    let key: String
    let arguments: [PickyMeetingCopyArgument]

    init(_ key: String, _ arguments: PickyMeetingCopyArgument...) {
        self.key = key
        self.arguments = arguments
    }

    var text: String {
        switch arguments.count {
        case 0: L10n.t(key)
        case 1: L10n.t(key, arguments[0].cVarArg)
        case 2: L10n.t(key, arguments[0].cVarArg, arguments[1].cVarArg)
        default: L10n.t(key, arguments[0].cVarArg, arguments[1].cVarArg, arguments[2].cVarArg)
        }
    }
}

enum PickyMeetingTimeFormat {
    /// "23:41", or "1:02:41" once a meeting passes an hour. Negative values read as zero.
    static func elapsed(_ interval: TimeInterval) -> String {
        let total = max(0, Int(interval.rounded(.down)))
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        let seconds = total % 60
        return hours > 0
            ? String(format: "%d:%02d:%02d", hours, minutes, seconds)
            : String(format: "%02d:%02d", minutes, seconds)
    }

    /// Wall-clock time in the app's language ("오후 1:05", "1:05 PM"), as the Hub writes the same meeting's times. The system
    /// locale would put Korean times into an English card on a Mac set to Korean.
    static func clock(_ date: Date) -> String {
        date.formatted(.dateTime.hour().minute().locale(LocaleManager.nonisolatedEffectiveLocale))
    }

    /// "11:00–11:42", or "11:00" while the end is unknown.
    static func range(from start: Date, to end: Date?) -> String {
        guard let end else { return clock(start) }
        return "\(clock(start))–\(clock(end))"
    }
}
