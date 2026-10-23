//
//  PickyRenameFailureText.swift
//  Picky
//

import Foundation

/// What the HUD says when a Pickle rename fails.
enum PickyRenameFailureText {
    /// The CLI-facing messages stay in English on the wire. What the HUD shows
    /// has to be localized, so the recoverable cases are mapped here and
    /// anything else keeps the underlying detail.
    static func message(for error: Error) -> String {
        switch error as? PickyCliSessionError {
        case .invalidPickleTitle: L10n.t("hud.rename.error.invalidName")
        case .renameOwnerUnavailable: L10n.t("hud.rename.error.ownerUnavailable")
        case .renameOutcomeUnconfirmed: L10n.t("hud.rename.error.unconfirmed")
        default: L10n.t("hud.rename.error.failed", error.localizedDescription)
        }
    }

    /// The cause line of the rename toast; the title already says the rename failed.
    static func reason(for error: Error) -> String {
        switch error as? PickyCliSessionError {
        case .invalidPickleTitle, .renameOwnerUnavailable, .renameOutcomeUnconfirmed:
            message(for: error)
        default:
            error.localizedDescription
        }
    }
}
