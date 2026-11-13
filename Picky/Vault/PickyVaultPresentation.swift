//
//  PickyVaultPresentation.swift
//  Picky
//
//  What Vault shows, decided in one place and apart from any view: the "before use" choices and the three numbers behind
//  them, the list's tabs and search, how a use reads in the log, and the sentence for each way a command can fail. The Hub page,
//  its dialogs, and the corner card read these, so a label never differs between them.
//

import Foundation

// MARK: - Durations

enum PickyVaultDuration {
    /// "30 seconds", "1 minute": whole minutes read as minutes.
    static func text(_ seconds: Int) -> String {
        if seconds >= 60, seconds % 60 == 0 { return L10n.t("vault.duration.minutes", Int64(seconds / 60)) }
        return L10n.t("vault.duration.seconds", Int64(seconds))
    }
}

// MARK: - Before use

/// The one menu that sets how an item is approved: the Host's `approval`, `notifySeconds`, and `askTimeoutSeconds`
/// (docs/vault-implementation.md 4) in the four ways a person puts them.
enum PickyVaultApprovalChoice: Hashable, Sendable {
    /// Use it without asking.
    case direct
    /// Tell the user in a corner card and use it when `seconds` pass without a cancel.
    case notify(seconds: Int)
    /// Ask and wait for the answer without a limit.
    case ask
    /// Ask, and deny when `seconds` pass without an answer.
    case askThenDeny(seconds: Int)

    static let notifySecondsOptions = [3, 5, 10]
    static let denySecondsOptions = [30, 60, 300]
    /// The Host's own limits (docs/vault-implementation.md 4).
    static let notifySecondsRange = 1...60
    static let askTimeoutSecondsRange = 10...600

    /// An item whose approval this build does not know is shown as the most careful choice, "ask".
    init(item: PickyVaultItem) {
        switch item.approval {
        case .direct: self = .direct
        case .notify: self = .notify(seconds: item.notifySeconds)
        case .ask, .unknown: self = item.askTimeoutSeconds.map { .askThenDeny(seconds: $0) } ?? .ask
        }
    }

    /// The change that makes an item behave as this choice. Choosing "direct" leaves the seconds alone: they only count under the
    /// other two approvals.
    var patch: PickyVaultItemPatch {
        switch self {
        case .direct: PickyVaultItemPatch(approval: .direct)
        case .notify(let seconds): PickyVaultItemPatch(approval: .notify, notifySeconds: seconds)
        case .ask: PickyVaultItemPatch(approval: .ask, askTimeout: .clear)
        case .askThenDeny(let seconds): PickyVaultItemPatch(approval: .ask, askTimeout: .seconds(seconds))
        }
    }

    /// The choice as the Add dialog sends it, for a new item.
    func applying(to item: inout PickyVaultNewItem) {
        switch self {
        case .direct:
            item.approval = .direct
        case .notify(let seconds):
            item.approval = .notify
            item.notifySeconds = seconds
        case .ask:
            item.approval = .ask
            item.askTimeoutSeconds = nil
        case .askThenDeny(let seconds):
            item.approval = .ask
            item.askTimeoutSeconds = seconds
        }
    }

    var title: String {
        switch self {
        case .direct: L10n.t("vault.approval.direct")
        case .notify(let seconds): L10n.t("vault.approval.notify", PickyVaultDuration.text(seconds))
        case .ask: L10n.t("vault.approval.ask")
        case .askThenDeny(let seconds): L10n.t("vault.approval.askThenDeny", PickyVaultDuration.text(seconds))
        }
    }

    /// The menu's entries for `item`: the standard ones, plus the item's own number when it set one the menu does not offer.
    static func options(for item: PickyVaultItem?) -> [PickyVaultApprovalChoice] {
        let current = item.map(PickyVaultApprovalChoice.init(item:))
        var notify = notifySecondsOptions
        var deny = denySecondsOptions
        if case .notify(let seconds)? = current, !notify.contains(seconds) { notify = (notify + [seconds]).sorted() }
        if case .askThenDeny(let seconds)? = current, !deny.contains(seconds) { deny = (deny + [seconds]).sorted() }
        return [.direct] + notify.map { .notify(seconds: $0) } + [.ask] + deny.map { .askThenDeny(seconds: $0) }
    }

    @MainActor
    static func menuOptions(for item: PickyVaultItem?) -> [PickyNativeMenuOption<PickyVaultApprovalChoice>] {
        options(for: item).map { PickyNativeMenuOption(value: $0, title: $0.title) }
    }
}

