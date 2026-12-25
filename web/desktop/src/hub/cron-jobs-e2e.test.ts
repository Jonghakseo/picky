/** Scheduled jobs from Cron's files to the Calendar page, the Dashboard's "Coming up", and the dock, on the real Host in mock runtime. */
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startDevHost, type DevHost } from "@src/gateway/dev/host-process";
import { projectRuns } from "@ui/hub/calendar/model/projection";
import { attention, upcomingRuns } from "@ui/hub/dashboard/summary";
import { setLocale } from "@ui/i18n";
import { cronRuleText } from "@ui/schedule-marks";
import { connectInProcess, type InProcessPage } from "../../../client-core/src/bridge/in-process";
import { ClientCore } from "../../../client-core/src/client-core";
import { run, state } from "../../../client-core/src/testing/core-page";
import { until } from "../../../client-core/src/testing/fake-host";
import { scheduleText } from "../dock/text";
import { calendarJobs, createJobFolder, readInstructions, readRuns } from "./shared/cron-jobs";
import { jobsRead } from "./shared/dashboard";

const WAIT = 60_000;
const DAY = 86_400_000;
let supportDir: string;
let cronDir: string;
let host: DevHost;
let core: ClientCore;
let page: InProcessPage;

beforeAll(async () => {
  const { strings } = JSON.parse(await readFile(new URL("../../../../Picky/Resources/Localizable.xcstrings", import.meta.url), "utf8")) as { strings: Record<string, { localizations: Record<string, { stringUnit?: { value: string } }> }> };
  const table = (locale: string) => Object.fromEntries(Object.entries(strings).flatMap(([key, { localizations }]) => (/^(dock\.schedule|hub\.calendar)\./.test(key) ? [[key, localizations[locale]?.stringUnit?.value ?? key]] : [])));
  (globalThis as { __STRINGS__?: unknown }).__STRINGS__ = { ko: table("ko"), en: table("en") };
  setLocale("en");
  supportDir = await realpath(await mkdtemp(join(tmpdir(), "picky-cron-pages-")));
  host = await startDevHost({
    packageRoot: fileURLToPath(new URL("../../../../agentd/", import.meta.url)), token: randomBytes(24).toString("base64url"), supportDir, hostPort: 0,
    env: { PICKY_AGENTD_MOCK_PI_SESSION_FILES: "1", PICKY_AGENTD_MOCK_COMPLETE_TURNS: "1" },
  });
  cronDir = join(host.piCodingAgentDir, "cron");
  core = new ClientCore({ supportDir, seedHostStores: true, presenter: { onUnacknowledged: () => {} } });
  page = connectInProcess(core);
  for (const topic of ["connection", "dock", "cronJobs"] as const) page.client.subscribe(topic, () => {});
  core.start();
  await until("the Host said that there are no jobs", () => page.client.state("cronJobs")?.snapshot?.state === "missing", WAIT);
}, 150_000);

afterAll(async () => {
  await core?.stop();
  await host?.stop();
  await rm(supportDir, { recursive: true, force: true, maxRetries: 5 });
}, 30_000);

// parity: P11-181, P11-190, P12-246, P22-214, P22-217
it("shows a job on all three, its past run and instructions, and makes a lost folder", async () => {
  const { sessionId } = await run(page, "pickle.create", { cwd: supportDir, text: "Hello" });
  const row = () => state(page, "dock").rows[sessionId];
  await until("the Pickle has its session", () => row()?.piSessionFilePath !== undefined, WAIT);

  const now = Date.now();
  const ranAt = new Date(now - 60_000);
  const log = `${ranAt.toISOString().replace(/[:.]/g, "-")}.log`;
  const promptFile = join(cronDir, "prompts", "daily-report.md");
  await mkdir(join(cronDir, "prompts"), { recursive: true });
  await mkdir(join(cronDir, "runs", "daily-report"), { recursive: true });
  await writeFile(promptFile, "# Morning report\n\nWrite it.\n");
  await writeFile(join(cronDir, "runs", "daily-report", log), "# cron run: daily-report\nexitCode: 3\n\n");
  const base = { enabled: true, kind: "cron", schedule: "0 9 * * *", promptFile };
  const lost = join(supportDir, "lost", "work");
  // More than 30 s away: on Windows the Host is the scheduler too and must not run them in this test.
  await writeFile(join(cronDir, "jobs.json"), JSON.stringify({ version: 2, history: [], jobs: [
    { ...base, id: "daily-report", name: "daily-report", cwd: supportDir, nextRunAt: new Date(now + 5 * 3_600_000).toISOString() },
    { ...base, id: "watch", name: "Watch", cwd: supportDir, scope: "session", sessionFile: row()!.piSessionFilePath, nextRunAt: new Date(now + 30 * 60_000 + 30_000).toISOString() },
    { ...base, id: "blocked", name: "Blocked", cwd: lost, nextRunAt: new Date(now + DAY).toISOString() },
  ] }));
  await until("the jobs came by themselves", () => state(page, "cronJobs").snapshot?.jobs.length === 3, WAIT);

  // The Dashboard: the next runs, and the blocked job among what needs the user.
  const dashboard = jobsRead(state(page, "cronJobs"));
  expect(upcomingRuns(dashboard, now).map(({ name }) => name)).toEqual(["Watch", "Morning report"]);
  expect(attention({ sessions: [], jobs: dashboard!, expiredServices: [] })).toMatchObject([{ kind: "blockedJobs", count: 1, name: "Blocked", reason: "missingFolder" }]);

  // The Calendar: planned runs, and the one that was, with its result.
  const client = { source: page.client };
  const period = { start: now - DAY, end: now + DAY };
  const calendar = calendarJobs(state(page, "cronJobs").snapshot!, (await readRuns(client, period))!);
  const occurrences = projectRuns(calendar.kind === "jobs" ? calendar.jobs : [], period, now).occurrences;
  expect(occurrences.filter(({ kind }) => kind === "actual").map(({ job, at, execution }) => [job.id, at, execution?.exitCode])).toEqual([["daily-report", ranAt.getTime(), 3]]);
  expect(new Set(occurrences.filter(({ kind }) => kind === "next").map(({ job }) => job.id))).toEqual(new Set(["daily-report", "watch"]));
  expect(await readInstructions(client, "daily-report", ranAt.getTime())).toEqual({ kind: "loaded", text: "# Morning report\n\nWrite it.\n", isHistorical: false });

  // The dock: the Pickle's own job, and nobody else's.
  await until("the row has the mark", () => row()?.cronRuns !== undefined, WAIT);
  expect(row()!.cronRuns).toMatchObject([{ id: "watch", name: "Watch", schedule: "0 9 * * *" }]);
  expect(scheduleText(row()!, now, "en")).toBe("Runs in 30 min");
  expect(cronRuleText(row()!.cronRuns![0]!)).toContain("09:00");

  expect(await createJobFolder(client, "blocked")).toMatchObject({ kind: "folderCreated" });
  expect((await stat(lost)).isDirectory()).toBe(true);
  await until("the job is no longer blocked", () => state(page, "cronJobs").snapshot?.jobs.every(({ blocker }) => blocker === undefined) === true, WAIT);

  await run(page, "cron.remove", { jobId: "watch" }).then(
    () => until("the mark is gone", () => row()?.cronRuns === undefined, WAIT),
    // Where the Cron package owns the list, a Host without the package cannot delete from it.
    async () => { expect(process.platform).not.toBe("win32"); expect(await readFile(join(cronDir, "jobs.json"), "utf8")).toContain("watch"); },
  );
}, 180_000);
