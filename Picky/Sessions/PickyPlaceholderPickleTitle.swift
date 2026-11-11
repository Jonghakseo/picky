//
//  PickyPlaceholderPickleTitle.swift
//  Picky
//
//  The title of a Pickle nobody has named yet, in the language of this screen.
//

import Foundation

/// The daemon names a Pickle nobody has named yet "New Pickle" or "New Pickle · <folder>".
/// It stores that in English because it does not know the language of the screen that will
/// show it (the Mac app and each phone choose their own). The stored title is left alone;
/// `PickySessionMetadata.shownTitle` swaps the leading word for the app's translation, and
/// the dock, the conversation header, and the session model all read that.
///
/// `contracts/pickle-placeholder-title/cases.json` keeps this in step with the daemon
/// (`agentd/src/domain/pickle-placeholder-title.ts`) and the phone.
enum PickyPlaceholderPickleTitle {
    private static let storedWord = "New Pickle"
    private static let separator = " · "

    /// - Parameter titleOrigin: `"user"` for a name the user typed, which is shown as typed
    ///   even when it happens to read like the placeholder.
    static func shown(_ title: String, titleOrigin: String?, word: String = L10n.t("pickle.placeholderTitle")) -> String {
        guard titleOrigin != "user" else { return title }
        if title == storedWord { return word }
        let prefix = storedWord + separator
        guard title.hasPrefix(prefix) else { return title }
        return word + separator + title.dropFirst(prefix.count)
    }
}
