import type { WebSocket } from "ws";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import type { CronJobRemovalOutcome } from "./cron-job-store.js";

export type CronJobsCommandType = "removeCronJob";

/** Cron's store as the primary daemon sees it. */
export interface CronJobsPort {
  remove(jobId: string): Promise<CronJobRemovalOutcome>;
}

export interface CronJobsFeatureContext {
  socket: WebSocket;
  cronJobs?: CronJobsPort;
  send: (socket: WebSocket, event: EventPayload) => void;
}

/** Always answers with `cronJobCommandResult`, so the Hub never waits on a thrown handler. */
export function cronJobsCommandHandlers(ctx: CronJobsFeatureContext): CommandHandlersFor<CronJobsCommandType> {
  return {
    removeCronJob: async (command) => {
      let outcome: CronJobRemovalOutcome | { ok: false; code: "unavailable"; message: string };
      try {
        outcome = ctx.cronJobs
          ? await ctx.cronJobs.remove(command.cronJobId)
          : { ok: false, code: "unavailable", message: "Cron jobs cannot be changed from this daemon" };
      } catch (error) {
        outcome = { ok: false, code: "unavailable", message: error instanceof Error ? error.message : String(error) };
      }
      ctx.send(ctx.socket, outcome.ok
        ? { type: "cronJobCommandResult", commandId: command.id, ok: true }
        : { type: "cronJobCommandResult", commandId: command.id, ok: false, errorCode: outcome.code, errorMessage: outcome.message });
    },
  };
}
