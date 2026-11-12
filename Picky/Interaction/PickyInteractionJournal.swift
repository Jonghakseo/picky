import Foundation

struct PickyInteractionJournalRecord: Equatable, Codable, Identifiable {
    enum Kind: String, Equatable, Codable {
        case accepted
        case stateChanged
        case staleEvent
        case ignored
        case warning
    }

    let id: UUID
    let sequence: UInt64?
    let envelopeID: UUID
    let occurredAt: Date
    let event: PickyInteractionEvent
    let kind: Kind
    let message: String

    init(
        id: UUID,
        sequence: UInt64? = nil,
        envelopeID: UUID,
        occurredAt: Date,
        event: PickyInteractionEvent,
        kind: Kind,
        message: String
    ) {
        self.id = id
        self.sequence = sequence
        self.envelopeID = envelopeID
        self.occurredAt = occurredAt
        self.event = event
        self.kind = kind
        self.message = message
    }

    func withSequence(_ sequence: UInt64) -> Self {
        Self(
            id: id,
            sequence: sequence,
            envelopeID: envelopeID,
            occurredAt: occurredAt,
            event: event,
            kind: kind,
            message: message
        )
    }
}
