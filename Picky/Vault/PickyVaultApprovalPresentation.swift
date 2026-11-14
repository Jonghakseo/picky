//
//  PickyVaultApprovalPresentation.swift
//  Picky
//
//  The question a Pickle or the main agent asks before it uses a Vault item (docs/vault-implementation.md 7.3, 10): a token on a
//  request, a login typed into a page, or an OTP registered from a page's QR. It travels as an `askUserQuestion` whose
//  `presentation` is `vaultUseApproval`, so the HUD and the phone both answer it. This turns that request into what the Mac
//  shows: the title, the sentence under it, the choices of how long the answer lasts (none when "this time" is the only one), the
//  Deny / Allow buttons, and the line that says when silence denies. The daemon's English text stays the fallback for older apps.
//

import Foundation

struct PickyVaultApprovalPresentation: Equatable {
    /// How long an "allow" lasts, in the order the card lists them.
    enum Scope: String, CaseIterable {
        case once, session, always
    }

    /// What the agent does with the item: sends a request with a token, types a login into a page, registers an OTP, or runs a
    /// command with a token in its environment.
    enum Route: String {
        case http, browser, otpEnroll, command
    }

    /// A secret of a login the use types in. A page that takes only the username uses none.
    enum Secret: String {
        case password, otp
    }

    let itemName: String
    let route: Route
    /// The secrets a browser use types, in the order the Host listed them.
    let secrets: [Secret]
    let requesterKind: PickyVaultRequesterKind
    let requesterLabel: String?
    /// The title of the main agent's Task that asks (docs/vault-implementation.md 15); nil when the agent itself asks.
    let requesterTask: String?
    let target: String
    /// What the card offers. Never empty: "once" is always possible.
    let scopes: [Scope]
    /// Seconds the dialog waits for an answer before it denies; nil waits without a limit.
    let timeoutSeconds: Int?

    init?(_ presentation: PickyExtensionUiPresentation?) {
        guard presentation?.code == .vaultUseApproval, let params = presentation?.params,
              let item = params.item, let target = params.target, let kind = params.requesterKind else { return nil }
        itemName = item
        // A route this build does not know keeps the daemon's own text.
        if let raw = params.route {
            guard let known = Route(rawValue: raw) else { return nil }
            route = known
        } else {
            route = .http
        }
        secrets = (params.secrets ?? []).compactMap(Secret.init(rawValue:))
        requesterKind = PickyVaultRequesterKind(rawValue: kind) ?? .unknown
        requesterLabel = params.requesterLabel
        let task = params.requesterTask?.trimmingCharacters(in: .whitespacesAndNewlines)
        requesterTask = requesterKind != .pickle && task?.isEmpty == false ? task : nil
        self.target = target
        let offered = Set((params.scopes ?? []).compactMap(Scope.init(rawValue:)))
        scopes = Scope.allCases.filter(offered.contains).nonEmptyOr([.once])
        timeoutSeconds = params.timeoutSeconds.flatMap { $0 > 0 ? $0 : nil }
    }

    // MARK: Copy

    /// "Use the 'Sentry API' token?" The item's name is the user's own text, shown as written.
    var title: String {
        let name = Self.escapeMarkdown(itemName)
        switch route {
        case .http: return L10n.t("vault.approval.card.title", name)
        case .browser: return L10n.t("vault.approval.browser.title", name)
        case .otpEnroll: return L10n.t("vault.approval.enroll.title", name)
        case .command: return L10n.t("vault.approval.command.title", name)
        }
    }

    /// The Allow button: registering an OTP is "Register", the others "Allow".
    var allowTitle: String { L10n.t(route == .otpEnroll ? "vault.approval.enroll.allow" : "vault.approval.allow") }

    /// Whether the card has a row to choose how long the answer lasts. It has none when "this time" is the only choice.
    var showsScopeChoice: Bool { scopes != [.once] }

    /// Who asks and for what, and that the value stays out of reach of the conversation: Picky attaches it. An OTP registration
    /// adds the warning about an authenticator the user already uses.
    var detail: String {
        let target = Self.escapeMarkdown(target)
        switch route {
        case .http: return httpDetail(target)
        case .browser: return browserDetail(target)
        case .otpEnroll: return "\(enrollDetail(target))\n\n\(L10n.t("vault.approval.enroll.warning"))"
        case .command: return commandDetail(target)
        }
    }

