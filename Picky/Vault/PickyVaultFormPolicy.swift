//
//  PickyVaultFormPolicy.swift
//  Picky
//
//  What the Add and Edit forms accept, checked before anything goes to the Host: the name, the hosts a token may go to (or the sites
//  a login belongs to), the header it is attached in, the optional method and path limits, and a login's username and password. The Host checks again and answers `vaultInvalid` or
//  `vaultNameTaken`; this is the part the user can fix on the spot, with a sentence that names the entry that is wrong.
//

import Foundation

/// Where in the request the token goes: the three shapes services use most, or the user's own header and prefix.
enum PickyVaultHeaderPreset: Hashable, CaseIterable, Sendable {
    case bearer, authorization, apiKey, custom

    /// The preset that describes `header` and `prefix`, or `custom` when none does.
    init(header: String, prefix: String) {
        self = Self.allCases.first { $0.header?.caseInsensitiveCompare(header) == .orderedSame && $0.prefix == prefix } ?? .custom
    }

    var header: String? {
        switch self {
        case .bearer, .authorization: "Authorization"
        case .apiKey: "X-API-Key"
        case .custom: nil
        }
    }

    var prefix: String? {
        switch self {
        case .bearer: "Bearer "
        case .authorization, .apiKey: ""
        case .custom: nil
        }
    }

    var title: String {
        guard let header, let prefix else { return L10n.t("vault.field.attach.custom") }
        return "\(header): \(prefix)\(L10n.t("vault.field.tokenPlaceholder"))"
    }
}

enum PickyVaultFormIssue: Error, Equatable, Sendable {
    case nameMissing
    case nameTooLong
    case tokenMissing
    case passwordMissing
    case usernameTooLong
    case noteTooLong
    /// The note holds the token or the password that is being added. Agents read the note, so the value must not be in it.
    case noteHoldsValue
    case hostsMissing
    case hostsTooMany
    case hostInvalid(String)
    /// A login's site must have a dot (`google.com`): a bare word like `com` would cover every site under it.
    case hostNeedsDot(String)
    case headerInvalid
    case prefixInvalid
    case pathInvalid(String)

    var message: String {
        switch self {
        case .nameMissing: L10n.t("vault.form.error.nameMissing")
        case .nameTooLong: L10n.t("vault.form.error.nameTooLong", Int64(PickyVaultFormPolicy.maxNameLength))
        case .tokenMissing: L10n.t("vault.form.error.tokenMissing")
        case .passwordMissing: L10n.t("vault.form.error.passwordMissing")
        case .usernameTooLong: L10n.t("vault.form.error.usernameTooLong", Int64(PickyVaultFormPolicy.maxUsernameLength))
        case .noteTooLong: L10n.t("vault.form.error.noteTooLong", Int64(PickyVaultFormPolicy.maxNoteLength))
        case .noteHoldsValue: L10n.t("vault.form.error.noteHoldsValue")
        case .hostsMissing: L10n.t("vault.form.error.hostsMissing")
        case .hostsTooMany: L10n.t("vault.form.error.hostsTooMany", Int64(PickyVaultFormPolicy.maxHosts))
        case .hostInvalid(let host): L10n.t("vault.form.error.hostInvalid", host)
        case .hostNeedsDot(let host): L10n.t("vault.form.error.hostNeedsDot", host)
        case .headerInvalid: L10n.t("vault.form.error.headerInvalid")
        case .prefixInvalid: L10n.t("vault.form.error.prefixInvalid")
        case .pathInvalid(let path): L10n.t("vault.form.error.pathInvalid", path)
        }
    }
}

