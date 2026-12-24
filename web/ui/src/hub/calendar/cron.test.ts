/** Cron's jobs on the calendar (`PickyCronCalendarProjectionTests`, `...PresentationTests`, `...LaneTests`, `PickyCronJobRecoveryTests`). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { setLocale } from "../../i18n";
import { shownDays, spanOf, type Span } from "./model/days";
import { blockerSummary, groupRuns, jobTitle, orderedJobs, runOutcome, runText, scheduleText, setupLine } from "./model/jobs";
import { cellCounts, cellText, daySummary, emptyCell, layoutJobs, plannedNumber, rowHasFailed, rowTitle, type CronLayout, type LaneCell } from "./model/lane";
import { projectRuns, type Occurrence, type Projection } from "./model/projection";
import { askMessage, canCreateFolder, deletionFailureText, shownRecovery } from "./model/recovery";
import type { CronJob, CronPackage, JobBlocker } from "./model/types";

const zone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "UTC";
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});
afterAll(() => { process.env.TZ = zone; });
function inZone<Result>(name: string, run: () => Result): Result {
  process.env.TZ = name;
  try { return run(); } finally { process.env.TZ = "UTC"; }
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ms = (text: string): number => Date.parse(text);
const iso = (at: number): string => new Date(at).toISOString().replace(":00.000Z", "Z");
const spaces = (text: string): string => text.replaceAll("\u202f", " ");
const job = (id: string, part: Partial<CronJob> = {}): CronJob => ({ id, name: id, status: "active", isEnabled: true, executions: [], ...part });
const span = (start: string, end: string): Span => ({ start: ms(start), end: ms(end) });
const now = ms("2026-09-18T00:00:00Z");
const project = (jobs: CronJob[], { period = span("2026-09-17T00:00:00Z", "2026-09-23T00:00:00Z"), limit = 500 } = {}): Projection => projectRuns(jobs, period, now, limit);
const times = ({ occurrences }: Projection): string[] => occurrences.map(({ at }) => iso(at));
const ids = ({ occurrences }: Projection): string[] => occurrences.map((run) => run.job.id);
const kinds = ({ occurrences }: Projection): string[] => occurrences.map(({ kind }) => kind);
const minutely = { schedule: "* * * * *" };

describe("when jobs run", () => {
  // parity: P10-262
  it("follows weekdays from Cron's next run on and makes no history up", () => {
    const weekday = job("weekday", { schedule: "0 9 * * 1-5", lastRunAt: ms("2026-09-17T00:00:00Z"), nextRunAt: ms("2026-09-18T00:15:00Z") });
    const result = inZone("Asia/Seoul", () => project([weekday], { period: span("2026-09-14T00:00:00Z", "2026-09-23T00:00:00Z") }));
    expect(times(result)).toEqual(["2026-09-17T00:00Z", "2026-09-18T00:15Z", "2026-09-21T00:00Z", "2026-09-22T00:00Z"]);
    expect(kinds(result)).toEqual(["actual", "next", "projected", "projected"]);
  });

  // parity: P10-262
  it("runs a one-time job once, and a job that is off never again", () => {
    const result = project([
      job("at", { runAtText: "2026-09-19T12:00:00Z", once: true }), job("once-cron", { schedule: "0 9 * * *", once: true, nextRunAt: ms("2026-09-19T09:00:00Z") }),
      job("disabled", { isEnabled: false, ...minutely, lastRunAt: ms("2026-09-17T12:00:00Z"), completedAt: ms("2026-09-17T12:05:00Z"), nextRunAt: ms("2026-09-19T10:00:00Z") }),
    ]);
    expect(ids(result)).toEqual(["disabled", "once-cron", "at"]);
    expect(kinds(result)).toEqual(["actual", "next", "next"]);
  });

  // parity: P10-228
  it("names the rules it cannot read and keeps the time Cron wrote down", () => {
    const result = project([job("named", { schedule: "0 9 * * MON", nextRunAt: ms("2026-09-19T09:00:00Z") }), job("seconds", { schedule: "0 0 9 * * *" }), job("zero-step", { schedule: "*/0 * * * *" }), job("weekday-seven", { schedule: "0 9 * * 7" })]);
    expect([...result.unsupported]).toEqual(["named", "seconds", "zero-step", "weekday-seven"]);
    expect([ids(result), kinds(result)]).toEqual([["named"], ["next"]]);
  });

  // parity: P10-262
  it("needs the day of the month and the weekday to match, with lists, ranges and steps", () => {
    expect(times(project([job("and", { schedule: "0,30 9-10/1 21 9 1" })], { period: span("2026-09-17T00:00:00Z", "2026-10-01T00:00:00Z") }))).toEqual(["2026-09-21T09:00Z", "2026-09-21T09:30Z", "2026-09-21T10:00Z", "2026-09-21T10:30Z"]);
  });

  // parity: P10-262
  it("skips the hour spring leaves out and takes the first of the two in autumn", () => {
    const run = (schedule: string, from: string, to: string): string[] => inZone("America/New_York", () => projectRuns([job("j", { schedule })], span(from, to), ms(from)).occurrences.map(({ at }) => iso(at)));
    expect(run("30 2 * * *", "2026-03-08T00:00:00Z", "2026-03-10T00:00:00Z")).toEqual(["2026-03-09T06:30Z"]);
    expect(run("30 1 * * *", "2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z")).toEqual(["2026-11-01T05:30Z"]);
  });

  // parity: P10-263
  it("keeps the next run and the newest recorded ones when there are too many", () => {
    const executions = Array.from({ length: 10 }, (_, index) => ({ at: ms("2026-09-17T00:00:00Z") + index * 60_000, exitCode: 0 }));
    const result = project([job("busy", { nextRunAt: ms("2026-09-19T09:00:00Z"), executions })], { limit: 2 });
    expect([result.isTruncated, kinds(result), iso(result.occurrences[0]!.at)]).toEqual([true, ["actual", "next"], "2026-09-17T00:09Z"]);
    const crowded = project([job("minute", minutely), job("tomorrow", { runAtText: "2026-09-19T12:00:00Z" }), job("history", { isEnabled: false, executions: [{ at: ms("2026-09-19T10:00:00Z"), exitCode: 2 }] })], { limit: 3 });
    expect([ids(crowded), crowded.isTruncated]).toEqual([["minute", "history", "tomorrow"], true]);
  });

  // parity: P10-263
  it("bounds a month of a job that runs every minute, in time order over all jobs", () => {
    const period = span("2026-09-17T00:00:00Z", "2026-10-18T00:00:00Z");
    const result = project([job("minute", minutely), job("early", { runAtText: "2026-09-18T00:00:30Z" })], { period, limit: 5 });
    expect([result.isTruncated, result.occurrences.length, result.occurrences[0]!.job.id, iso(result.occurrences[4]!.at)]).toEqual([true, 5, "early", "2026-09-18T00:04Z"]);
    expect(project([job("minute", minutely)], { limit: 0 })).toMatchObject({ isTruncated: true, occurrences: [] });
    expect(project([], { limit: 0 }).isTruncated).toBe(false);
  });

  // parity: P10-263
  it("shows 500 runs in a month and 5,000 in a week, and follows a rule for ten years", () => {
    const jobs = [job("a", minutely), job("b", minutely)];
    const shown = (mode: "week" | "month") => {
      const days = shownDays(mode, now);
      return layoutJobs(jobs, mode, days, spanOf(days), spanOf(days).start).occurrences.length;
    };
    expect([shown("month"), shown("week")]).toEqual([500, 5_000]);
    // The next Monday that is a February 29 comes in 2044.
    const leapDay = (from: string) => times(project([job("leap", { schedule: "0 9 29 2 1" })], { period: span(from, "2045-01-01T00:00:00Z") }));
    expect([leapDay("2026-09-17T00:00:00Z"), leapDay("2040-01-01T00:00:00Z")]).toEqual([[], ["2044-02-29T09:00Z"]]);
  });

  it("shares one limit among hundreds of jobs, whatever their order", () => {
    const names = Array.from({ length: 300 }, (_, index) => `job-${String(index).padStart(3, "0")}`);
    const jobs = [...names.map((id) => job(id, minutely)).reverse(), job("recorded", { isEnabled: false, lastRunAt: ms("2026-09-18T00:00:30Z") }), job("scheduled", { runAtText: "2026-09-18T00:01:30Z" })];
    const options = { period: span("2026-09-17T00:00:00Z", "2026-10-18T00:00:00Z") };
    const result = project(jobs, options);
    expect([result.isTruncated, result.occurrences.length]).toEqual([true, 500]);
    expect(ids(result).slice(1, 301)).toEqual(names);
    expect([ids(result)[0], ids(result)[301], ids(result)[499], times(result)[499]]).toEqual(["recorded", "scheduled", "job-197", "2026-09-18T00:02Z"]);
    expect(ids(project([...jobs].reverse(), options))).toEqual(ids(result));
  });

  it("is not cut when everything just fits, and does not repeat Cron's next run", () => {
    const next = { ...minutely, nextRunAt: ms("2026-09-18T00:01:00Z") };
    const period = span("2026-09-17T00:00:00Z", "2026-09-18T00:03:00Z");
    const exact = project([job("b", next), job("a", next)], { period, limit: 4 });
    expect([exact.isTruncated, ids(exact), kinds(exact)]).toEqual([false, ["a", "b", "a", "b"], ["next", "next", "projected", "projected"]]);
    const limited = project([job("b", next), job("a", next)], { period, limit: 3 });
    expect([limited.isTruncated, limited.occurrences.map(({ id }) => id)]).toEqual([true, exact.occurrences.slice(0, 3).map(({ id }) => id)]);
  });

  it("leaves out the end of the period and dates that never come", () => {
    const result = project([job("impossible", { schedule: "0 9 31 2 *" }), job("completed", { isEnabled: false, completedAt: ms("2026-09-17T00:00:00Z") }), job("end", { runAtText: "2026-09-23T00:00:00Z" })]);
    expect([ids(result), kinds(result), result.unsupported.size, result.isTruncated]).toEqual([["completed"], ["actual"], 0, false]);
  });
});

