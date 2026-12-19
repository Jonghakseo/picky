import type { WebSocket } from "ws";
import { ScheduledTaskBusyError, ScheduledTaskCancelledError, ScheduledTaskTimeoutError, SCHEDULED_TASK_TIMEOUT_MS, type ScheduledTaskOutcome, type ScheduledTaskRequest } from "../../application/scheduled-tasks.js";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";

/** What the wire needs of `ScheduledTaskRunner`. Primary daemon only: it runs a scheduled job in a Task worker for the Cron daemon's runner. */
export interface ScheduledRunsPort {
  available(): boolean;
  run(request: ScheduledTaskRequest, signal?: AbortSignal): Promise<ScheduledTaskOutcome>;
}

export interface ScheduledRunsFeatureContext {
  socket: WebSocket;
  /** The primary's runner. Absent on child daemons and with the mock runtime. */
  scheduledTasks?: ScheduledRunsPort;
  send: (socket: WebSocket, event: EventPayload) => void;
}

/** The daemon stops its own run at its bound; the primary's is the backstop for a runner that could not. */
export const SCHEDULED_RUN_TIMEOUT_GRACE_MS = 30_000;

/** Answers the asking socket only. A socket that closes before the answer stops the Task: that is how the scheduler cancels a run. */
export function scheduledRunsCommandHandlers(ctx: ScheduledRunsFeatureContext): CommandHandlersFor<"runScheduledJob"> {
  return {
    runScheduledJob: async (command) => {
      const answer = (fields: Omit<Extract<EventPayload, { type: "scheduledJobResult" }>, "type" | "commandId">): void => {
        ctx.send(ctx.socket, { type: "scheduledJobResult", commandId: command.id, ...fields });
      };
      if (!ctx.scheduledTasks?.available()) {
        answer({ ok: false, unavailable: true, error: "Scheduled jobs cannot run as Tasks on this daemon right now." });
        return;
      }
      const abort = new AbortController();
      const onClose = (): void => abort.abort();
      ctx.socket.once("close", onClose);
      try {
        const outcome = await ctx.scheduledTasks.run({
          jobId: command.jobId,
          prompt: command.prompt,
          cwd: command.cwd,
          timeoutMs: (command.timeoutMs ?? SCHEDULED_TASK_TIMEOUT_MS) + SCHEDULED_RUN_TIMEOUT_GRACE_MS,
          ...(command.model ? { model: command.model } : {}),
        }, abort.signal);
        answer({ ok: true, ...outcome });
      } catch (error) {
        const reason = error instanceof ScheduledTaskBusyError ? "busy" as const
          : error instanceof ScheduledTaskTimeoutError ? "timeout" as const
          : error instanceof ScheduledTaskCancelledError ? "cancelled" as const
          : "error" as const;
        answer({ ok: false, reason, error: error instanceof Error && error.message ? error.message : String(error) });
      } finally {
        ctx.socket.off("close", onClose);
      }
    },
  };
}
