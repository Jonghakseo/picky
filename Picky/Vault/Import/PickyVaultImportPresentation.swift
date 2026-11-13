//
//  PickyVaultImportPresentation.swift
//  Picky
//
//  The sentences of the import window, apart from its views: why a login cannot be kept, what a failed read means and what to do
//  next, and the label of the button that starts the import. None of them names a password.
//

import Foundation

enum PickyVaultImportPresentation {
    /// Why a login cannot be kept, as a row's reason.
    static func reason(_ reason: PickyVaultImportSkipReason) -> String {
        switch reason {
        case .emptyPassword: L10n.t("vault.import.skip.emptyPassword")
        case .passwordTooLong: L10n.t("vault.import.skip.passwordTooLong")
        case .notHTTPS: L10n.t("vault.import.skip.notHTTPS")
        case .invalidHost: L10n.t("vault.import.skip.invalidHost")
        case .usernameTooLong: L10n.t("vault.import.skip.usernameTooLong", Int64(PickyVaultFormPolicy.maxUsernameLength))
        case .usernameInvalid: L10n.t("vault.import.skip.usernameInvalid")
        }
    }

    /// What went wrong, and the next thing to try. A failed read imported nothing, and the text says so.
    static func failure(_ failure: PickyVaultImportFailure) -> (title: String, detail: String) {
        switch failure {
        case .chromeNotFound: (L10n.t("vault.import.failure.chromeNotFound"), L10n.t("vault.import.failure.chromeNotFound.detail"))
        case .keychainDenied: (L10n.t("vault.import.failure.keychainDenied"), L10n.t("vault.import.failure.keychainDenied.detail"))
        case .keychainKeyMissing: (L10n.t("vault.import.failure.keychainKeyMissing"), L10n.t("vault.import.failure.keychainKeyMissing.detail"))
        case .databaseUnreadable: (L10n.t("vault.import.failure.databaseUnreadable"), L10n.t("vault.import.failure.databaseUnreadable.detail"))
        case .formatChanged: (L10n.t("vault.import.failure.formatChanged"), L10n.t("vault.import.failure.formatChanged.detail"))
        case .fileNotReadable: (L10n.t("vault.import.failure.fileNotReadable"), L10n.t("vault.import.failure.fileNotReadable.detail"))
        }
    }

    /// Whether trying the same read again can help. A file that cannot be read, and a folder that is not there, need another route.
    static func offersRetry(after failure: PickyVaultImportFailure) -> Bool {
        switch failure {
        case .keychainDenied, .databaseUnreadable, .formatChanged: true
        case .chromeNotFound, .keychainKeyMissing, .fileNotReadable: false
        }
    }

    /// The button that starts the import names everything it will do: the new logins, the password updates, or both.
    static func confirmTitle(for plan: PickyVaultImportPlan) -> String {
        if !plan.new.isEmpty, !plan.updates.isEmpty {
            return L10n.t("vault.import.confirm.newAndUpdates", Int64(plan.new.count), Int64(plan.updates.count))
        }
        if !plan.new.isEmpty { return L10n.t("vault.import.confirm.new", Int64(plan.new.count)) }
        if !plan.updates.isEmpty { return L10n.t("vault.import.confirm.updates", Int64(plan.updates.count)) }
        return L10n.t("vault.import.confirm.empty")
    }

    /// A profile as the picker and the summary name it: its name, and the account it is signed in to.
    static func profileTitle(_ profile: PickyChromeProfile) -> String {
        guard let email = profile.email else { return profile.name }
        return "\(profile.name) (\(email))"
    }

    /// The headline of a finished import.
    static func finishedTitle(_ outcome: PickyVaultImportOutcome) -> String {
        if outcome.created > 0 { return L10n.t("vault.import.done.created", Int64(outcome.created)) }
        if outcome.updated > 0 { return L10n.t("vault.import.done.updated", Int64(outcome.updated)) }
        return L10n.t("vault.import.done.none")
    }
}