const monday = ms("2026-11-02T00:00:00Z");
const at = (day: number, hour: number): number => monday + day * DAY + hour * HOUR;
/** Thursday evening. */
const thursday = at(3, 18.75);
const ran = (...runs: [hour: number, exitCode?: number][]): Partial<CronJob> => ({ executions: runs.map(([hour, exitCode]) => ({ at: monday + hour * HOUR, ...(exitCode === undefined ? {} : { exitCode }) })) });
const week = (jobs: CronJob[]): CronLayout => layoutJobs(jobs, "week", shownDays("week", monday), spanOf(shownDays("week", monday)), thursday);
const cell = ({ lane }: CronLayout, id: string, day: number): LaneCell | undefined => lane!.rows.find((row) => row.id === id || row.job?.id === id)?.cells.get(at(day, 0));
const blocker = (part: Partial<JobBlocker> = {}): JobBlocker => ({ reason: "missingFolder", cwd: "/gone", streak: 0, ...part });

describe("the jobs lane", () => {
  // parity: P10-257, P10-259
  it("counts what went to a conversation apart from what completed or failed", () => {
    const result = week([job("backup", { schedule: "30 10,20 * * *", ...ran([10.5, 0], [20.5, 0], [34.5, 0], [44.5, 124]) }), job("pr-watch", { schedule: "*/10 9-19 * * 1-5", session: {}, ...ran([14.3], [14.8], [33]) })]);
    expect([cell(result, "backup", 0)?.counts.succeeded, cell(result, "backup", 1)?.counts, cell(result, "pr-watch", 0)?.counts]).toEqual([2, { succeeded: 1, failed: 1, delivered: 0, executed: 0 }, { succeeded: 0, failed: 0, delivered: 2, executed: 0 }]);
    expect(result.lane).toMatchObject({ failureCount: 1, runCount: 7, jobCount: 2 });
    expect(result.lane!.rows.filter(rowHasFailed).map(({ job: failed }) => failed?.id)).toEqual(["backup"]);
    const friday = cell(result, "pr-watch", 4)!;
    expect([friday.planned, plannedNumber(friday), plannedNumber(cell(result, "backup", 4)!)]).toEqual([66, undefined, 2]);
  });

  // parity: P10-260
  it("reads a passed day of a checking job without a run as checked only", () => {
    const created = { createdAt: at(-30, 0) };
    const result = week([job("mail-watch", { schedule: "*/10 * * * *", hasGuard: true, ...created, ...ran([31.5, 0]) }), job("report", { schedule: "0 9 * * 1-5", ...created })]);
    expect([cell(result, "mail-watch", 0)?.isCheckedOnly, cell(result, "mail-watch", 1)?.isCheckedOnly, cell(result, "report", 0)]).toEqual([true, false, undefined]);
    expect(cellText(cell(result, "mail-watch", 0)!)).toBe("Its check found nothing to do, so it didn't run");
  });

  // parity: P10-260
  it("marks a run on a day its rule does not name", () => {
    const result = week([job("weekly-review", { schedule: "0 14 * * 0", ...ran([32.5, 0]) })]);
    expect([cell(result, "weekly-review", 1)?.isOffSchedule, cell(result, "weekly-review", 6)?.planned, cell(result, "weekly-review", 6)?.isOffSchedule]).toEqual([true, 1, false]);
  });

  // parity: P10-258
  it("gives one-time jobs one row, after the repeating ones", () => {
    const result = week([job("reminder", { once: true, ...ran([38]) }), job("daily", { schedule: "0 9 * * *", ...ran([9, 0]) }), job("deploy-check", { once: true, session: {}, ...ran([39]) }), job("later", { once: true, nextRunAt: at(4, 10) })]);
    expect(result.lane!.rows.map((row) => [row.id, rowTitle(row)])).toEqual([["job:daily", "daily"], ["one-time", "One-time jobs \u00b7 3"]]);
    expect([cell(result, "one-time", 1)?.counts, cell(result, "one-time", 4)?.planned, result.lane!.jobCount]).toEqual([{ succeeded: 0, failed: 0, delivered: 1, executed: 1 }, 1, 4]);
  });

  // parity: P10-258, P10-268
  it("leads with a job that cannot run, on the days since it began to fail", () => {
    const orphan = job("orphan", { schedule: "*/5 * * * *", nextRunAt: at(3, 19), blocker: blocker({ since: at(2, 9), lastCheck: at(3, 18) }) });
    const result = week([job("daily", { schedule: "0 9 * * *", ...ran([9, 0]) }), orphan]);
    expect(result.lane!.rows[0]!.job!.id).toBe("orphan");
    expect([1, 2, 3].map((day) => cell(result, "orphan", day)?.isBlocked)).toEqual([undefined, true, true]);
    expect([cell(result, "orphan", 5)?.planned, result.lane!.failureCount]).toEqual([0, 1]);
  });

  // parity: P10-259
  it("numbers every mark once a cell has several kinds", () => {
    const counted = (counts: Partial<LaneCell["counts"]>) => cellCounts({ ...emptyCell(), counts: { ...emptyCell().counts, ...counts } }).map(({ outcome, shown }) => [outcome, shown]);
    expect(counted({ succeeded: 1, delivered: 2, failed: 1 })).toEqual([["failed", 1], ["succeeded", 1], ["delivered", 2]]);
    expect(counted({ delivered: 1 })).toEqual([["delivered", undefined]]);
  });

  // parity: P10-265
  it("lists up to three times of a day and sums up more", () => {
    const result = week([job("few", { schedule: "0 9,20 * * *", ...ran([81, 0]) }), job("many", { schedule: "0 * * * *", ...ran([72, 0], [73, 1], [74, 0], [75, 0]) })]);
    expect(spaces(daySummary(cell(result, "few", 3)!))).toBe("9:00 AM Completed \u00b7 8:00 PM Scheduled");
    expect(spaces(daySummary(cell(result, "many", 3)!))).toBe("12:00 AM\u20133:00 AM \u00b7 Failed 1 \u00b7 Completed 3 \u00b7 Scheduled 5");
  });
});

