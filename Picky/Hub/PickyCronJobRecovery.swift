//
//  PickyCronJobRecovery.swift
//  Picky
//
//  What the Hub calendar offers for a Cron job that cannot run (`PickyCronJobBlocker`):
//  ask the main agent for the cause, recreate a deleted working folder, or delete the
//  job. Deletion goes through the primary daemon, which takes the Cron extension's
//  own store lock; the folder is created here because it touches nothing Cron owns.
//

import Foundation

/// Per-job progress of a recovery action, kept by the calendar page.
enum PickyCronJobRecoveryState: Equatable {
    case working
    /// The folder exists now. The job stays flagged until Cron's next check passes.
    case folderCreated(Date)
    case failed(String)
}

/// The calendar's recovery controls. Absent where nothing can act (render galleries, tests).
struct PickyCronJobRecoveryActions {
    /// The main agent's current name, for the ask button.
    let agentName: String
    let states: [String: PickyCronJobRecoveryState]
    let ask: (PickyCronJobPresentation) -> Void
    let createFolder: (PickyCronJobPresentation) -> Void
    let delete: (PickyCronJobPresentation) -> Void

    /// The note to show for `job`. A folder-created note lasts until Cron checks the job again.
    func state(for job: PickyCronJobPresentation) -> PickyCronJobRecoveryState? {
        guard let state = states[job.id] else { return nil }
        if case .folderCreated(let createdAt) = state, let checked = job.blocker?.lastCheck, checked > createdAt { return nil }
        return state
    }
}

enum PickyCronJobRecovery {
    enum FolderError: Error, Equatable {
        case notMissing
        case failed(String)
    }

    /// Creates the job's missing working folder, and nothing else: no file inside it is restored.
    static func createMissingFolder(for job: PickyCronJobPresentation, fileManager: FileManager = .default) -> Result<Void, FolderError> {
        guard job.blocker?.reason == .missingFolder, let cwd = job.blocker?.cwd, cwd.hasPrefix("/") else { return .failure(.notMissing) }
        var isDirectory: ObjCBool = false
        if fileManager.fileExists(atPath: cwd, isDirectory: &isDirectory) {
            return isDirectory.boolValue ? .success(()) : .failure(.failed(L10n.t("hub.calendar.blocked.folderIsFile")))
        }
        do {
            try fileManager.createDirectory(atPath: cwd, withIntermediateDirectories: true)
            return .success(())
        } catch {
            return .failure(.failed(error.localizedDescription))
        }
    }

    /// The message the ask button sends to the main conversation. The request is localized; the
    /// facts are Cron's own field names and values so the agent can find them in `jobs.json`.
    static func askMessage(for job: PickyCronJobPresentation, cronDirectory: URL) -> String {
        var facts = ["- job: \(job.id)"]
        if job.name != job.id { facts.append("- name: \(job.name)") }
        if let target = job.sessionTarget {
            facts.append("- scope: session")
            if let file = target.sessionFile { facts.append("- sessionFile: \(file)") }
        }
        if let schedule = job.scheduleText { facts.append("- schedule: \(schedule)\(job.once == true ? " (once)" : "")") }
        if let blocker = job.blocker {
            if let cwd = blocker.cwd {
                facts.append("- cwd: \(cwd)\(blocker.reason == .missingFolder ? " (missing: Picky could not find this folder)" : "")")
            }
            if let command = blocker.guardCommand { facts.append("- guard: \(command)") }
            if let error = blocker.lastError { facts.append("- lastGuardError: \(error)") }
            if blocker.streak > 0 { facts.append("- guardErrorStreak: \(blocker.streak)") }
            if let since = blocker.since { facts.append("- guardErrorSince: \(since.ISO8601Format())") }
            if let checked = blocker.lastCheck { facts.append("- lastGuardAt: \(checked.ISO8601Format())") }
        }
        facts.append("- lastRunAt: \(job.lastRunAt?.ISO8601Format() ?? "none")")
        if let prompt = job.promptFile { facts.append("- promptFile: \(prompt)") }
        facts.append("- jobs: \(cronDirectory.appendingPathComponent("jobs.json").path)")
        facts.append("- daemonLog: \(cronDirectory.appendingPathComponent("daemon.log").path)")
        return L10n.t("hub.calendar.blocked.ask.request") + "\n\n" + facts.joined(separator: "\n")
    }

    /// User-facing text for a failed deletion.
    static func deletionFailure(_ failure: PickyCronJobClient.Failure) -> String {
        switch failure {
        case .rejected(let code, let detail):
            switch code {
            case "running": return L10n.t("hub.calendar.blocked.deleteRunning")
            case "notFound": return L10n.t("hub.calendar.blocked.deleteGone")
            default: return L10n.t("hub.calendar.blocked.deleteFailed", detail)
            }
        case .timedOut, .disconnected: return L10n.t("hub.calendar.blocked.deleteFailed", L10n.t("hub.calendar.blocked.daemonUnavailable"))
        case .failed(let detail): return L10n.t("hub.calendar.blocked.deleteFailed", detail)
        }
    }
}

/// Sends a Cron job command to the primary daemon and waits for its `cronJobCommandResult`.
enum PickyCronJobClient {
    enum Failure: Error, Equatable {
        case rejected(code: String?, detail: String)
        case timedOut
        case disconnected
        case failed(String)
    }

    static func remove(id: String, client: any PickyAgentClient, timeoutNanoseconds: UInt64 = 30_000_000_000) async -> Result<Void, Failure> {
        let command = PickyCommandEnvelope.removeCronJob(id: id)
        // Subscribe before sending so a fast reply cannot be missed.
        let stream = await client.events
        let commandID = command.id
        do {
            try await client.send(command)
            return try await withThrowingTaskGroup(of: Result<Void, Failure>.self) { group in
                defer { group.cancelAll() }
                group.addTask {
                    for await clientEvent in stream {
                        switch clientEvent {
                        case .protocolEvent(let envelope):
                            guard case .cronJobCommandResult(let result) = envelope.event, result.commandId == commandID else { continue }
                            return result.ok ? .success(()) : .failure(.rejected(code: result.errorCode, detail: result.errorMessage ?? "Cron job change failed."))
                        case .disconnected:
                            return .failure(.disconnected)
                        case .connected, .sessionProjectionBootstrapCompletion, .recoverableError:
                            continue
                        }
                    }
                    return .failure(.disconnected)
                }
                group.addTask {
                    try await Task.sleep(nanoseconds: timeoutNanoseconds)
                    return .failure(.timedOut)
                }
                return try await group.next() ?? .failure(.disconnected)
            }
        } catch {
            return .failure(.failed(error.localizedDescription))
        }
    }
}
