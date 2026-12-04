import Foundation

@MainActor
protocol PickyInteractionEnvelopeMaking: AnyObject {
    func makeEnvelope(event: PickyInteractionEvent, correlation: PickyInteractionCorrelation) -> PickyInteractionEnvelope
}

@MainActor
protocol PickyInteractionEffectRunning: AnyObject {
    func run(_ effects: [PickyInteractionEffect])
}

@MainActor
final class PickyInteractionCoordinator {
    private struct QueuedInteractionEvent {
        let event: PickyInteractionEvent
        let correlation: PickyInteractionCorrelation
        var turnOver: (() -> Void)?
    }

    private let runtime: any PickyInteractionRuntimeProtocol
    private let envelopeMaker: PickyInteractionEnvelopeMaking
    private let effectRunner: PickyInteractionEffectRunning
    private var eventQueue: [QueuedInteractionEvent] = []
    private var isDraining = false
    private var lastPublishedSequence: UInt64 = 0

    private(set) var projection: PickyInteractionProjection
    var onProjectionPublished: ((UInt64, PickyInteractionProjection) -> Void)?
    var onStaleProjectionDropped: ((UInt64, UInt64) -> Void)?
    /// Metadata-only observer for the `picky-debug` trace. It receives one
    /// sample per dispatched event, including events whose projection was
    /// dropped as stale. Redaction happens in `PickyInteractionTraceMapper`;
    /// nothing here is published without passing through it. Left nil (and
    /// therefore free) when no debug consumer is wired.
    var onEventTraced: ((PickyInteractionTraceSample) -> Void)?

    init(
        runtime: any PickyInteractionRuntimeProtocol = PickyInteractionRuntime(),
        envelopeMaker: PickyInteractionEnvelopeMaking,
        effectRunner: PickyInteractionEffectRunning? = nil,
        initialProjection: PickyInteractionProjection = PickyInteractionProjection(state: PickyInteractionState())
    ) {
        self.runtime = runtime
        self.envelopeMaker = envelopeMaker
        self.effectRunner = effectRunner ?? PickyInteractionNoopEffectRunner()
        self.projection = initialProjection
    }

    func accept(_ event: PickyInteractionEvent, correlation: PickyInteractionCorrelation = .init(source: .unknown)) {
        eventQueue.append(QueuedInteractionEvent(event: event, correlation: correlation))
        drainQueueIfNeeded()
    }

    /// Accepts the event and returns when its turn is over. Events are applied later, one at a time, in
    /// the order they were accepted, so a value written right after `accept` is replaced by the
    /// projection of any event still waiting ahead. `inTurn` is the place for such a write: it runs
    /// after this event's projection and effects and before the next event's. It also runs when the
    /// projection was dropped as stale, so this always returns.
    func acceptAndWait(
        _ event: PickyInteractionEvent,
        correlation: PickyInteractionCorrelation = .init(source: .unknown),
        inTurn: @escaping () -> Void = {}
    ) async {
        await withCheckedContinuation { (returned: CheckedContinuation<Void, Never>) in
            eventQueue.append(QueuedInteractionEvent(event: event, correlation: correlation) {
                inTurn()
                returned.resume()
            })
            drainQueueIfNeeded()
        }
    }

    func effectCompleted(_ event: PickyInteractionEvent, correlation: PickyInteractionCorrelation = .init(source: .unknown)) {
        accept(event, correlation: correlation)
    }

    private func drainQueueIfNeeded() {
        guard !isDraining else { return }
        isDraining = true
        Task { @MainActor in
            defer {
                isDraining = false
                if !eventQueue.isEmpty {
                    drainQueueIfNeeded()
                }
            }
            while !eventQueue.isEmpty {
                let next = eventQueue.removeFirst()
                let envelope = envelopeMaker.makeEnvelope(event: next.event, correlation: next.correlation)
                let tracedPreviousState = onEventTraced == nil ? nil : projection.state
                let result = await runtime.dispatch(envelope)
                guard result.sequence > lastPublishedSequence else {
                    onStaleProjectionDropped?(result.sequence, lastPublishedSequence)
                    trace(next, previousState: tracedPreviousState, state: tracedPreviousState, sequence: result.sequence, dropped: true)
                    next.turnOver?()
                    continue
                }
                lastPublishedSequence = result.sequence
                projection = PickyInteractionProjection(state: result.state)
                onProjectionPublished?(result.sequence, projection)
                trace(next, previousState: tracedPreviousState, state: result.state, sequence: result.sequence, dropped: false)
                effectRunner.run(result.effects)
                next.turnOver?()
            }
        }
    }

    private func trace(
        _ queued: QueuedInteractionEvent,
        previousState: PickyInteractionState?,
        state: PickyInteractionState?,
        sequence: UInt64,
        dropped: Bool
    ) {
        guard let onEventTraced, let previousState, let state else { return }
        onEventTraced(PickyInteractionTraceSample(
            event: queued.event,
            correlation: queued.correlation,
            previousState: previousState,
            state: state,
            sequence: sequence,
            dropped: dropped
        ))
    }
}

final class PickyInteractionNoopEffectRunner: PickyInteractionEffectRunning {
    func run(_ effects: [PickyInteractionEffect]) {}
}

final class PickyInteractionStaticEnvelopeMaker: PickyInteractionEnvelopeMaking {
    private let clock: () -> Date
    private let idGenerator: () -> UUID

    init(clock: @escaping () -> Date = Date.init, idGenerator: @escaping () -> UUID = UUID.init) {
        self.clock = clock
        self.idGenerator = idGenerator
    }

    func makeEnvelope(event: PickyInteractionEvent, correlation: PickyInteractionCorrelation) -> PickyInteractionEnvelope {
        PickyInteractionEnvelope(id: idGenerator(), occurredAt: clock(), event: event, correlation: correlation)
    }
}