/// Who may use an item, as the menu and the segmented control name it. The permission scopes use the main agent's fixed role name,
/// like the MCP server scope: the user's own name for the main agent is not a scope.
enum PickyVaultSubjectChoice: Hashable, CaseIterable, Sendable {
    case main, pickle, both

    init(subject: PickyVaultSubject) {
        switch subject {
        case .main: self = .main
        case .pickle: self = .pickle
        case .both, .unknown: self = .both
        }
    }

    var subject: PickyVaultSubject {
        switch self {
        case .main: .main
        case .pickle: .pickle
        case .both: .both
        }
    }

    var title: String {
        switch self {
        case .main: L10n.t("vault.subject.main")
        case .pickle: L10n.t("vault.subject.pickle")
        case .both: L10n.t("vault.subject.both")
        }
    }

    @MainActor
    static var menuOptions: [PickyNativeMenuOption<PickyVaultSubjectChoice>] {
        allCases.map { PickyNativeMenuOption(value: $0, title: $0.title) }
    }
}

// MARK: - List

enum PickyVaultTab: Hashable, CaseIterable, Sendable {
    case all, enabled, disabled

    func contains(_ item: PickyVaultItem) -> Bool {
        switch self {
        case .all: true
        case .enabled: item.enabled
        case .disabled: !item.enabled
        }
    }
}

enum PickyVaultListPresentation {
    static func count(_ tab: PickyVaultTab, in items: [PickyVaultItem]) -> Int { items.filter(tab.contains).count }

    /// The items in a tab that match the search. The search reads the name and the hosts, ignoring case.
    static func items(_ items: [PickyVaultItem], tab: PickyVaultTab, query: String) -> [PickyVaultItem] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return items.filter { item in
            guard tab.contains(item) else { return false }
            guard !needle.isEmpty else { return true }
            return item.name.localizedCaseInsensitiveContains(needle) || item.target.hosts.contains { $0.localizedCaseInsensitiveContains(needle) }
        }
    }

    /// "sentry.io", or "sentry.io and 2 more" when the token may go to several hosts.
    static func hostsText(_ target: PickyVaultTarget) -> String {
        guard let first = target.hosts.first else { return "" }
        let more = target.hosts.count - 1
        return more > 0 ? L10n.t("vault.row.hosts.more", first, Int64(more)) : first
    }

    /// The row's second line: where the token goes, and when it was last used.
    static func subtitle(_ item: PickyVaultItem, now: Date = Date()) -> String {
        let hosts = hostsText(item.target)
        guard let lastUsed = item.lastUsedAt else { return hosts }
        return "\(hosts) · \(L10n.t("vault.row.lastUsed", relative(lastUsed, now: now)))"
    }

    static func relative(_ date: Date, now: Date) -> String {
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = LocaleManager.nonisolatedEffectiveLocale
        formatter.dateTimeStyle = .named
        formatter.unitsStyle = .full
        return formatter.localizedString(for: date, relativeTo: now)
    }

    /// "Authorization: Bearer <token>": where the value goes in the request.
    static func attachText(_ target: PickyVaultTarget) -> String {
        "\(target.header): \(target.prefix)\(L10n.t("vault.field.tokenPlaceholder"))"
    }

    /// "GET, POST · /api/0/*", or "Every method · every path" when the item sets neither limit.
    static func allowedRequestsText(_ target: PickyVaultTarget) -> String {
        let methods = target.methods.flatMap { $0.isEmpty ? nil : $0.joined(separator: ", ") } ?? L10n.t("vault.detail.requests.anyMethod")
        let paths = target.pathPrefixes.flatMap { $0.isEmpty ? nil : $0.map { "\($0)*" }.joined(separator: ", ") } ?? L10n.t("vault.detail.requests.anyPath")
        return "\(methods) · \(paths)"
    }
}

// MARK: - Who asked

enum PickyVaultRequesterText {
    /// The requester as a sentence names it: "Picky", "'Release prep' Pickle", or "A Pickle" for one without a title.
    static func name(_ requester: PickyVaultRequester) -> String {
        let label = requester.label?.trimmingCharacters(in: .whitespacesAndNewlines)
        switch requester.kind {
        case .main, .unknown:
            return label.flatMap { $0.isEmpty ? nil : $0 } ?? PickyMainAgentNamePolicy.defaultName
        case .pickle:
            return label.flatMap { $0.isEmpty ? nil : L10n.t("vault.requester.pickle.named", $0) } ?? L10n.t("vault.requester.pickle")
        }
    }
}

// MARK: - Use log

struct PickyVaultUseRowPresentation: Equatable, Sendable {
    enum Tone: Equatable, Sendable { case success, neutral, warning }

