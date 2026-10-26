import Foundation
import Testing

struct PickyTestTimeoutError: Error, CustomStringConvertible {
    let operation: String
    let timeout: Duration

    var description: String {
        "Timed out waiting for \(operation) after \(timeout)."
    }
}

private final class PickyTestTimeoutRace<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Value, Error>?
    private var completion: Result<Value, Error>?
    private var bodyTask: Task<Void, Never>?
    private var timeoutTask: Task<Void, Never>?

    /// Hands the caller's continuation to the race; a body or timer that already finished resumes it at once.
    func start(continuation: CheckedContinuation<Value, Error>) {
        install(continuation)
    }

    func run(body: Task<Void, Never>, operation: String, timeout: Duration) {
        installBodyTask(body)
        let timeoutTask = Task {
            do {
                try await Task.sleep(for: timeout)
                resolve(.failure(PickyTestTimeoutError(operation: operation, timeout: timeout)))
            } catch {
                // The body or caller completed first and cancelled the timer.
            }
        }
        installTimeoutTask(timeoutTask)
    }

    func cancel() {
        resolve(.failure(CancellationError()))
    }

    private func install(_ continuation: CheckedContinuation<Value, Error>) {
        let completed = lock.withLock { () -> Result<Value, Error>? in
            if let completion { return completion }
            self.continuation = continuation
            return nil
        }
        if let completed {
            continuation.resume(with: completed)
        }
    }

    private func installBodyTask(_ task: Task<Void, Never>) {
        let shouldCancel = lock.withLock {
            guard completion == nil else { return true }
            bodyTask = task
            return false
        }
        if shouldCancel { task.cancel() }
    }

    private func installTimeoutTask(_ task: Task<Void, Never>) {
        let shouldCancel = lock.withLock {
            guard completion == nil else { return true }
            timeoutTask = task
            return false
        }
        if shouldCancel { task.cancel() }
    }

    func resolve(_ result: Result<Value, Error>) {
        let pending = lock.withLock { () -> (
            CheckedContinuation<Value, Error>?,
            Task<Void, Never>?,
            Task<Void, Never>?
        )? in
            guard completion == nil else { return nil }
            completion = result
            let pending = (continuation, bodyTask, timeoutTask)
            continuation = nil
            bodyTask = nil
            timeoutTask = nil
            return pending
        }
        guard let pending else { return }
        pending.1?.cancel()
        pending.2?.cancel()
        pending.0?.resume(with: result)
    }
}

func withPickyTestTimeout<Value>(
    _ operation: String,
    timeout: Duration = .seconds(2),
    isolation: isolated (any Actor)? = #isolation,
    _ body: @escaping () async throws -> Value
) async throws -> Value {
    let race = PickyTestTimeoutRace<Value>()
    // The body runs on the caller's actor: a test on the main actor drives AppKit from its body. The task captures
    // `isolation` to inherit it; without that, Swift 6.4 ran the body on a cooperative thread, where AppKit layout hung.
    let bodyTask = Task {
        _ = isolation
        do {
            race.resolve(.success(try await body()))
        } catch {
            race.resolve(.failure(error))
        }
    }
    race.run(body: bodyTask, operation: operation, timeout: timeout)
    return try await withTaskCancellationHandler(operation: {
        try await withCheckedThrowingContinuation { continuation in
            race.start(continuation: continuation)
        }
    }, onCancel: {
        race.cancel()
    })
}

@Suite
struct PickyTestTimeoutTests {
    @Test func timeoutReturnsWithoutWaitingForANonCooperativeBody() async {
        do {
            try await withPickyTestTimeout(
                "non-cooperative test body",
                timeout: .milliseconds(20)
            ) {
                await withUnsafeContinuation { (_: UnsafeContinuation<Void, Never>) in }
            }
            Issue.record("Expected timeout")
        } catch let error as PickyTestTimeoutError {
            #expect(error.operation == "non-cooperative test body")
        } catch {
            Issue.record("Expected PickyTestTimeoutError, got \(error)")
        }
    }
}
