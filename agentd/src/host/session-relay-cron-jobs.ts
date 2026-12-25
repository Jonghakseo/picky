import { CRON_JOBS_CAPABILITY, CRON_JOBS_COMMAND_TYPES, CronJobsCommandSchema, type CronJobsCommand } from "./cron-jobs/cron-jobs-protocol.js";
import type { CronJobsClient, CronJobsService } from "./cron-jobs/cron-jobs-service.js";
import type { HostProtocol } from "./session-relay.js";

/** One session connection's side of the scheduled jobs. */
export function cronJobsProtocol(service: CronJobsService | undefined, port: { send(body: Record<string, unknown>): void; sendError(commandId: string, code: string, message: string): void }): HostProtocol {
  const client: CronJobsClient = {
    sendCronJobsSnapshot: (snapshot, commandId) => port.send({ type: "cronJobsSnapshot", ...(commandId ? { commandId } : {}), ...snapshot }),
    sendCronJobsResult: (commandId, result) => port.send({ type: "cronJobsResult", commandId, result }),
    ackCronJobsCommand: (commandId) => port.send({ type: "ack", commandId }),
    failCronJobsCommand: (commandId, code, message) => port.sendError(commandId, code, message),
  };
  return {
    capability: CRON_JOBS_CAPABILITY,
    types: CRON_JOBS_COMMAND_TYPES,
    notRegisteredCode: "cronJobsNotRegistered",
    schema: CronJobsCommandSchema,
    served: service !== undefined,
    attach: () => service?.attach(client),
    detach: () => service?.detach(client),
    handle: (command) => void service?.handle(client, command as CronJobsCommand),
  };
}
