//
//  PickyExtensionUiPresentationCopy.swift
//  Picky
//
//  Draws the confirmations Picky's own tools ask for (Gmail, and using a Vault token) from the app's
//  catalog. The daemon sends English text for the CLI, the phone PWA, and older apps,
//  and tags it with a code; the user's own values (query, thread id, recipients,
//  subject) travel in `params` and are placed into the sentence unchanged.
//

import Foundation

extension PickyExtensionUiRequest {
    /// This request as the HUD shows it: localized title, description, question prompt, and
    /// Allow / Don't allow buttons when the daemon sent a code this build knows, otherwise the
    /// daemon's own strings. Answer values and ids never change, so answering is unaffected.
    func localizedForDisplay() -> PickyExtensionUiRequest {
        guard let copy = presentation?.localizedConfirmation else { return self }
        // A Vault approval asks which scope to allow; the app writes those rows itself from the scopes the daemon offered.
        let vault = vaultApproval
        return PickyExtensionUiRequest(
            id: id,
            sessionId: sessionId,
            method: method,
            title: copy.title,
            prompt: prompt,
            description: copy.detail,
            options: options,
            questions: vault.map { [$0.question(replacing: questions?.first)] } ?? questions?.map { $0.localizedConfirmationQuestion(prompt: copy.title) },
            createdAt: createdAt,
            text: text,
            notifyType: notifyType,
            presentation: presentation
        )
    }
}

extension PickyExtensionUiPresentation {
    fileprivate var localizedConfirmation: (title: String, detail: String)? {
        guard let code, let params else { return nil }
        if code == .vaultUseApproval {
            guard let approval = PickyVaultApprovalPresentation(self) else { return nil }
            return (approval.title, approval.detail)
        }
        switch code {
        case .connectorGmailSearch:
            guard let query = params.query else { return nil }
            return (L10n.t("hud.question.gmail.search.title"), L10n.t("hud.question.gmail.search.detail", query))
        case .connectorGmailReadThread:
            guard let threadId = params.threadId else { return nil }
            return (L10n.t("hud.question.gmail.readThread.title"), L10n.t("hud.question.gmail.readThread.detail", threadId))
        case .connectorGmailCreateDraft:
            guard let to = params.to, let subject = params.subject else { return nil }
            return (L10n.t("hud.question.gmail.createDraft.title"), L10n.t("hud.question.gmail.createDraft.detail", to, subject))
        case .vaultUseApproval:
            return nil // handled above
        }
    }
}

extension PickyExtensionUiQuestion {
    fileprivate func localizedConfirmationQuestion(prompt: String) -> PickyExtensionUiQuestion {
        PickyExtensionUiQuestion(
            id: id,
            type: type,
            prompt: prompt,
            label: label,
            options: options?.map { option in
                switch option.value {
                case "allow": return PickyExtensionUiQuestionOption(value: option.value, label: L10n.t("hud.question.allow"), description: option.description)
                case "deny": return PickyExtensionUiQuestionOption(value: option.value, label: L10n.t("hud.question.deny"), description: option.description)
                default: return option
                }
            },
            allowOther: allowOther,
            required: required,
            placeholder: placeholder,
            defaultValue: defaultValue
        )
    }
}
