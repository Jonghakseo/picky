//
//  PickyHubTelegramConfirmationPresenter.swift
//  Picky
//
//  Shows the confirmation `picky telegram-connect` waits for (docs/remote-messenger-plan.md,
//  decision 14) in the Hub's modal host. The request comes from the CLI, not from a click, so
//  another dialog may already be open: that one is never closed for it (its text would be lost,
//  and one that cannot be dismissed would leave the CLI waiting on a dialog nobody sees). The
//  confirmation waits and opens once the other dialog has closed; until then the Telegram row
//  says that Picky is waiting.
//

import Combine
import Foundation
import SwiftUI

@MainActor
final class PickyHubTelegramConfirmationPresenter: ObservableObject {
    /// A request waits while another dialog holds the modal host.
    @Published private(set) var isWaitingForAnotherDialog = false

    private let modalHost: PickyHubModalHost
    private let controller: PickyRemoteAccessController
    private var presentationID: UUID?
    private var presentedKind: PickyTelegramConfirmationRequest.Kind?
    private var cancellables: Set<AnyCancellable> = []

    init(modalHost: PickyHubModalHost, controller: PickyRemoteAccessController) {
        self.modalHost = modalHost
        self.controller = controller
        // Both publishers send before they store, and presenting from inside the modal host's own change
        // would be overwritten by it, so each change is followed on the next turn of the main queue, reading
        // the values then.
        controller.$telegramEnableRequest
            .map { _ in () }
            .merge(with: modalHost.$renderedPresentation.map { _ in () })
            .receive(on: DispatchQueue.main)
            .sink { [weak self] in self?.follow() }
            .store(in: &cancellables)
    }

    private func follow() {
        guard let request = controller.telegramEnableRequest else {
            modalHost.dismiss(ifPresenting: presentationID)
            presentationID = nil
            presentedKind = nil
            isWaitingForAnotherDialog = false
            return
        }
        if let presentationID, modalHost.presentationID == presentationID {
            isWaitingForAnotherDialog = false
            // A newer connect that took the request over keeps the dialog; only other words need a new one.
            if presentedKind == request.kind { return }
        } else if modalHost.isPresenting {
            isWaitingForAnotherDialog = true
            return
        }
        isWaitingForAnotherDialog = false
        present(request.kind)
    }

    private func present(_ kind: PickyTelegramConfirmationRequest.Kind) {
        let copy: (title: String, message: String, action: String) = switch kind {
        case .turnOn:
            (
                L10n.t("settings.remote.telegram.confirm.title"),
                L10n.t("settings.remote.telegram.confirm.message"),
                "settings.remote.telegram.confirm.action"
            )
        case .replaceBot:
            (
                L10n.t("settings.remote.telegram.replaceBot.title"),
                L10n.t("settings.remote.telegram.replaceBot.message"),
                "settings.remote.telegram.replaceBot.action"
            )
        case .replaceBotAndTurnOn:
            (
                L10n.t("settings.remote.telegram.replaceBotAndTurnOn.title"),
                L10n.t("settings.remote.telegram.replaceBotAndTurnOn.message"),
                "settings.remote.telegram.replaceBotAndTurnOn.action"
            )
        }
        let controller = controller
        let modalHost = modalHost
        presentedKind = kind
        presentationID = modalHost.present(
            width: 460,
            accessibilityLabel: copy.title,
            onDismiss: { controller.answerTelegramEnableRequest(confirmed: false) },
            // Esc and a click outside decline first, as Cancel does: answered at once, the request is gone before
            // `follow()` sees the dialog leave, so it is not shown again.
            onRequestDismiss: {
                controller.answerTelegramEnableRequest(confirmed: false)
                modalHost.dismiss()
            }
        ) {
            PickyHubConfirmDialog(
                title: copy.title,
                message: copy.message,
                confirmTitle: copy.action,
                confirmRole: .primary,
                onCancel: {
                    controller.answerTelegramEnableRequest(confirmed: false)
                    modalHost.dismiss()
                },
                onConfirm: {
                    controller.answerTelegramEnableRequest(confirmed: true)
                    modalHost.dismiss()
                }
            )
        }
    }
}
