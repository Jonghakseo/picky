import Foundation

protocol PickyInteractionRuntimeProtocol: Actor {
    func dispatch(_ envelope: PickyInteractionEnvelope) -> PickyInteractionDispatchResult
}

struct PickyInteractionDispatchResult: Equatable {
    let sequence: UInt64
    let state: PickyInteractionState
    let effects: [PickyInteractionEffect]
    let journalRecords: [PickyInteractionJournalRecord]
}

actor PickyInteractionRuntime: PickyInteractionRuntimeProtocol {
    private var state: PickyInteractionState
    private var sequence: UInt64

    init(initialState: PickyInteractionState = PickyInteractionState()) {
        self.state = initialState
        self.sequence = 0
    }

    func dispatch(_ envelope: PickyInteractionEnvelope) -> PickyInteractionDispatchResult {
        sequence += 1
        let transition = PickyInteractionReducer.reduce(state: state, envelope: envelope)
        state = transition.state
        let sequencedRecords = transition.journalRecords.map { $0.withSequence(sequence) }
        return PickyInteractionDispatchResult(
            sequence: sequence,
            state: state,
            effects: transition.effects,
            journalRecords: sequencedRecords
        )
    }

    func currentState() -> PickyInteractionState { state }
}
