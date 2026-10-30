//
//  PickyQuestionDraftStore.swift
//  Picky
//
//  Keeps an unanswered question's picks and typed text while its bubble is
//  off screen, so switching to another Pickle and back does not lose them.
//

import Foundation

struct PickyQuestionDraft: Equatable {
    var textValue = ""
    var formState = PickyAskUserQuestionFormState()
    var stepper = PickyAskUserQuestionStepper()
}

/// In-memory and keyed by extension-UI request id. Drafts are dropped once the
/// question is answered or closed; the cap bounds requests that closed while
/// their bubble was not on screen.
final class PickyQuestionDraftStore {
    static let shared = PickyQuestionDraftStore()

    private let capacity: Int
    private var drafts: [String: PickyQuestionDraft] = [:]
    private var order: [String] = []

    init(capacity: Int = 32) {
        self.capacity = max(1, capacity)
    }

    func draft(for requestID: String) -> PickyQuestionDraft? {
        drafts[requestID]
    }

    func setDraft(_ draft: PickyQuestionDraft, for requestID: String) {
        if drafts.updateValue(draft, forKey: requestID) == nil {
            order.append(requestID)
            while order.count > capacity {
                drafts.removeValue(forKey: order.removeFirst())
            }
        }
    }

    func removeDraft(for requestID: String) {
        guard drafts.removeValue(forKey: requestID) != nil else { return }
        order.removeAll { $0 == requestID }
    }
}
