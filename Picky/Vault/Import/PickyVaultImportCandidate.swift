//
//  PickyVaultImportCandidate.swift
//  Picky
//
//  What a source of logins (Chrome's own store, or a file another password manager exported) hands to the import: one saved login
//  as it was written there, before anything decides whether Vault can keep it (docs/vault-implementation.md 11.2). The password is
//  in it, so it never prints: a description of a candidate (a failed test, a log line) names the site and leaves the password out.
//

import Foundation

nonisolated struct PickyVaultImportCandidate: Equatable, Sendable, CustomStringConvertible, CustomDebugStringConvertible {
    /// The address as saved (`https://accounts.google.com/signin`), or a bare host a file wrote without a scheme.
    var url: String
    var username: String
    var password: String
    /// The name the source gave the login (a file's `name` or `title` column). Nil when it has none.
    var name: String?
    /// How recent the source says the login was used: Chrome's `date_last_used`, or a file's row number. The newer of two
    /// candidates for the same site and username is the one kept.
    var recency: Int64 = 0

    var description: String { "login(url: \(url), username: \(username), password: <hidden>)" }
    var debugDescription: String { description }
}

/// Why a source gave no logins. The import shows a different explanation for each (docs/vault-implementation.md 11.2).
nonisolated enum PickyVaultImportFailure: Error, Equatable, Sendable {
    /// Chrome's data folder, or the chosen profile's, is not on this Mac.
    case chromeNotFound
    /// The user refused Chrome's key in the Keychain window (or the Keychain could not ask).
    case keychainDenied
    /// The Keychain has no `Chrome Safe Storage` key: Chrome never ran for this user, or keeps its key elsewhere.
    case keychainKeyMissing
    /// Chrome's `Login Data` file is missing, could not be copied, or is not a database this build can read.
    case databaseUnreadable
    /// The file has passwords, and none of them could be read: Chrome changed how it stores them, or the key is not the right one.
    case formatChanged
    /// The file the user chose is not a table of logins this build can read.
    case fileNotReadable
}

/// What reading Chrome's store gave.
nonisolated struct PickyVaultChromeReadResult: Equatable, Sendable {
    var candidates: [PickyVaultImportCandidate]
    /// Saved passwords that were not read: another storage version than `v10`, or a value that did not decrypt.
    var unreadable: Int
}
