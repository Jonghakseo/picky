//
//  PickyL10nKey.swift
//  Picky
//
//  A catalog key that SwiftUI renders through `L10n` instead of
//  `LocalizedStringKey`.
//
//  `LocalizedHostingRoot` injects `\.locale`, so every `Text(LocalizedStringKey)`
//  asks Foundation for that key with an explicit localization. That lookup does
//  not use the bundle's string-table cache: each call parses the whole compiled
//  `Localizable.strings` (about 0.5 MB, 2-3 ms per call on an M-series Mac).
//  Entering Hub Settings resolved a few hundred labels this way and spent about
//  470 ms of a 1.17 s main-thread hang there (docs/perf-profiling.md, 2026-10
//  Hub settings entry). `L10n.t` reads the already-selected `.lproj` bundle,
//  whose table Foundation caches, so the same lookup costs microseconds.
//
//  Keep `key` the only stored property. A second stored field (a Bool flag for
//  already-localized copy) made a Debug build crash in `L10n.t` while reading
//  an optional literal argument; pass localized copy as `String` instead.
//
//  The type accepts only plain string literals. An interpolated literal does
//  not compile, which keeps formatted copy on `L10n.t(key, args...)`.
//

import SwiftUI

struct PickyL10nKey: Hashable, ExpressibleByStringLiteral {
    let key: String
    /// Fills the key's one `%@`, such as the user's name for the main agent.
    let argument: String?

    init(_ key: String, argument: String? = nil) {
        self.key = key
        self.argument = argument
    }
    init(stringLiteral value: String) {
        key = value
        argument = nil
    }

    var resolved: String { argument.map { L10n.t(key, $0) } ?? L10n.t(key) }
}

extension Text {
    /// Renders a catalog key with the same inline-markdown handling as
    /// `Text(LocalizedStringKey)`, without its uncached string-table lookup.
    init(l10n key: PickyL10nKey) {
        self.init(pickyLocalized: key.resolved)
    }

    /// Renders already-localized copy, interpreting inline markdown such as
    /// `code` spans the way a localized `Text` would.
    init(pickyLocalized value: String) {
        if PickyL10nMarkdown.mayContainMarkdown(value),
           let attributed = try? AttributedString(
               markdown: value,
               options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
           ) {
            self.init(attributed)
        } else {
            self.init(verbatim: value)
        }
    }
}

enum PickyL10nMarkdown {
    private static let markers: Set<Character> = ["*", "_", "`", "[", "~"]

    static func mayContainMarkdown(_ value: String) -> Bool {
        value.contains { markers.contains($0) }
    }
}
