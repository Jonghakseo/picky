//
//  PickyProcessRunner.swift
//  Picky
//
//  Foundation-backed process runner used by the agentd launcher.
//

import Darwin
import Foundation

final class FoundationPickyProcessRunner: PickyProcessRunning {
    nonisolated private static let terminationGracePeriod: TimeInterval = 2.0
    nonisolated private static let terminationPollInterval: TimeInterval = 0.05

    private var process: Process?
    private var stdoutPipe: Pipe?
    private var stderrPipe: Pipe?
    var terminationHandler: ((Int32) -> Void)?
    var processIdentifier: Int32? { process?.processIdentifier }

    func launch(configuration: PickyAgentDaemonConfiguration, stdout: @escaping (Data) -> Void, stderr: @escaping (Data) -> Void) throws {
        let process = Process()
        process.executableURL = configuration.executableURL
        process.arguments = configuration.arguments
        process.currentDirectoryURL = configuration.workingDirectory
        process.environment = configuration.environment

        let stdoutPipe = Pipe()
        let stderrPipe = Pipe()
        Self.drain(stdoutPipe, into: stdout)
        Self.drain(stderrPipe, into: stderr)
        process.standardOutput = stdoutPipe
        process.standardError = stderrPipe
        // Capture the handler at launch time so a stale process's termination
        // invokes the closure (and launch generation) that was current when it
        // started, not whatever handler a later launch installed.
        let handler = terminationHandler
        process.terminationHandler = { process in handler?(process.terminationStatus) }

        do {
            try process.run()
        } catch {
            // Nothing will ever write to these; release the handlers' hold on the pipes.
            stdoutPipe.fileHandleForReading.readabilityHandler = nil
            stderrPipe.fileHandleForReading.readabilityHandler = nil
            throw error
        }
        self.process = process
        self.stdoutPipe = stdoutPipe
        self.stderrPipe = stderrPipe
    }

    /// Reads `pipe` until EOF. The handler holds the pipe, so a pipe that a relaunch replaced in
    /// `stdoutPipe`/`stderrPipe` stays open and keeps delivering: daemons that the next Host adopts
    /// still write to it. At EOF (empty data) the handler removes itself, which also ends the
    /// retain cycle; left in place it would fire again and again on a closed pipe.
    /// `detachProcess` removes the handler early for an explicit stop.
    /// `handlerDidRun` is a test seam: it is called once per handler invocation.
    static func drain(_ pipe: Pipe, handlerDidRun: (@Sendable () -> Void)? = nil, into deliver: @escaping (Data) -> Void) {
        pipe.fileHandleForReading.readabilityHandler = { handle in
            handlerDidRun?()
            let data = handle.availableData
            guard !data.isEmpty else {
                handle.readabilityHandler = nil
                _ = pipe
                return
            }
            deliver(data)
        }
    }

    func terminate() {
        guard let process = detachProcess(), process.isRunning else { return }
        process.terminate()
        DispatchQueue.global(qos: .utility).async {
            Self.escalateTermination(of: process)
        }
    }

    func terminateAndWaitForExit() {
        guard let process = detachProcess(), process.isRunning else { return }
        process.terminate()
        Self.escalateTermination(of: process)
    }

    private func detachProcess() -> Process? {
        stdoutPipe?.fileHandleForReading.readabilityHandler = nil
        stderrPipe?.fileHandleForReading.readabilityHandler = nil
        let process = self.process
        self.process = nil
        stdoutPipe = nil
        stderrPipe = nil
        return process
    }

    /// Waits up to the grace period for a SIGTERM'd process, then SIGKILLs it.
    /// Blocks the calling thread, so the non-waiting path runs it off-main.
    nonisolated private static func escalateTermination(of process: Process) {
        let deadline = Date().addingTimeInterval(terminationGracePeriod)
        while process.isRunning && Date() < deadline {
            Thread.sleep(forTimeInterval: terminationPollInterval)
        }
        guard process.isRunning else { return }
        Darwin.kill(process.processIdentifier, SIGKILL)
        process.waitUntilExit()
    }
}
