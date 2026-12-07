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

    /// A login's OTP is approved by its own three numbers, the same choices as the password's.
    init(otp: PickyVaultOtpSettings) {
        switch otp.approval {
        case .direct: self = .direct
        case .notify: self = .notify(seconds: otp.notifySeconds)
        case .ask, .unknown: self = otp.askTimeoutSeconds.map { .askThenDeny(seconds: $0) } ?? .ask
        }
    }

    /// The change that makes a login's OTP behave as this choice (the OTP's counterpart of `patch`).
    var otpPatch: PickyVaultItemPatch {
        switch self {
        case .direct: PickyVaultItemPatch(otp: .set(PickyVaultOtpPatch(approval: .direct)))
        case .notify(let seconds): PickyVaultItemPatch(otp: .set(PickyVaultOtpPatch(approval: .notify, notifySeconds: seconds)))
        case .ask: PickyVaultItemPatch(otp: .set(PickyVaultOtpPatch(approval: .ask, askTimeout: .clear)))
        case .askThenDeny(let seconds): PickyVaultItemPatch(otp: .set(PickyVaultOtpPatch(approval: .ask, askTimeout: .seconds(seconds))))
        }
    }

    /// The menu's entries for `item`: the standard ones, plus the item's own number when it set one the menu does not offer.
    static func options(for item: PickyVaultItem?) -> [PickyVaultApprovalChoice] {
        options(current: item.map { PickyVaultApprovalChoice(item: $0) })
    }

    /// The menu's entries for a login's OTP.
    static func options(forOtp otp: PickyVaultOtpSettings?) -> [PickyVaultApprovalChoice] {
        options(current: otp.map { PickyVaultApprovalChoice(otp: $0) })
    }

    private static func options(current: PickyVaultApprovalChoice?) -> [PickyVaultApprovalChoice] {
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

    @MainActor
    static func menuOptions(forOtp otp: PickyVaultOtpSettings?) -> [PickyNativeMenuOption<PickyVaultApprovalChoice>] {
        options(forOtp: otp).map { PickyNativeMenuOption(value: $0, title: $0.title) }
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

    /// The items in a tab that match the search. The search reads the name, the hosts, and a login's username, ignoring case.
    static func items(_ items: [PickyVaultItem], tab: PickyVaultTab, query: String) -> [PickyVaultItem] {
        let needle = trimmed(query)
        return items.filter { matches($0, tab: tab, needle: needle) }
    }

    /// Whether one item is in the tab and matches the search.
    static func matches(_ item: PickyVaultItem, tab: PickyVaultTab, query: String) -> Bool {
        matches(item, tab: tab, needle: trimmed(query))
    }

    private static func trimmed(_ query: String) -> String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    private static func matches(_ item: PickyVaultItem, tab: PickyVaultTab, needle: String) -> Bool {
        guard tab.contains(item) else { return false }
        guard !needle.isEmpty else { return true }
        return item.name.localizedCaseInsensitiveContains(needle)
            || item.target.hosts.contains { $0.localizedCaseInsensitiveContains(needle) }
            || (item.target.username?.localizedCaseInsensitiveContains(needle) ?? false)
    }

    /// "sentry.io", or "sentry.io and 2 more" when the token may go to several hosts. A token tied to no destination says so.
    static func hostsText(_ target: PickyVaultTarget) -> String {
        guard let first = target.hosts.first else { return L10n.t("vault.row.hosts.any") }
        let more = target.hosts.count - 1
        return more > 0 ? L10n.t("vault.row.hosts.more", first, Int64(more)) : first
    }

    /// What the warning glyph beside an item's name says when this Mac lacks part of it: the value first (without it nothing works),
    /// otherwise only the OTP key. Nil when the Mac holds everything.
    static func missingNote(valueMissing: Bool, otpMissing: Bool) -> String? {
        if valueMissing { return L10n.t("vault.row.missingValue") }
        if otpMissing { return L10n.t("vault.row.missingOtp") }
        return nil
    }

    /// The row's second line: where the token goes (a login's site and username), and when it was last used.
    static func subtitle(_ item: PickyVaultItem, now: Date = Date()) -> String {
        var parts = [hostsText(item.target)]
        if item.kind == .login, let username = item.target.username, !username.isEmpty { parts.append(username) }
        if let lastUsed = item.lastUsedAt { parts.append(L10n.t("vault.row.lastUsed", relative(lastUsed, now: now))) }
        return parts.joined(separator: " · ")
    }

    static func relative(_ date: Date, now: Date) -> String {
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = LocaleManager.nonisolatedEffectiveLocale
        formatter.dateTimeStyle = .named
        formatter.unitsStyle = .full
        return formatter.localizedString(for: date, relativeTo: now)
    }

    /// The detail's "send to" row: the hosts, or that the token is tied to none and what that allows.
    static func destinationText(_ target: PickyVaultTarget) -> String {
        target.hosts.isEmpty ? L10n.t("vault.detail.hosts.any") : target.hosts.joined(separator: ", ")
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
    /// The requester as a sentence names it: "Picky", "Picky's 'Price check' Task", "'Release prep' Pickle", or "A Pickle" for one
    /// without a title.
    static func name(_ requester: PickyVaultRequester) -> String {
        let label = requester.label?.trimmingCharacters(in: .whitespacesAndNewlines)
        switch requester.kind {
        case .main, .unknown:
            let main = label.flatMap { $0.isEmpty ? nil : $0 } ?? PickyMainAgentNamePolicy.defaultName
            return requester.taskTitle.map { L10n.t("vault.requester.task.named", main, $0) } ?? main
        case .pickle:
            return label.flatMap { $0.isEmpty ? nil : L10n.t("vault.requester.pickle.named", $0) } ?? L10n.t("vault.requester.pickle")
        }
    }
}

// MARK: - Remembered permissions

enum PickyVaultGrantText {
    /// Which secret a remembered permission covers, when it is the OTP's ("OTP"); the password's and the token's are the item's own.
    static func secretLabel(_ grant: PickyVaultGrant, in item: PickyVaultItem) -> String? {
        guard item.kind == .login else { return nil }
        return grant.secret == .otp ? L10n.t("vault.grants.secret.otp") : L10n.t("vault.grants.secret.password")
    }
}

// MARK: - Use log

enum PickyVaultSecretText {
    /// What a login use types, as the Host listed it: "password", "password and OTP code", "OTP code", or "username" when the page
    /// takes no secret.
    static func typed(_ secrets: [String]) -> String {
        switch (secrets.contains("password"), secrets.contains("otp")) {
        case (true, true): L10n.t("vault.use.secret.passwordAndOtp")
        case (true, false): L10n.t("vault.use.secret.password")
        case (false, true): L10n.t("vault.use.secret.otp")
        case (false, false): L10n.t("vault.use.secret.username")
        }
    }
}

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
        // A login names what it typed after the page; a row from before the Host recorded it keeps its target as written.
        let typed = use.route == .browser ? use.secrets.map { PickyVaultSecretText.typed($0) } : nil
        let what = [routeLabel(use.route), use.target, typed, note].compactMap { $0 }.joined(separator: " · ")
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

    /// What a use that is not a request did: "Typed a login", "Registered an OTP". A request needs no label.
    private static func routeLabel(_ route: PickyVaultUseRoute) -> String? {
        switch route {
        case .http, .unknown: nil
        case .browser: L10n.t("vault.use.route.browser")
        case .otpEnroll: L10n.t("vault.use.route.otpEnroll")
        case .command: L10n.t("vault.use.route.command")
        }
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
        case "vaultPageMismatch": return L10n.t("vault.use.refused.pageMismatch")
        case "vaultBrowserUnavailable": return L10n.t("vault.use.refused.browserUnavailable")
        case "vaultFillFailed": return L10n.t("vault.use.refused.fillFailed")
        case "vaultOtpMissing": return L10n.t("vault.use.refused.otpMissing")
        case "vaultOtpExists": return L10n.t("vault.use.refused.otpExists")
        case "vaultOtpNoQr": return L10n.t("vault.use.refused.otpNoQr")
        case "vaultOtpUnsupported": return L10n.t("vault.use.refused.otpUnsupported")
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
