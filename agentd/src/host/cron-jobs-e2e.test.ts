/** The scheduled jobs in a real Host: the wiring in `main.ts`, and on Windows the scheduler itself. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostRunsScheduledJobs } from "../platform/job-scheduler.js";
import { startRealHost, type RealHost } from "./__tests__/real-host.js";

let host: RealHost | undefined;
let agentDir: string | undefined;
afterEach(async () => {
  await host?.stop();
  if (agentDir) await rm(agentDir, { recursive: true, force: true, maxRetries: 5 });
});

describe("a Host with scheduled jobs", () => {
  it("lists them to a client that registered, and runs a due one where it is the scheduler", async () => {
    agentDir = await mkdtemp(path.join(tmpdir(), "picky-cron-agent-"));
    const cronDir = path.join(agentDir, "cron");
    await mkdir(cronDir, { recursive: true });
    const promptFile = path.join(cronDir, "due.md");
    await writeFile(promptFile, "Say hello\n");
    // Its guard says no, so nothing asks a model; that it was asked shows that the Host looked.
    const due = { id: "due", name: "Due", enabled: true, kind: "cron", schedule: "0 9 1 1 *", nextRunAt: "2026-01-01T00:00:00.000Z", promptFile, cwd: agentDir, guard: "exit 1" };
    await writeFile(path.join(cronDir, "jobs.json"), JSON.stringify({ version: 2, jobs: [due], history: [] }));
    host = await startRealHost({ env: { PI_CODING_AGENT_DIR: agentDir } });
    const page = await host.open();
    await page.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "cronJobs"], profile: "desktop" });
    expect(await page.request({ type: "refreshCronJobs" })).toMatchObject({ type: "cronJobsSnapshot", state: "jobs", cronDir, scheduler: hostRunsScheduledJobs() ? "host" : "package", jobs: [{ id: "due", hasGuard: true }] });
    const stored = async (): Promise<Record<string, unknown>> => (JSON.parse(await readFile(path.join(cronDir, "jobs.json"), "utf8")) as { jobs: Record<string, unknown>[] }).jobs[0]!;
    if (hostRunsScheduledJobs()) await vi.waitFor(async () => expect(await stored()).toMatchObject({ lastGuardExit: 1, running: false }), { timeout: 90_000, interval: 500 });
    else expect(await stored()).toEqual(due);
  }, 180_000);
});
