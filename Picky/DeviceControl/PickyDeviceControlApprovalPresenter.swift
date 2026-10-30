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
    static let allowTaskValue = "allowTask"
    static let allowAlwaysValue = "allowAlways"
    static let denyValue = "deny"
    private static let questionID = "decision"

    private let panel: () -> PickyMainQuestionPanelManager?
    /// Where a phone-run request is asked: as the main agent's own question, which the phone and the Mac panel both show.
    private let mainQuestions: PickyDeviceControlMainQuestionAsking?
    private var counter = 0
    /// The question on screen: its id, the way to take it back, and the way to end it with a no.
    private var pending: (id: String, withdraw: () -> Void, finish: (PickyDeviceControlApprovalDecision) -> Void)?

    init(panel: @escaping () -> PickyMainQuestionPanelManager?, mainQuestions: PickyDeviceControlMainQuestionAsking? = nil) {
        self.panel = panel
        self.mainQuestions = mainQuestions
    }

    static func request(for approval: PickyDeviceControlApprovalRequest, id: String, sessionId: String = "device-control") -> PickyExtensionUiRequest {
        let title: String
        let description: String?
        let options: [PickyExtensionUiQuestionOption]
        switch approval.kind {
        case .operate:
            title = approval.appNames.isEmpty
                ? L10n.t("deviceControl.approval.titleAnonymous", approval.callerLabel)
                : L10n.t("deviceControl.approval.title", approval.callerLabel, approval.appNames.joined(separator: ", "))
            let deny = PickyExtensionUiQuestionOption(value: denyValue, label: L10n.t("deviceControl.approval.deny"))
            if approval.isSessionCaller {
                description = L10n.t("deviceControl.approval.descriptionSession")
                options = [
                    PickyExtensionUiQuestionOption(value: allowTaskValue, label: L10n.t("deviceControl.approval.allowTask")),
                    PickyExtensionUiQuestionOption(value: allowAlwaysValue, label: L10n.t("deviceControl.approval.allowAlways")),
                    deny,
                ]
            } else {
                description = L10n.t("deviceControl.approval.description")
                options = [PickyExtensionUiQuestionOption(value: allowValue, label: L10n.t("deviceControl.approval.allow")), deny]
            }
        case .upload(let appName, let fileNames):
            title = L10n.t("deviceControl.upload.title", approval.callerLabel, appName)
            description = ([L10n.t("deviceControl.upload.description")] + fileNames.map { "• \($0)" }).joined(separator: "\n")
            options = [
                PickyExtensionUiQuestionOption(value: allowValue, label: L10n.t("deviceControl.approval.allow")),
                PickyExtensionUiQuestionOption(value: denyValue, label: L10n.t("deviceControl.approval.deny")),
            ]
        case .confirm(let label):
            title = L10n.t("deviceControl.confirm.title")
            description = label.isEmpty ? nil : label
            options = [
                PickyExtensionUiQuestionOption(value: allowValue, label: L10n.t("deviceControl.confirm.continue")),
                PickyExtensionUiQuestionOption(value: denyValue, label: L10n.t("deviceControl.confirm.cancel")),
            ]
        }
        return PickyExtensionUiRequest(
            id: id,
            sessionId: sessionId,
            method: "askUserQuestion",
            title: title,
            description: description,
            questions: [PickyExtensionUiQuestion(
                id: questionID, type: .radio, prompt: nil, label: nil, options: options,
                allowOther: false, required: true, placeholder: nil, defaultValue: nil
            )],
            createdAt: Date()
        )
    }

    /// Anything but a recognized allow option is a no.
    static func decision(from answer: JSONValue) -> PickyDeviceControlApprovalDecision {
        guard case .object(let object) = answer, case .object(let values)? = object["value"],
              case .string(let picked)? = values[questionID] else { return .deny }
        switch picked {
        case allowValue: return .allowOnce
        case allowTaskValue: return .allowTask
        case allowAlwaysValue: return .allowAlways
        default: return .deny
        }
    }

    func requestApproval(_ approval: PickyDeviceControlApprovalRequest) async -> PickyDeviceControlApprovalDecision {
        counter += 1
        if approval.isRemote {
            guard let mainQuestions else { return .deny }
            // A fresh id each time: the daemon keys the pending main question by it, and the counter restarts with the app.
            let id = "device-control-remote-\(UUID().uuidString)"
            let request = Self.request(for: approval, id: id, sessionId: PickyDeviceControlCallerName.mainAgentSessionID)
            return await ask(timeout: approval.timeout, id: id, withdraw: { mainQuestions.withdraw(requestID: id) }) { finish in
                Task { @MainActor in finish(Self.decision(from: await mainQuestions.ask(request))) }
            }
        }
        guard let panel = panel() else { return .deny }
        let id = "device-control-approval-\(counter)"
        let request = Self.request(for: approval, id: id)
        return await ask(timeout: approval.timeout, id: id, withdraw: { panel.withdrawLocal(requestID: id) }) { finish in
            panel.presentLocal(request: request) { answer in finish(Self.decision(from: answer)) }
        }
    }

    /// One question on screen at a time. It ends with the first answer, with the wait running out, or with `cancelPending()`;
    /// the last two take the question back first.
    private func ask(
        timeout: TimeInterval, id: String, withdraw: @escaping () -> Void,
        present: (@escaping (PickyDeviceControlApprovalDecision) -> Void) -> Void
    ) async -> PickyDeviceControlApprovalDecision {
        await withCheckedContinuation { continuation in
            var finished = false
            let finish: (PickyDeviceControlApprovalDecision) -> Void = { [weak self] decision in
                guard !finished else { return }
                finished = true
                if self?.pending?.id == id { self?.pending = nil }
                continuation.resume(returning: decision)
            }
            pending = (id, withdraw, finish)
            present(finish)
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(timeout))
                guard !finished else { return }
                withdraw()
                finish(.deny)
            }
        }
    }

    func cancelPending() {
        guard let pending else { return }
        pending.withdraw()
        pending.finish(.deny)
    }
}
