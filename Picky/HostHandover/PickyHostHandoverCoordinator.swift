//
//  PickyHostHandoverCoordinator.swift
//  Picky
//
//  Hands the work over from a Host of another build to this app's build (docs/host-background-mode.md, "U4: version
//  handover"). A background Host keeps running across an app update; the updated app finds it running another build, asks it
//  to retire once its work is done (`retireHost idle`), shows how much is left with a "Switch now" (`retireHost now`), and
//  attaches to the Host that follows once the old one is gone.
//
//  The app never talks the old Host's session protocol: only `/host` lifecycle commands, whose shapes never change.
//

import Foundation

/// What the dock's notice and the Hub card show while a Host of another build makes way.
enum PickyHostHandoverPhase: Equatable {
    /// The old Host finishes what runs. `remaining` is `nil` until the first status arrives. `switchingNow` once the user
    /// chose to stop the work and switch.
    case waiting(remaining: Int?, switchingNow: Bool)
    /// The old Host is gone; the app is starting or attaching to the Host of its own build.
    case attaching
}

/// The old Host, through `/host`. `PickyHostClient` is the real one.
@MainActor
protocol PickyHostHandoverControlling: AnyObject {
    func hostStatus() async throws -> PickyHostStatusEvent
    func retireHost(when: PickyHostRetireWhen, runId: String?) async throws
    /// The handover is over: the connection to the old Host closes.
    func stop()
}

extension PickyHostClient: PickyHostHandoverControlling {}

@MainActor
final class PickyHostHandoverCoordinator {
    struct Timing {
        /// Between reads of the old Host's work. Its own check runs every 2 s, so the count is never far behind.
        var pollInterval: TimeInterval = 2
    }

    /// Every change of phase; `nil` once nothing is being handed over.
    var onPhaseChange: ((PickyHostHandoverPhase?) -> Void)?
    private(set) var phase: PickyHostHandoverPhase? {
        didSet { if phase != oldValue { onPhaseChange?(phase) } }
    }

    private let host: PickyHostHandoverControlling
    /// Whether the old Host's process still exists (its pid from the connection file). A failed status read alone does not
    /// mean the Host is gone; a dropped connection while it exits does.
    private let isHostAlive: () -> Bool
    /// Starts or attaches to the Host of this app's build, the way the launcher does when no Host runs.
    private let attach: () async -> Void
    private let sleep: (TimeInterval) async -> Void
    private let timing: Timing
    private var run: Task<Void, Never>?
    /// The Host being retired. Once `/host` answers for another run (launchd started the next Host on the same port), that one is
    /// never asked to retire.
    private var retiringRunId: String?
    private var appBuildId: String?
    /// The old Host is older than the version handover: it answers `idle` with `notSupported` and can only stop.
    private var idleUnsupported = false

    init(
        host: PickyHostHandoverControlling,
        isHostAlive: @escaping () -> Bool,
        attach: @escaping () async -> Void,
        timing: Timing = Timing(),
        sleep: @escaping (TimeInterval) async -> Void = { try? await Task.sleep(nanoseconds: UInt64(max($0, 0) * 1_000_000_000)) }
    ) {
        self.host = host
        self.isHostAlive = isHostAlive
        self.attach = attach
        self.timing = timing
        self.sleep = sleep
    }

    /// The app found a Host of `status.buildId` while it is `appBuildId`. Returns false (and does nothing) when the builds match.
    @discardableResult
    func begin(found status: PickyHostStatusEvent, appBuildId: String) -> Bool {
        guard status.buildId != appBuildId, run == nil else { return false }
        retiringRunId = status.runId
        self.appBuildId = appBuildId
        phase = .waiting(remaining: status.retiring ? status.work.remaining : nil, switchingNow: false)
        run = Task { [weak self] in await self?.handOver(alreadyRetiring: status.retiring) }
        return true
    }

    /// "Switch now": the old Host stops its work and exits at once; the next Host's restart recovery lets it continue.
    func switchNow() {
        guard case .waiting(let remaining, false) = phase else { return }
        phase = .waiting(remaining: remaining, switchingNow: true)
        Task { [weak self, host, isHostAlive, retiringRunId] in
            do {
                // Only the Host being retired takes it: one that took its place refuses another run's id.
                try await host.retireHost(when: .now, runId: retiringRunId)
            } catch {
                pickyHostHandoverLog("switch now was not taken: \(error)")
                // Unless the Host is gone anyway, the button comes back so the user can try again.
                guard let self, isHostAlive(), case .waiting(let left, true) = self.phase else { return }
                self.phase = .waiting(remaining: left, switchingNow: false)
            }
        }
    }

    func cancel() {
        run?.cancel()
        run = nil
        phase = nil
    }

    private func handOver(alreadyRetiring: Bool) async {
        if !alreadyRetiring { await askToRetireWhenIdle() }
        while !Task.isCancelled {
            do {
                let status = try await host.hostStatus()
                // Another run answers on the port: the old Host is gone and the next one started (it may be this build's).
                if status.runId != retiringRunId || status.buildId == appBuildId { break }
                if case .waiting(_, let switchingNow) = phase {
                    phase = .waiting(remaining: status.work.remaining, switchingNow: switchingNow)
                }
                // A Host that did not take the request (it was still starting) is asked again; one too old to finish first is not.
                if !status.retiring, !idleUnsupported { await askToRetireWhenIdle() }
            } catch {
                if !isHostAlive() { break }
            }
            await sleep(timing.pollInterval)
            if !isHostAlive() { break }
        }
        guard !Task.isCancelled else { return }
        phase = .attaching
        await attach()
        guard !Task.isCancelled else { return }
        run = nil
        phase = nil
    }
}

extension PickyHostHandoverCoordinator {
    /// `retireHost idle`. A Host built before the version handover answers `notSupported`: it cannot finish first, so it is retired
    /// now, which is what the app did with such a Host before (stop it, start this build's; the restart recovery picks up the work).
    fileprivate func askToRetireWhenIdle() async {
        do {
            try await host.retireHost(when: .idle, runId: retiringRunId)
        } catch let PickyHostClientError.host(code, _, _, _) where code == .unknown("notSupported") {
            pickyHostHandoverLog("the old Host cannot finish its work first; retiring it now")
            idleUnsupported = true
            if case .waiting(let remaining, _) = phase { phase = .waiting(remaining: remaining, switchingNow: true) }
            do {
                try await host.retireHost(when: .now, runId: retiringRunId)
            } catch {
                pickyHostHandoverLog("retireHost now failed: \(error)")
                // The button comes back so the user can try again, as after a failed "Switch now".
                if isHostAlive(), case .waiting(let left, true) = phase { phase = .waiting(remaining: left, switchingNow: false) }
            }
        } catch {
            pickyHostHandoverLog("retireHost idle failed: \(error)")
        }
    }
}

private func pickyHostHandoverLog(_ message: String) {
    PickyLog.notice(.daemonLauncher, prefix: "🔁 Picky host handover —", message: message)
}