describe("the month and the lists", () => {
  // parity: P10-245
  it("marks only days with a failure, and every day of a job that cannot run", () => {
    const days = shownDays("month", monday);
    const jobs = [job("daily", { schedule: "0 9 * * *", ...ran([9, 1], [10, 0]) }), job("orphan", { schedule: "*/5 * * * *", blocker: blocker({ since: at(2, 9) }) })];
    const result = layoutJobs(jobs, "month", days, spanOf(days), thursday);
    expect([...result.failuresByDay]).toEqual([[at(0, 0), 1], [at(2, 0), 1], [at(3, 0), 1]]);
    expect(result.lane).toBeUndefined();
  });

  // parity: P10-246
  it("folds a day's runs of a job without hiding a failure", () => {
    const run = (index: number, exitCode: number): Occurrence => ({ id: String(index), job: job("j"), at: index, kind: "actual", execution: { at: index, exitCode } });
    expect(groupRuns([run(0, 0), run(1, 0), run(2, 1)]).map(({ runs }) => runs.map(({ execution }) => execution!.exitCode))).toEqual([[0, 0], [1]]);
  });

  // parity: P10-259
  it("never calls a run without an exit code a success", () => {
    const run = (part: Partial<CronJob>, exitCode?: number): Occurrence => ({ id: "r", job: job("j", part), at: 0, kind: "actual", execution: { at: 0, ...(exitCode === undefined ? {} : { exitCode }) } });
    expect([run({}), run({ session: {} }), run({}, 0), run({ lastExitCode: 0 }, 1)].map(runOutcome)).toEqual(["executed", "delivered", "succeeded", "failed"]);
    expect(runText(run({}, 1))).toBe("Failed");
  });

  // parity: P10-264
  it("orders jobs: pending by next run, then finished by last run, repeating before one-time", () => {
    const base = ms("2026-09-18T02:00:00Z");
    const ordered = (jobs: CronJob[]): string[] => inZone("Asia/Seoul", () => orderedJobs(projectRuns(jobs, { start: base - 35 * HOUR, end: base + 13 * HOUR }, base).occurrences, base).map(({ id }) => id));
    const once = (id: string, hours: number, name = id): CronJob => (hours > 0 ? job(id, { name, once: true, nextRunAt: base + hours * HOUR }) : job(id, { name, once: true, status: "completed", isEnabled: false, lastRunAt: base + hours * HOUR, lastExitCode: 0 }));
    const past = (hours: number): Partial<CronJob> => ({ executions: [{ at: base - hours * HOUR, exitCode: 0 }] });
    expect(ordered([once("ran-earlier", -2), once("later", 5), once("ran-latest", -0.5), once("soon-b", 1, "B"), once("soon-a", 1, "A"), job("paused", { status: "disabled", isEnabled: false, schedule: "0 7 * * *", ...past(1) }), job("daily", { schedule: "0 6 * * *", ...past(2) })]))
      .toEqual(["daily", "paused", "soon-a", "soon-b", "later", "ran-latest", "ran-earlier"]);
    const due = (id: string, schedule: string, hours: number, part: Partial<CronJob> = {}): CronJob => job(id, { schedule, nextRunAt: base + hours * HOUR, ...part });
    expect(ordered([
      due("stale", "0 18 * * *", -3), due("due-soon", "0 12 * * *", 1), due("due-mid", "0 14 * * *", 3), due("failed-but-enabled", "0 22 * * *", 11, { status: "failed", lastRunAt: base - HOUR, lastExitCode: 1 }),
      job("stopped", { schedule: "0 7 * * *", status: "disabled", isEnabled: false, lastRunAt: base - HOUR / 2, lastExitCode: 0 }), due("blocked", "0 23 * * *", 12, { blocker: blocker() }),
      due("running", "0 21 * * *", 10, { status: "running" }),
    ])).toEqual(["blocked", "running", "due-soon", "due-mid", "stale", "failed-but-enabled", "stopped"]);
  });

  // parity: P10-261
  it("reads common rules as words and the rest as custom", () => {
    const words = (schedule: string): string => spaces(scheduleText({ schedule }));
    expect(["* * * * *", "*/15 * * * *", "5 * * * *", "30 10,20 * * *", "30 17 * * 1-5", "0 9 * * 6,0", "0 9 1 * *", "0 9 * * 2", "0 25 * * *", "0 9 * *"].map(words))
      .toEqual(["Every minute", "Every 15 minutes", "Hourly at minute 5", "Every day at 10:30 AM, 8:30 PM", "Weekdays at 5:30 PM", "Weekends at 9:00 AM", ...Array(4).fill("Custom recurrence")]);
    expect([scheduleText({}), scheduleText({ schedule: "0 9 * * *", once: true })]).toEqual(["One-time", "One-time"]);
    setLocale("ko");
    expect(words("30 17 * * 1-5")).toBe("\ud3c9\uc77c \uc624\ud6c4 5:30");
    setLocale("en");
  });

  it("names a job by its instructions when its own name is an identifier", () => {
    expect([jobTitle({ name: "Daily digest", promptTitle: "x" }), jobTitle({ name: "pr-watch", promptTitle: "Watch my PRs" }), jobTitle({ name: "daily_slack-backup" })]).toEqual(["Daily digest", "Watch my PRs", "daily slack backup"]);
  });
});

