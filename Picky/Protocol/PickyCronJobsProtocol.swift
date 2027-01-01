//
//  PickyCronJobsProtocol.swift
//  Picky
//
//  Wire models for Cron job changes from the Hub calendar, mirroring
//  `agentd/src/features/cron-jobs/schema.ts`. The calendar reads Cron's job
//  list directly; the primary daemon applies a deletion through the lock the
//  Cron extension itself uses.
//

import Foundation

/// Payload of `cronJobCommandResult`, the daemon's answer to one Cron job command.
nonisolated struct PickyCronJobCommandResult: Decodable, Equatable {
    let commandId: String
    let ok: Bool
    /// Raw string so a newer daemon's unknown code decodes as a generic failure.
    let errorCode: String?
    @PickyDaemonErrorText var errorMessage: String?
}

extension PickyCommandEnvelope {
    /// Deletes one Cron job, whatever its scope. Its prompt file, run logs, and linked conversation stay.
    static func removeCronJob(id: String) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(type: .removeCronJob)
        command.cronJobId = id
        return command
    }
}