    let id: Int
    let who: String
    let what: String
    let result: String
    let tone: Tone
    let at: Date
}

enum PickyVaultUsePresentation {
    /// One line of the use log in words a person reads. A refusal says which rule stopped the use; a value is never part of a use.
    static func row(_ use: PickyVaultUse) -> PickyVaultUseRowPresentation {
        let result: String
        let tone: PickyVaultUseRowPresentation.Tone
        var note: String?
        switch use.outcome {
        case .used:
            result = L10n.t("vault.use.result.used")
            tone = .success
            note = approvalNote(use.approval)
        case .denied:
            result = L10n.t("vault.use.result.denied")
            tone = .neutral
            note = L10n.t("vault.use.note.denied")
        case .timeout:
            result = L10n.t("vault.use.result.denied")
            tone = .neutral
            note = L10n.t("vault.use.note.timeout")
        case .cancelled:
            result = L10n.t("vault.use.result.cancelled")
            tone = .neutral
            note = L10n.t("vault.use.note.cancelled")
        case .refused:
            result = L10n.t("vault.use.result.refused")
            tone = .warning
            note = refusalNote(code: use.detail)
        case .failed:
            result = L10n.t("vault.use.result.failed")
            tone = .warning
            note = refusalNote(code: use.detail) ?? L10n.t("vault.use.note.failed")
        case .unknown:
            result = L10n.t("vault.use.result.unknown")
            tone = .neutral
        }
        let what = note.map { "\(use.target) · \($0)" } ?? use.target
        return PickyVaultUseRowPresentation(id: use.id, who: PickyVaultRequesterText.name(use.requester), what: what, result: result, tone: tone, at: use.at)
    }

    /// "Today 3:48 PM": the day in words when it is today or yesterday, the date otherwise.
    static func timeText(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = LocaleManager.nonisolatedEffectiveLocale
        formatter.doesRelativeDateFormatting = true
        formatter.dateStyle = .short
        formatter.timeStyle = .short
        return formatter.string(from: date)
    }

    private static func approvalNote(_ approval: PickyVaultUseApproval) -> String? {
        switch approval {
        case .direct: L10n.t("vault.use.approval.direct")
        case .grant: L10n.t("vault.use.approval.grant")
        case .asked: L10n.t("vault.use.approval.asked")
        case .notified: L10n.t("vault.use.approval.notified")
        case .unknown: nil
        }
    }

    /// The Host's error codes (docs/vault-implementation.md 7.2) as the reason a rule stopped a use. Nil when the Host gave none.
    private static func refusalNote(code: String?) -> String? {
        guard let code, !code.isEmpty else { return nil }
        switch code {
        case "vaultItemUnavailable": return L10n.t("vault.use.refused.itemUnavailable")
        case "vaultTargetNotAllowed": return L10n.t("vault.use.refused.targetNotAllowed")
        case "vaultNeedsUser": return L10n.t("vault.use.refused.needsUser")
        case "vaultApprovalExpired": return L10n.t("vault.use.refused.approvalExpired")
        case "vaultChanged": return L10n.t("vault.use.refused.changed")
        case "vaultAppUnavailable": return L10n.t("vault.use.refused.appUnavailable")
        case "vaultValueMissing": return L10n.t("vault.use.refused.valueMissing")
        case "vaultRequestFailed": return L10n.t("vault.use.refused.requestFailed")
        default: return L10n.t("vault.use.refused.other")
        }
    }
}

// MARK: - Failures

enum PickyVaultErrorText {
    /// The sentence for a command that did not go through: what failed and what the user can do next.
    static func message(for error: Error) -> String {
        guard let error = error as? PickyVaultStoreError else { return L10n.t("vault.error.generic") }
        switch error {
        case .refused(let code, _):
            switch code {
            case PickyVaultErrorCode.nameTaken: return L10n.t("vault.error.nameTaken")
            case PickyVaultErrorCode.notFound: return L10n.t("vault.error.notFound")
            case PickyVaultErrorCode.invalid: return L10n.t("vault.error.invalid")
            case PickyVaultErrorCode.writeFailed: return L10n.t("vault.error.writeFailed")
            default: return L10n.t("vault.error.generic")
            }
        case .notSent, .disconnected: return L10n.t("vault.error.disconnected")
        case .timedOut: return L10n.t("vault.error.timedOut")
        case .malformedResult: return L10n.t("vault.error.generic")
        case .emptyValue: return L10n.t("vault.error.emptyValue")
        case .keychain: return L10n.t("vault.error.keychain")
        }
    }
}