describe("while Cron is missing or a job cannot run", () => {
  // parity: P10-229, P11-185
  it("offers a retry only after a failed setup", () => {
    const line = (part: Partial<CronPackage>) => setupLine({ isInstalled: false, isBusy: false, conflicts: [], canRemoveConflicts: false, ...part });
    expect([line({}), line({ isBusy: true }), line({ isBusy: true, conflicts: ["/a/cron"] })].map(({ kind }) => kind)).toEqual(["settingUp", "settingUp", "settingUp"]);
    expect([line({ error: "npm failed" }), line({ error: "npm failed", isBusy: true })]).toEqual(Array(2).fill({ kind: "failed", error: "npm failed" }));
    expect(line({ conflicts: ["/a/cron"], canRemoveConflicts: true })).toEqual({ kind: "duplicate", paths: ["/a/cron"], canRemove: true });
  });

  const orphan = job("pr6128-watch", { name: "PR watch", schedule: "*/5 * * * *", promptFile: "/agent/cron/p.md", blocker: blocker({ guardCommand: "/tmp/guard.sh", lastError: "spawn /bin/sh ENOENT", streak: 311, since: ms("2026-10-28T04:00:00Z"), lastCheck: ms("2026-10-29T05:00:00Z") }) });

  // parity: P10-268
  it("says since when, how often, and that nothing ran", () => {
    expect(spaces(blockerSummary(orphan))).toBe("Failing since Oct 28, 4:00 AM \u00b7 311 in a row \u00b7 Last checked Oct 29, 5:00 AM \u00b7 No runs recorded");
    expect(blockerSummary({ ...orphan, blocker: blocker(), lastRunAt: 1 })).toBe("");
  });

  // parity: P10-269, P11-189
  it("asks the agent with the facts in Cron's own words", () => {
    const message = askMessage(orphan, "/agent/cron");
    expect(message.split("\n\n")[1]!.split("\n")).toEqual([
      "- job: pr6128-watch", "- name: PR watch", "- schedule: */5 * * * *", "- cwd: /gone (missing: Picky could not find this folder)", "- guard: /tmp/guard.sh", "- lastGuardError: spawn /bin/sh ENOENT", "- guardErrorStreak: 311",
      "- guardErrorSince: 2026-10-28T04:00:00Z", "- lastGuardAt: 2026-10-29T05:00:00Z", "- lastRunAt: none", "- promptFile: /agent/cron/p.md", "- jobs: /agent/cron/jobs.json", "- daemonLog: /agent/cron/daemon.log",
    ]);
    expect(askMessage(orphan, "C:\\agent\\cron")).toContain("- jobs: C:\\agent\\cron\\jobs.json");
  });

  // parity: P10-270
  it("makes a folder only when that is what is missing, on either system's paths", () => {
    const can = (part: Partial<JobBlocker>): boolean => canCreateFolder(job("j", { blocker: blocker(part) }));
    expect([can({}), can({ cwd: "C:\\work\\x" }), can({ cwd: "\\\\server\\x" }), can({ cwd: "relative/x" }), can({ reason: "failingGuard" })]).toEqual([true, true, true, false, false]);
  });

  // parity: P10-270
  it("keeps \"folder created\" until Cron has checked again", () => {
    const state = { kind: "folderCreated", at: 1_000 } as const;
    expect(shownRecovery(state, job("j", { blocker: blocker({ lastCheck: 940 }) }))).toBe(state);
    expect(shownRecovery(state, job("j", { blocker: blocker({ lastCheck: 1_060 }) }))).toBeUndefined();
  });

  // parity: P10-271, P11-191
  it("explains why a job was not deleted", () => {
    expect([{ kind: "refused", code: "running", detail: "busy" } as const, { kind: "refused", code: "notFound", detail: "" } as const, { kind: "refused", detail: "Disk full" } as const, { kind: "noAnswer" } as const].map(deletionFailureText))
      .toEqual(["The job is running. Try again after it finishes.", "The job was already deleted.", "Couldn't delete the job. Disk full", "Couldn't delete the job. Picky didn't respond. Try again shortly."]);
  });
});
