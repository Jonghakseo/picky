//
//  PickyVaultImportPlan.swift
//  Picky
//
//  What an import does with the logins a source gave, decided before anything is written (docs/vault-implementation.md 11.3): a new
//  login becomes an item (off, with its password in the Keychain), a login Vault already keeps under the same site and username has
//  its password replaced when the source's differs, and the rest is left alone or cannot be kept, with the reason. A pure function
//  of the candidates, the items the Host listed, and one question about the Keychain ("is this the password you hold?"), so the
//  rules are the same whatever the source. The plan holds passwords (a new login's, an update's); nothing it shows to a person does.
//

import Foundation

nonisolated enum PickyVaultImportSkipReason: String, Error, Equatable, Sendable, CaseIterable {
    case emptyPassword
    case passwordTooLong
    /// `http`, `android://`, or any other scheme: the fill only types into an `https` page.
    case notHTTPS
    /// A bare name, an address, a port, or user information where a site's name belongs.
    case invalidHost
    case usernameTooLong
    case usernameInvalid
}

nonisolated struct PickyVaultImportPlan: Equatable, Sendable {
    /// A login that becomes a new item.
    struct NewLogin: Equatable, Sendable, CustomStringConvertible {
        var name: String
        var host: String
        var username: String
        var password: String
        var description: String { "new(\(name), \(host), \(username), password: <hidden>)" }
    }

    /// A login Vault keeps already, whose password the source changed.
    struct Update: Equatable, Sendable, CustomStringConvertible {
        var itemID: String
        var name: String
        var host: String
        var username: String
        var password: String
        var description: String { "update(\(itemID), \(host), \(username), password: <hidden>)" }
    }

    /// A login that cannot be kept, as a person names it: its site and username, never its password.
    struct Skipped: Equatable, Sendable {
        /// The site as written in the source (the address, or the host when that is all there was).
        var site: String
        var username: String
        var reason: PickyVaultImportSkipReason
    }

    /// A login Vault keeps already with this very password.
    struct Unchanged: Equatable, Sendable {
        var name: String
        var host: String
        var username: String
    }

    var new: [NewLogin] = []
    var updates: [Update] = []
    var unchanged: [Unchanged] = []
    var skipped: [Skipped] = []
    /// Logins that shared a site and a username with a newer one of the same source, or met a kept item another line met; only one is used.
    var merged = 0
    /// How many logins the source gave.
    var read = 0

    var isEmpty: Bool { new.isEmpty && updates.isEmpty }

    static let maxPasswordLength = 16_384

    /// `passwordMatches(item, password)`: whether the Keychain holds `password` for `item`, answered from the kept passwords read once
    /// before the plan (`PickyVaultStore.importPlan`). The plan is built off the main actor and carries no value out of it.
    static func make(
        candidates: [PickyVaultImportCandidate],
        existing: [PickyVaultItem],
        passwordMatches: (PickyVaultItem, String) -> Bool
    ) -> PickyVaultImportPlan {
        var plan = PickyVaultImportPlan()
        plan.read = candidates.count

        struct Valid {
            var host: String
            var username: String
            var password: String
            var name: String?
            var recency: Int64
        }
        var winners: [Valid] = []
        var positions: [String: Int] = [:]
        for candidate in candidates {
            switch validated(candidate) {
            case .failure(let reason):
                plan.skipped.append(Skipped(site: candidate.url, username: candidate.username, reason: reason))
            case .success(let host):
                let valid = Valid(host: host, username: candidate.username, password: candidate.password, name: candidate.name, recency: candidate.recency)
                let key = "\(host)\n\(candidate.username)"
                if let position = positions[key] {
                    plan.merged += 1
                    // The most recent use wins; at a tie the later one in the source.
                    if valid.recency >= winners[position].recency { winners[position] = valid }
                } else {
                    positions[key] = winners.count
                    winners.append(valid)
                }
            }
        }

        var takenNames = Set(existing.map { PickyVaultImportNaming.key($0.name) })
        // The logins Vault keeps, by site and username: a login of several sites is found under each.
        var keptLogins: [String: PickyVaultItem] = [:]
        for item in existing where item.kind == .login {
            for host in item.target.hosts where keptLogins["\(host)\n\(item.target.username ?? "")"] == nil {
                keptLogins["\(host)\n\(item.target.username ?? "")"] = item
            }
        }
        // Lines that meet one kept item (a login of several sites is found under each) are one entry, placed where the first met it.
        var keptItems: [PickyVaultItem] = []
        var linesOfKept: [String: [Valid]] = [:]
        for login in winners {
            if let item = keptLogins["\(login.host)\n\(login.username)"] {
                if linesOfKept[item.id] == nil { keptItems.append(item) }
                linesOfKept[item.id, default: []].append(login)
                continue
            }
            let name = PickyVaultImportNaming.name(for: login.name, host: login.host, username: login.username, taken: takenNames)
            takenNames.insert(PickyVaultImportNaming.key(name))
            plan.new.append(NewLogin(name: name, host: login.host, username: login.username, password: login.password))
        }
        for item in keptItems {
            let lines = linesOfKept[item.id, default: []]
            plan.merged += lines.count - 1
            // A line that is the password Vault holds leaves the item alone; otherwise the most recent line, at a tie the later one.
            if let held = lines.first(where: { passwordMatches(item, $0.password) }) {
                plan.unchanged.append(Unchanged(name: item.name, host: held.host, username: held.username))
            } else {
                var latest = lines[0]
                for line in lines.dropFirst() where line.recency >= latest.recency { latest = line }
                plan.updates.append(Update(itemID: item.id, name: item.name, host: latest.host, username: latest.username, password: latest.password))
            }
        }
        return plan
    }

    /// The site's host when Vault can keep the login, otherwise why not.
    private static func validated(_ candidate: PickyVaultImportCandidate) -> Result<String, PickyVaultImportSkipReason> {
        if candidate.password.isEmpty { return .failure(.emptyPassword) }
        if candidate.password.count > maxPasswordLength { return .failure(.passwordTooLong) }
        let host: String
        switch PickyVaultImportHost.host(of: candidate.url) {
        case .failure(let reason): return .failure(reason)
        case .success(let value): host = value
        }
        if candidate.username.count > PickyVaultFormPolicy.maxUsernameLength { return .failure(.usernameTooLong) }
        if candidate.username.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F }) { return .failure(.usernameInvalid) }
        return .success(host)
    }
}

