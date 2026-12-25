/** The calendar's jobs: client-core's list of them, with the runs of the period that is shown (`PickyCronJobReader.readCalendar`). */
import type { Span } from "@ui/hub/calendar/model/days";
import type { Instructions, JobsRead, RecoveryState } from "@ui/hub/calendar/model/types";
import { t } from "@ui/i18n";
import type { CommandFailure, CommandValue, CronJobsSnapshot } from "../../../../client-core/src/page/protocol";
import type { HubHost } from "../host";
import { failureText } from "./home";

export type PeriodRuns = ReadonlyMap<string, CommandValue<"cron.runs">["jobs"][number]>;

export function calendarJobs({ state, jobs }: CronJobsSnapshot, runs: PeriodRuns): JobsRead {
  if (state !== "jobs") return { kind: state };
  return { kind: "jobs", jobs: jobs.map((job) => {
    const read = runs.get(job.id);
    return { ...job, executions: read?.executions ?? [], ...(read?.isTruncated ? { isHistoryTruncated: true } : {}) };
  }) };
}

/** Undefined when the Host did not say: what was shown stays. */
export async function readRuns({ source }: Pick<HubHost, "source">, { start, end }: Span): Promise<PeriodRuns | undefined> {
  const outcome = await source.command("cron.runs", { from: new Date(start).toISOString(), to: new Date(end).toISOString() });
  return outcome.ok ? new Map(outcome.value.jobs.map((job) => [job.jobId, job])) : undefined;
}

export async function readInstructions({ source }: Pick<HubHost, "source">, jobId: string, ranAt: number | undefined): Promise<Instructions> {
  const outcome = await source.command("cron.instructions", { jobId, ...(ranAt === undefined ? {} : { ranAt: new Date(ranAt).toISOString() }) });
  if (!outcome.ok) return { kind: "unreadable" };
  return outcome.value.state === "loaded" ? { kind: "loaded", text: outcome.value.text, isHistorical: outcome.value.isHistorical } : { kind: outcome.value.state };
}

export async function createJobFolder({ source }: Pick<HubHost, "source">, jobId: string, now: () => number = Date.now): Promise<RecoveryState> {
  const outcome = await source.command("cron.createFolder", { jobId });
  return outcome.ok ? { kind: "folderCreated", at: now() } : { kind: "failed", message: t("hub.calendar.blocked.folderFailed", folderFailure(outcome.error)) };
}

const folderFailure = (error: CommandFailure): string => (error.code === "cronJobFolderIsFile" ? t("hub.calendar.blocked.folderIsFile") : error.code.startsWith("cronJobFolder") ? error.message : failureText(error));
