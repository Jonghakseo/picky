/** The Statistics and Dashboard pages' questions to the primary daemon. */
import { z } from "zod";
import type { HostCommand, HostFrame } from "../host/host-client";
import type { CommandName, HubStatisticsSnapshot, MainAgentModel, UsageLimits } from "../page/protocol";
import { ask, CommandRefusal, Nothing, unlessCancelled, type CommandContext, type Rows } from "./context";

/** The page gives up after 30 s with words of its own (`statistics/loader.ts`, `PickyUsageLimitsStore`). */
const TIMEOUT_MS = 35_000;

export const STATISTICS_ROWS: Rows<Extract<CommandName, `statistics.${string}` | `usage.${string}` | `hubActivity.${string}` | "main.models">> = {
  "statistics.read": {
    args: Nothing,
    run: async (_args, context, signal) => statisticsOf(await ask(context, { type: "getHubStatistics" }, { signal, reply: "hubStatisticsResult", timeoutMs: TIMEOUT_MS })),
  },
  "statistics.reset": { args: Nothing, run: async (_args, context) => statisticsOf(await change(context, { type: "resetHubStatistics" })) },
  "statistics.configure": {
    args: z.object({ classificationEnabled: z.boolean() }),
    run: async (args, context) => statisticsOf(await change(context, { type: "configureHubStatistics", ...args })),
  },
  "usage.limits": {
    args: z.object({ force: z.boolean().optional() }),
    run: async (args, context, signal) => snapshotOf<UsageLimits>(await ask(context, { type: "getUsageLimits", ...args }, { signal, reply: "usageLimitsResult", timeoutMs: TIMEOUT_MS }), "limitsFailed"),
  },
  "main.models": {
    args: Nothing,
    run: async (_args, context, signal) => {
      // The answer names no command.
      const answer = context.host.request({ type: "listMainAgentModels" }, { timeoutMs: TIMEOUT_MS, matches: ({ type }) => type === "mainAgentModelsSnapshot" });
      const { models } = await unlessCancelled(answer, signal) as HostFrame & { models: MainAgentModel[] };
      return { models };
    },
  },
  "hubActivity.reviewComments": {
    args: z.object({ count: z.number().int().min(1).max(10_000) }),
    run: async ({ count }, context) => {
      context.hubRecords.activity.record("reviewComment", count);
      return null;
    },
  },
};

/** Not `ask`: without an answer it may have been done. */
const change = (context: CommandContext, command: HostCommand): Promise<HostFrame> => context.host.request(command, { timeoutMs: TIMEOUT_MS });
const statisticsOf = (frame: HostFrame): HubStatisticsSnapshot => snapshotOf(frame, "statisticsFailed");

function snapshotOf<Snapshot>(frame: HostFrame, code: string): Snapshot {
  const { ok, snapshot, errorMessage } = frame as HostFrame & { ok?: boolean; snapshot?: Snapshot; errorMessage?: string | null };
  if (ok !== true || !snapshot) throw new CommandRefusal(code, errorMessage ?? "");
  return snapshot;
}
