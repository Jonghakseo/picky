/** What the calendar offers for a job that cannot run (`PickyCronJobRecovery`). */
import { t } from "../../../i18n";
import type { CronJob, RecoveryState } from "./types";

/** "Folder created" stays until Cron has checked the job again. */
export function shownRecovery(state: RecoveryState | undefined, { blocker }: CronJob): RecoveryState | undefined {
  return state?.kind === "folderCreated" && blocker?.lastCheck !== undefined && blocker.lastCheck > state.at ? undefined : state;
}

/** POSIX, a drive (`C:\\`), and a share (`\\\\server`). */
const isAbsolutePath = (path: string): boolean => /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(path);
/** Only a missing folder is made again, and nothing in it is brought back. */
export const canCreateFolder = ({ blocker }: CronJob): boolean => blocker?.reason === "missingFolder" && blocker.cwd !== undefined && isAbsolutePath(blocker.cwd);

const iso = (at: number): string => new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");

/** The request is in the user's language; the facts keep Cron's own names, so the agent finds them in `jobs.json`. */
export function askMessage(job: CronJob, cronFolder: string): string {
  const { blocker } = job;
  const separator = cronFolder.includes("\\") ? "\\" : "/";
  const schedule = job.schedule || job.runAtText;
  const facts: (string | false | undefined)[] = [
    `job: ${job.id}`,
    job.name !== job.id && `name: ${job.name}`,
    job.session && "scope: session",
    job.session?.sessionFile && `sessionFile: ${job.session.sessionFile}`,
    schedule && `schedule: ${schedule}${job.once ? " (once)" : ""}`,
    blocker?.cwd && `cwd: ${blocker.cwd}${blocker.reason === "missingFolder" ? " (missing: Picky could not find this folder)" : ""}`,
    blocker?.guardCommand && `guard: ${blocker.guardCommand}`,
    blocker?.lastError && `lastGuardError: ${blocker.lastError}`,
    blocker && blocker.streak > 0 && `guardErrorStreak: ${blocker.streak}`,
    blocker?.since !== undefined && `guardErrorSince: ${iso(blocker.since)}`,
    blocker?.lastCheck !== undefined && `lastGuardAt: ${iso(blocker.lastCheck)}`,
    `lastRunAt: ${job.lastRunAt === undefined ? "none" : iso(job.lastRunAt)}`,
    job.promptFile && `promptFile: ${job.promptFile}`,
    `jobs: ${cronFolder}${separator}jobs.json`,
    `daemonLog: ${cronFolder}${separator}daemon.log`,
  ];
  return `${t("hub.calendar.blocked.ask.request")}\n\n${facts.filter(Boolean).map((fact) => `- ${fact}`).join("\n")}`;
}

/** The daemon's answer to a deletion (`cronJobCommandResult.errorCode`), or why there was none. */
export type DeletionFailure = { kind: "refused"; code?: string; detail: string } | { kind: "noAnswer" } | { kind: "failed"; detail: string };
export function deletionFailureText(failure: DeletionFailure): string {
  if (failure.kind === "refused" && failure.code === "running") return t("hub.calendar.blocked.deleteRunning");
  if (failure.kind === "refused" && failure.code === "notFound") return t("hub.calendar.blocked.deleteGone");
  return t("hub.calendar.blocked.deleteFailed", failure.kind === "noAnswer" ? t("hub.calendar.blocked.daemonUnavailable") : failure.detail);
}
