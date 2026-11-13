//
//  PickyVaultApprovalPresentation.swift
//  Picky
//
//  The question a Pickle or the main agent asks before it uses a Vault token (docs/vault-implementation.md 7.3). It travels as an
//  `askUserQuestion` whose `presentation` is `vaultUseApproval`, so the HUD and the phone both answer it. This turns that request
//  into what the Mac shows: the title, the sentence under it, the choices of how long the answer lasts, the Deny / Allow
//  buttons, and the line that says when silence denies. The daemon's English text stays the fallback for older apps.
//

import Foundation

struct PickyVaultApprovalPresentation: Equatable {
    /// How long an "allow" lasts, in the order the card lists them.
    enum Scope: String, CaseIterable {
        case once, session, always
    }

    let itemName: String
    let requesterKind: PickyVaultRequesterKind
    let requesterLabel: String?
    let target: String
    /// What the card offers. Never empty: "once" is always possible.
    let scopes: [Scope]
    /// Seconds the dialog waits for an answer before it denies; nil waits without a limit.
    let timeoutSeconds: Int?

    init?(_ presentation: PickyExtensionUiPresentation?) {
        guard presentation?.code == .vaultUseApproval, let params = presentation?.params,
              let item = params.item, let target = params.target, let kind = params.requesterKind else { return nil }
        itemName = item
        requesterKind = PickyVaultRequesterKind(rawValue: kind) ?? .unknown
        requesterLabel = params.requesterLabel
        self.target = target
        let offered = Set((params.scopes ?? []).compactMap(Scope.init(rawValue:)))
        scopes = Scope.allCases.filter(offered.contains).nonEmptyOr([.once])
        timeoutSeconds = params.timeoutSeconds.flatMap { $0 > 0 ? $0 : nil }
    }

    // MARK: Copy

    /// "Use the 'Sentry API' token?" The item's name is the user's own text, shown as written.
    var title: String { L10n.t("vault.approval.card.title", Self.escapeMarkdown(itemName)) }

    /// Who asks and for what, and that the value stays out of reach: Picky attaches it to the request.
    var detail: String {
        let target = Self.escapeMarkdown(target)
        switch requesterKind {
        case .pickle:
            if let label = requesterLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
                return L10n.t("vault.approval.card.detail.pickle", Self.escapeMarkdown(label), target)
            }
            return L10n.t("vault.approval.card.detail.pickleUnnamed", target)
        case .main, .unknown:
            // The main agent is named by its role: its own name is the user's text, and Korean cannot pick the particle for it.
            return L10n.t("vault.approval.card.detail.main", target)
        }
    }

    /// The rows under the sentence, one per offered scope.
    var options: [PickyExtensionUiQuestionOption] {
        scopes.map { scope in
            switch scope {
            case .once: PickyExtensionUiQuestionOption(value: scope.rawValue, label: L10n.t("vault.approval.scope.once"))
            case .session: PickyExtensionUiQuestionOption(value: scope.rawValue, label: L10n.t("vault.approval.scope.session"), description: L10n.t("vault.approval.scope.session.detail"))
            case .always: PickyExtensionUiQuestionOption(value: scope.rawValue, label: L10n.t("vault.approval.scope.always"), description: L10n.t("vault.approval.scope.always.detail"))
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
