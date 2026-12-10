//
//  PickyDaemonHealthStore.swift
//  Picky
//
//  Publishes the primary picky-agentd health presentation for the HUD status
//  panel and the Hub dashboard card. The app delegate owns the store and the
//  action handler; views only read `presentation` and call `perform`.
//

import AppKit
import Combine
import Foundation

@MainActor
final class PickyDaemonHealthStore: ObservableObject {
    typealias PortOwnerLookup = @Sendable (Int) async -> PickyPortOwner?

    @Published private(set) var presentation: PickyDaemonHealthPresentation?

    /// Set by the owner. Views never reach the launcher or AppKit directly.
    var actionHandler: ((PickyDaemonHealthAction) -> Void)?

    private var cancellable: AnyCancellable?
    private var handoverCancellable: AnyCancellable?
    private let portOwnerLookup: PortOwnerLookup
    private var lastState: PickyDaemonLifecycleState = .stopped
    private var lastFailure: PickyDaemonTerminalFailure?
    private var portOwner: (port: Int, owner: PickyPortOwner)?
    private var lookupTask: Task<Void, Never>?
    /// A Host of another build making way for this one; shown instead of the launcher's state while it lasts.
    private var handover: PickyHostHandoverPhase?
    private let nodeSource: PickyNodeSource
    private let bundleShipsNodeRuntime: Bool

    init(launcher: PickyAgentDaemonLauncher, portOwnerLookup: @escaping PortOwnerLookup = PickyPortOwnerLookup.listeningProcess) {
        nodeSource = launcher.configuration.nodeSource
        bundleShipsNodeRuntime = launcher.configuration.bundleShipsNodeRuntime
        self.portOwnerLookup = portOwnerLookup
        // `terminalFailure` is set before `state` changes, so reading it on each
        // state emission always pairs the final state with its cause.
        cancellable = launcher.$state
            .sink { [weak self, weak launcher] state in
                self?.update(state: state, failure: launcher?.terminalFailure)
            }
        handoverCancellable = launcher.$hostHandover
            .sink { [weak self] phase in self?.setHandover(phase) }
    }

    /// Test and preview seam.
    init(presentation: PickyDaemonHealthPresentation?) {
        nodeSource = .bundled
        bundleShipsNodeRuntime = true
        portOwnerLookup = { _ in nil }
        self.presentation = presentation
    }

    /// Set by the owner from `PickyHostHandoverCoordinator.onPhaseChange`.
    func setHandover(_ phase: PickyHostHandoverPhase?) {
        handover = phase
        recompute()
    }

    func perform(_ action: PickyDaemonHealthAction) {
        actionHandler?(action)
    }

    private func update(state: PickyDaemonLifecycleState, failure: PickyDaemonTerminalFailure?) {
        lastState = state
        lastFailure = failure
        recompute()
        guard case .failedToStart = state, failure?.cause == .portInUse, let port = failure?.port,
              portOwner?.port != port else { return }
        lookupTask?.cancel()
        let lookup = portOwnerLookup
        lookupTask = Task { [weak self] in
            let owner = await lookup(port)
            guard !Task.isCancelled, let self, let owner else { return }
            // Ignore a result that arrives after a retry cleared or changed the failure.
            guard self.lastFailure?.cause == .portInUse, self.lastFailure?.port == port else { return }
            self.portOwner = (port, owner)
            self.recompute()
        }
    }

    private func recompute() {
        if let handover {
            let next = PickyDaemonHealthPresentation.handover(handover)
            if next != presentation { presentation = next }
            return
        }
        let owner = portOwner.flatMap { $0.port == lastFailure?.port ? $0.owner : nil }
        let next = PickyDaemonHealthPresentation.make(
            state: lastState, terminalFailure: lastFailure, nodeSource: nodeSource,
            bundleShipsNodeRuntime: bundleShipsNodeRuntime, portOwner: owner
        )
        if next != presentation { presentation = next }
        if next == nil { portOwner = nil }
    }
}

enum PickyPortOwnerLookup {
    /// Finds the process listening on a local TCP port with `lsof`, off the main actor.
    /// Processes of other users (for example root) are not visible and yield `nil`.
    static let listeningProcess: PickyDaemonHealthStore.PortOwnerLookup = { port in
        let pid: Int32? = await Task.detached(priority: .utility) {
            guard let output = await run("/usr/sbin/lsof", ["-nP", "-iTCP:\(port)", "-sTCP:LISTEN", "-t"]) else { return nil }
            return output.split(whereSeparator: \.isNewline).lazy.compactMap { Int32($0) }.first
        }.value
        guard let pid else { return nil }
        if let app = await MainActor.run(body: { NSRunningApplication(processIdentifier: pid)?.localizedName }) {
            return PickyPortOwner(pid: pid, name: app)
        }
        let executable: String? = await Task.detached(priority: .utility) {
            await run("/bin/ps", ["-p", String(pid), "-o", "comm="])?.trimmingCharacters(in: .whitespacesAndNewlines)
        }.value
        // No name means no useful hint; the generic copy is better than "PID n (PID n)".
        guard let executable, !executable.isEmpty else { return nil }
        return PickyPortOwner(pid: pid, name: URL(fileURLWithPath: executable).lastPathComponent)
    }

    private static func run(_ path: String, _ arguments: [String]) -> String? {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: path)
        process.arguments = arguments
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = FileHandle.nullDevice
        do { try process.run() } catch { return nil }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return String(data: data, encoding: .utf8)
    }
}