/// Pure checks with no UI state, so the import (which runs off the main actor) applies the same rules.
nonisolated enum PickyVaultFormPolicy {
    static let maxNameLength = 80
    static let maxHosts = 10
    static let maxUsernameLength = 200
    /// The Host's limit (`VAULT_LIMITS.noteMax`), counted as it counts: Unicode scalars of the composed text.
    static let maxNoteLength = 200
    /// A value shorter than this is not looked for in the note: a few characters turn up in ordinary words.
    static let minValueLengthSearchedInNote = 6
    /// The methods the Host proxies (docs/vault-implementation.md 6), in the order the form lists them.
    static let allMethods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]

    static func name(_ text: String) -> Result<String, PickyVaultFormIssue> {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return .failure(.nameMissing) }
        if trimmed.count > maxNameLength { return .failure(.nameTooLong) }
        return .success(trimmed)
    }

    /// Reads the "send to" box: one host per line (commas and spaces also separate). Lowercases, drops repeats, and takes the host
    /// out of a pasted `https://` address. A scheme other than https, a port, a path, or a wildcard is not a host the Host accepts.
    static func hosts(_ text: String) -> Result<[String], PickyVaultFormIssue> {
        let candidates = text.split(whereSeparator: { $0.isNewline || $0 == "," || $0 == " " || $0 == "\t" }).map(String.init)
        var hosts: [String] = []
        for candidate in candidates {
            guard let host = hostName(from: candidate) else { return .failure(.hostInvalid(candidate)) }
            if !hosts.contains(host) { hosts.append(host) }
        }
        if hosts.isEmpty { return .failure(.hostsMissing) }
        if hosts.count > maxHosts { return .failure(.hostsTooMany) }
        return .success(hosts)
    }

    /// The "send to" box of a token, which may stay empty: a token tied to no destination can go to any host and into a command
    /// (docs/vault-implementation.md 14). What is written is read as `hosts` reads it.
    static func tokenHosts(_ text: String) -> Result<[String], PickyVaultFormIssue> {
        switch hosts(text) {
        case .failure(.hostsMissing): .success([])
        case let other: other
        }
    }

    /// The sites of a login: the same reading as `hosts`, and every one needs a dot. A login's site covers its subdomains too
    /// (`google.com` also covers `accounts.google.com`), so the first label alone (`com`) would cover far too much.
    static func loginHosts(_ text: String) -> Result<[String], PickyVaultFormIssue> {
        switch hosts(text) {
        case .failure(let issue): return .failure(issue)
        case .success(let hosts):
            if let bare = hosts.first(where: { !$0.contains(".") }) { return .failure(.hostNeedsDot(bare)) }
            return .success(hosts)
        }
    }

    /// The note box (when to use the item): kept as typed, apart from the space around it. Empty means no note.
    static func note(_ text: String) -> Result<String, PickyVaultFormIssue> {
        let trimmed = text.precomposedStringWithCanonicalMapping.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.unicodeScalars.count > maxNoteLength ? .failure(.noteTooLong) : .success(trimmed)
    }

    /// Whether the note carries the value being added. The note goes into agents' context, the one place a value must never be.
    static func note(_ note: String, holds value: String) -> Bool {
        let value = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return value.count >= minValueLengthSearchedInNote && note.contains(value)
    }

    /// The username box: kept as typed, apart from the space around it.
    static func username(_ text: String) -> Result<String, PickyVaultFormIssue> {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.count > maxUsernameLength ? .failure(.usernameTooLong) : .success(trimmed)
    }

    private static func hostName(from candidate: String) -> String? {
        var text = candidate.lowercased()
        if text.contains("://") {
            guard text.hasPrefix("https://"), let url = URL(string: text), url.port == nil, let host = url.host else { return nil }
            text = host
        }
        return isHostName(text) ? text : nil
    }

    /// Dot-separated labels of letters, digits, and inner hyphens. No wildcard, port, or path.
    static func isHostName(_ text: String) -> Bool {
        guard !text.isEmpty, text.count <= 253 else { return false }
        return text.split(separator: ".", omittingEmptySubsequences: false).allSatisfy { label in
            guard (1...63).contains(label.count), label.first != "-", label.last != "-" else { return false }
            return label.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
        }
    }

    /// A header name is an HTTP token: letters, digits, and a few marks.
    static func headerName(_ text: String) -> Result<String, PickyVaultFormIssue> {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let allowed = Set("!#$%&'*+-.^_`|~")
        guard !trimmed.isEmpty, trimmed.count <= 100,
              trimmed.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || allowed.contains($0)) }) else { return .failure(.headerInvalid) }
        return .success(trimmed)
    }

    /// What goes before the value ("Bearer "). May be empty; it cannot hold a line break.
    static func prefix(_ text: String) -> Result<String, PickyVaultFormIssue> {
        text.contains(where: \.isNewline) ? .failure(.prefixInvalid) : .success(text)
    }

    /// The path box: one prefix per line, each starting with a slash. Empty means every path.
    static func pathPrefixes(_ text: String) -> Result<[String]?, PickyVaultFormIssue> {
        let lines = text.split(whereSeparator: { $0.isNewline || $0 == "," || $0 == " " || $0 == "\t" }).map(String.init)
        var paths: [String] = []
        for line in lines {
            guard line.hasPrefix("/") else { return .failure(.pathInvalid(line)) }
            if !paths.contains(line) { paths.append(line) }
        }
        return .success(paths.isEmpty ? nil : paths)
    }

    /// The chosen methods in the form's order. None, or all of them, means no limit.
    static func methods(_ selected: Set<String>) -> [String]? {
        let ordered = allMethods.filter(selected.contains)
        return ordered.isEmpty || ordered.count == allMethods.count ? nil : ordered
    }
}

/// What the Add and Edit forms hold while the user types.
struct PickyVaultFormValues: Equatable, Sendable {
    /// What is being added or edited: an API token or a web login.
    var kind: PickyVaultKind = .token
    var name = ""
    var token = ""
    /// A login's username and password.
    var username = ""
    var password = ""
    var hostsText = ""
    var headerPreset: PickyVaultHeaderPreset = .bearer
    var customHeader = ""
    var customPrefix = ""
    var methods: Set<String> = []
    var pathsText = ""
    var subject: PickyVaultSubjectChoice = .both
    /// A new item starts at "notify, use after 5 seconds" (the Host's default too; docs/vault-implementation.md 4).
    var approval: PickyVaultApprovalChoice = .notify(seconds: 5)
    var enabled = true
    /// When to use the item, for agents to read.
    var noteText = ""