    /// A command gets the value in its environment, so the card says the command can read it, and shows the command as written
    /// (`NAME=… command`, the value left out).
    private func commandDetail(_ target: String) -> String {
        switch requesterKind {
        case .pickle:
            if let label = requesterLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
                return L10n.t("vault.approval.command.detail.pickle", Self.escapeMarkdown(label), target)
            }
            return L10n.t("vault.approval.command.detail.pickleUnnamed", target)
        case .main, .unknown:
            if let requesterTask { return L10n.t("vault.approval.command.detail.task", Self.escapeMarkdown(requesterTask), target) }
            return L10n.t("vault.approval.command.detail.main", target)
        }
    }

    private func httpDetail(_ target: String) -> String {
        switch requesterKind {
        case .pickle:
            if let label = requesterLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
                return L10n.t("vault.approval.card.detail.pickle", Self.escapeMarkdown(label), target)
            }
            return L10n.t("vault.approval.card.detail.pickleUnnamed", target)
        case .main, .unknown:
            // The main agent is named by its role: its own name is the user's text, and Korean cannot pick the particle for it.
            // One of its Tasks is named by its title, so the user knows which work is asking while the main agent sits idle.
            if let requesterTask { return L10n.t("vault.approval.card.detail.task", Self.escapeMarkdown(requesterTask), target) }
            return L10n.t("vault.approval.card.detail.main", target)
        }
    }

    /// What a login use types, as the sentence names it: "the password and OTP". Only a username when no secret is listed.
    private var typedText: String {
        switch (secrets.contains(.password), secrets.contains(.otp)) {
        case (true, true): L10n.t("vault.approval.browser.what.passwordAndOtp")
        case (true, false): L10n.t("vault.approval.browser.what.password")
        case (false, true): L10n.t("vault.approval.browser.what.otp")
        case (false, false): L10n.t("vault.approval.browser.what.username")
        }
    }

    private func browserDetail(_ target: String) -> String {
        switch requesterKind {
        case .pickle:
            if let label = requesterLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
                return L10n.t("vault.approval.browser.detail.pickle", Self.escapeMarkdown(label), target, typedText)
            }
            return L10n.t("vault.approval.browser.detail.pickleUnnamed", target, typedText)
        case .main, .unknown:
            return L10n.t("vault.approval.browser.detail.main", target, typedText)
        }
    }

    private func enrollDetail(_ target: String) -> String {
        switch requesterKind {
        case .pickle:
            if let label = requesterLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
                return L10n.t("vault.approval.enroll.detail.pickle", Self.escapeMarkdown(label), target)
            }
            return L10n.t("vault.approval.enroll.detail.pickleUnnamed", target)
        case .main, .unknown:
            return L10n.t("vault.approval.enroll.detail.main", target)
        }
    }

    /// What "always" changes for this use: every secret it types, or the token, is used without asking from then on.
    private var alwaysDetail: String {
        guard route == .browser else { return L10n.t("vault.approval.scope.always.detail") }
        switch (secrets.contains(.password), secrets.contains(.otp)) {
        case (true, true): return L10n.t("vault.approval.scope.always.detail.passwordAndOtp")
        case (false, true): return L10n.t("vault.approval.scope.always.detail.otp")
        default: return L10n.t("vault.approval.scope.always.detail.password")
        }
    }

    /// The rows under the sentence, one per offered scope.
    var options: [PickyExtensionUiQuestionOption] {
        scopes.map { scope in
            switch scope {
            case .once: PickyExtensionUiQuestionOption(value: scope.rawValue, label: L10n.t("vault.approval.scope.once"))
            case .session: PickyExtensionUiQuestionOption(value: scope.rawValue, label: L10n.t("vault.approval.scope.session"), description: L10n.t("vault.approval.scope.session.detail"))
            case .always: PickyExtensionUiQuestionOption(value: scope.rawValue, label: L10n.t("vault.approval.scope.always"), description: alwaysDetail)
            }
        }
    }

    /// The card's one question: which scope to allow. It has no prompt of its own (the title above it asks), the first
    /// scope offered (the shortest-lived, "once" when it is offered) is chosen at the start, and there is no free-text row.
    func question(replacing original: PickyExtensionUiQuestion?) -> PickyExtensionUiQuestion {
        PickyExtensionUiQuestion(
            id: original?.id ?? "scope",
            type: .radio,
            prompt: nil,
            label: nil,
            options: options,
            allowOther: false,
            required: true,
            placeholder: nil,
            defaultValue: .string(scopes[0].rawValue)
        )
    }

    // MARK: Waiting

    /// When silence denies: the request's creation plus the limit. Nil when the dialog waits for as long as it takes.
    func deadline(createdAt: Date) -> Date? {
        timeoutSeconds.map { createdAt.addingTimeInterval(TimeInterval($0)) }
    }

    /// Whole seconds left, rounded up. Zero once the time is up.
    static func remainingSeconds(until deadline: Date, now: Date) -> Int {
        max(0, Int(deadline.timeIntervalSince(now).rounded(.up)))
    }

    // MARK: Markdown

    /// The question renders its text as inline markdown; a name or an address with `*` or `_` in it must stay as typed.
    static func escapeMarkdown(_ text: String) -> String {
        var result = ""
        for character in text {
            if "\\`*_{}[]()#+!<>~|".contains(character) { result.append("\\") }
            result.append(character)
        }
        return result
    }
}

private extension Array {
    func nonEmptyOr(_ fallback: [Element]) -> [Element] { isEmpty ? fallback : self }
}

extension PickyExtensionUiRequest {
    /// The Vault approval this request asks, or nil for any other request.
    var vaultApproval: PickyVaultApprovalPresentation? { PickyVaultApprovalPresentation(presentation) }
}
