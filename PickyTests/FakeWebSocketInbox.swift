//
//  FakeWebSocketInbox.swift
//  PickyTests
//

import Foundation

/// The frames a fake websocket hands to `receive()`, in the order a test enqueued them.
///
/// The iterator lives outside the main actor. A fake socket is main-actor isolated by the target's default isolation,
/// and Swift 6.4 refuses `await iterator.next()` on a main-actor property: the mutating call would span a suspension
/// point while the actor can run other work.
nonisolated final class FakeWebSocketInbox: @unchecked Sendable {
    typealias Frame = Result<URLSessionWebSocketTask.Message, Error>

    let continuation: AsyncStream<Frame>.Continuation
    private var iterator: AsyncStream<Frame>.Iterator

    init() {
        var continuation: AsyncStream<Frame>.Continuation!
        let stream = AsyncStream<Frame> { continuation = $0 }
        self.continuation = continuation
        iterator = stream.makeAsyncIterator()
    }

    /// The next enqueued frame; a finished inbox reads as a cancelled receive, as a closed socket does.
    func receive() async throws -> URLSessionWebSocketTask.Message {
        guard let frame = await iterator.next() else { throw CancellationError() }
        return try frame.get()
    }
}