/// The host of a saved address, by the rules the Host applies to a login's site (`normalizeVaultHost`, and its "needs a dot").
nonisolated enum PickyVaultImportHost {
    static func host(of address: String) -> Result<String, PickyVaultImportSkipReason> {
        var text = address.trimmingCharacters(in: .whitespacesAndNewlines)
        if let range = text.range(of: "://") {
            guard text[..<range.lowerBound].lowercased() == "https" else { return .failure(.notHTTPS) }
            text = String(text[range.upperBound...])
        }
        // A file from another manager may write the bare host; it is read as the https site.
        let authority = text.prefix { !"/?#".contains($0) }
        // User information, a port, a bracketed address, and the characters the Host refuses are not a plain site.
        if authority.contains(where: { "@:[]%\\* \t".contains($0) }) { return .failure(.invalidHost) }
        var host = authority.lowercased()
        if host.hasSuffix(".") { host.removeLast() }
        guard PickyVaultFormPolicy.isHostName(host), host.contains(".") else { return .failure(.invalidHost) }
        // `192.168.0.1` passes as a DNS name; no top-level domain is all digits.
        if let last = host.split(separator: ".").last, last.allSatisfy(\.isNumber) { return .failure(.invalidHost) }
        return .success(host)
    }
}

/// The names of new items (docs/vault-implementation.md 11.3 and 4): the source's name or the host; when taken, `host (username)`;
/// when that is taken too, or there is no username, a number after it. At most 80 characters.
nonisolated enum PickyVaultImportNaming {
    /// The key a name is unique under: the Host's `vaultNameKey` (NFC, trimmed, lower case).
    static func key(_ name: String) -> String {
        name.precomposedStringWithCanonicalMapping.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    static func name(for sourceName: String?, host: String, username: String, taken: Set<String>) -> String {
        let base = normalized(sourceName.flatMap { $0.isEmpty ? nil : $0 } ?? host)
        if !taken.contains(key(base)) { return base }
        let withUser = username.isEmpty ? base : normalized("\(host) (\(username))")
        if !taken.contains(key(withUser)) { return withUser }
        var number = 2
        while true {
            let suffix = " \(number)"
            let candidate = fit(withUser, reserving: suffix.count) + suffix
            if !taken.contains(key(candidate)) { return candidate }
            number += 1
        }
    }

    private static func normalized(_ text: String) -> String {
        let trimmed = text.precomposedStringWithCanonicalMapping.trimmingCharacters(in: .whitespacesAndNewlines)
        return fit(trimmed, reserving: 0)
    }

    private static func fit(_ text: String, reserving reserved: Int) -> String {
        let limit = PickyVaultFormPolicy.maxNameLength - reserved
        return text.count <= limit ? text : String(text.prefix(limit)).trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
