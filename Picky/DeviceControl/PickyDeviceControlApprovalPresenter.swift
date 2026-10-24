//
//  PickyDeviceControlApprovalPresenter.swift
//  Picky
//
//  Asks for approval in the existing main question panel with an app-local question: it never
//  goes to agentd (design 8.5). Closing the panel, denying, and waiting too long all mean no.
//

import Foundation

@MainActor
final class PickyDeviceControlApprovalPresenter: PickyDeviceControlApproving {
    static let allowValue = "allow"
    static let denyValue = "deny"
    private static let questionID = "decision"

    private let panel: () -> PickyMainQuestionPanelManager?
    private var counter = 0
    /// The question on screen: its panel id and the way to end it with a no.
    private var pending: (id: String, finish: (Bool) -> Void)?

    init(panel: @escaping () -> PickyMainQuestionPanelManager?) {
        self.panel = panel
    }

    static func request(for approval: PickyDeviceControlApprovalRequest, id: String) -> PickyExtensionUiRequest {
        let title: String
        let description: String?
        let allow: PickyExtensionUiQuestionOption
        let deny: PickyExtensionUiQuestionOption
        switch approval.kind {
        case .operate:
            title = approval.appNames.isEmpty
                ? L10n.t("deviceControl.approval.titleAnonymous", approval.callerLabel)
                : L10n.t("deviceControl.approval.title", approval.callerLabel, approval.appNames.joined(separator: ", "))
            description = L10n.t("deviceControl.approval.description")
            allow = PickyExtensionUiQuestionOption(value: allowValue, label: L10n.t("deviceControl.approval.allow"))
            deny = PickyExtensionUiQuestionOption(value: denyValue, label: L10n.t("deviceControl.approval.deny"))
        case .confirm(let label):
            title = L10n.t("deviceControl.confirm.title")
            description = label.isEmpty ? nil : label
            allow = PickyExtensionUiQuestionOption(value: allowValue, label: L10n.t("deviceControl.confirm.continue"))
            deny = PickyExtensionUiQuestionOption(value: denyValue, label: L10n.t("deviceControl.confirm.cancel"))
        }
        return PickyExtensionUiRequest(
            id: id,
            sessionId: "device-control",
            method: "askUserQuestion",
            title: title,
            description: description,
            questions: [PickyExtensionUiQuestion(
                id: questionID, type: .radio, prompt: nil, label: nil, options: [allow, deny],
                allowOther: false, required: true, placeholder: nil, defaultValue: nil
            )],
            createdAt: Date()
        )
    }

    /// True only when the answer picked the allow option.
    static func isAllow(_ answer: JSONValue) -> Bool {
        guard case .object(let object) = answer, case .object(let values)? = object["value"],
              case .string(let picked)? = values[questionID] else { return false }
        return picked == allowValue
    }

    func requestApproval(_ approval: PickyDeviceControlApprovalRequest) async -> Bool {
        guard let panel = panel() else { return false }
        counter += 1
        let id = "device-control-approval-\(counter)"
        let request = Self.request(for: approval, id: id)
        return await withCheckedContinuation { continuation in
            var finished = false
            let finish: (Bool) -> Void = { [weak self] allowed in
                guard !finished else { return }
                finished = true
                if self?.pending?.id == id { self?.pending = nil }
                continuation.resume(returning: allowed)
            }
            pending = (id, finish)
            panel.presentLocal(request: request) { answer in finish(Self.isAllow(answer)) }
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(approval.timeout))
                guard !finished else { return }
                panel.withdrawLocal(requestID: id)
                finish(false)
            }
        }
    }

    func cancelPending() {
        guard let pending else { return }
        panel()?.withdrawLocal(requestID: pending.id)
        pending.finish(false)
    }
}