    init() {}

    /// The form of an existing item: the Edit dialog's starting point.
    init(item: PickyVaultItem) {
        kind = item.kind
        name = item.name
        username = item.target.username ?? ""
        hostsText = item.target.hosts.joined(separator: "\n")
        headerPreset = PickyVaultHeaderPreset(header: item.target.header, prefix: item.target.prefix)
        customHeader = item.target.header
        customPrefix = item.target.prefix
        methods = Set(item.target.methods ?? [])
        pathsText = (item.target.pathPrefixes ?? []).joined(separator: "\n")
        subject = PickyVaultSubjectChoice(subject: item.subject)
        approval = PickyVaultApprovalChoice(item: item)
        enabled = item.enabled
        noteText = item.note ?? ""
    }

    /// The header and prefix the form describes.
    private func attachment() -> Result<(header: String, prefix: String), PickyVaultFormIssue> {
        if let header = headerPreset.header, let prefix = headerPreset.prefix { return .success((header, prefix)) }
        switch (PickyVaultFormPolicy.headerName(customHeader), PickyVaultFormPolicy.prefix(customPrefix)) {
        case (.failure(let issue), _), (_, .failure(let issue)): return .failure(issue)
        case (.success(let header), .success(let prefix)): return .success((header, prefix))
        }
    }

    /// The target the form describes, or the first thing the user has to fix.
    func target() -> Result<PickyVaultTarget, PickyVaultFormIssue> {
        if kind == .login { return loginTarget() }
        let hosts: [String]
        switch PickyVaultFormPolicy.tokenHosts(hostsText) {
        case .failure(let issue): return .failure(issue)
        case .success(let value): hosts = value
        }
        let attach: (header: String, prefix: String)
        switch attachment() {
        case .failure(let issue): return .failure(issue)
        case .success(let value): attach = value
        }
        let paths: [String]?
        switch PickyVaultFormPolicy.pathPrefixes(pathsText) {
        case .failure(let issue): return .failure(issue)
        case .success(let value): paths = value
        }
        return .success(PickyVaultTarget(hosts: hosts, header: attach.header, prefix: attach.prefix, methods: PickyVaultFormPolicy.methods(methods), pathPrefixes: paths))
    }

    private func loginTarget() -> Result<PickyVaultTarget, PickyVaultFormIssue> {
        switch (PickyVaultFormPolicy.loginHosts(hostsText), PickyVaultFormPolicy.username(username)) {
        case (.failure(let issue), _), (_, .failure(let issue)): return .failure(issue)
        case (.success(let hosts), .success(let username)): return .success(PickyVaultTarget(hosts: hosts, username: username))
        }
    }

    /// The first thing to fix on the name, token or password, and target of a new item, or the item to add.
    func newItem() -> Result<PickyVaultNewItem, PickyVaultFormIssue> {
        let name: String
        switch PickyVaultFormPolicy.name(self.name) {
        case .failure(let issue): return .failure(issue)
        case .success(let value): name = value
        }
        if kind == .login {
            if password.isEmpty { return .failure(.passwordMissing) }
        } else if token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return .failure(.tokenMissing)
        }
        let target: PickyVaultTarget
        switch self.target() {
        case .failure(let issue): return .failure(issue)
        case .success(let value): target = value
        }
        let note: String
        switch PickyVaultFormPolicy.note(noteText) {
        case .failure(let issue): return .failure(issue)
        case .success(let value): note = value
        }
        if PickyVaultFormPolicy.note(note, holds: kind == .login ? password : token) { return .failure(.noteHoldsValue) }
        var item = PickyVaultNewItem(name: name, kind: kind, username: target.username, hosts: target.hosts, header: target.header, prefix: target.prefix, methods: target.methods, pathPrefixes: target.pathPrefixes)
        item.note = note.isEmpty ? nil : note
        item.subject = subject.subject
        item.enabled = enabled
        approval.applying(to: &item)
        return .success(item)
    }

    /// What changed in an existing item's name, target, and note, or the first thing to fix. Nothing changed is an empty patch.
    func patch(from item: PickyVaultItem) -> Result<PickyVaultItemPatch, PickyVaultFormIssue> {
        let name: String
        switch PickyVaultFormPolicy.name(self.name) {
        case .failure(let issue): return .failure(issue)
        case .success(let value): name = value
        }
        let target: PickyVaultTarget
        switch self.target() {
        case .failure(let issue): return .failure(issue)
        case .success(let value): target = value
        }
        let note: String
        switch PickyVaultFormPolicy.note(noteText) {
        case .failure(let issue): return .failure(issue)
        case .success(let value): note = value
        }
        var patch = PickyVaultItemPatch()
        if name != item.name { patch.name = name }
        if target != item.target { patch.target = target }
        // An empty text removes the note.
        if note != (item.note ?? "") { patch.note = note }
        return .success(patch)
    }
}

extension PickyVaultItemPatch {
    var isEmpty: Bool { self == PickyVaultItemPatch() }
}
