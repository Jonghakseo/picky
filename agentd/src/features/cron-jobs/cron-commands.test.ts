import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "../../platform/spawn.js";
import { parseCronToolCommand } from "./cron-cli.js";
import { CronCommands, normalizeRemote, type CronCaller, type CronCommandParams } from "./cron-commands.js";
import { CronStoreFile, type CronJob } from "./cron-store.js";

const NOW = new Date("2026-09-18T08:59:30Z");
let root: string;
let cronDir: string;
let commands: CronCommands;
let caller: CronCaller;

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "picky-cron-commands-")));
  cronDir = path.join(root, "cron");
  commands = new CronCommands(cronDir, () => NOW);
  caller = { cwd: root };
});
afterEach(async () => { await rm(root, { recursive: true, force: true, maxRetries: 5 }); });

function params(command: string): CronCommandParams {
  const parsed = parseCronToolCommand(command);
  if (parsed.type !== "params") throw new Error(parsed.type === "error" ? parsed.message : "help");
  return parsed.params;
}
const cron = async (command: string, from: CronCaller = caller): Promise<string> => (await commands.run(params(command), from)).text;
const jobs = async (): Promise<CronJob[]> => (await new CronStoreFile(cronDir).load()).jobs;
async function session(id: string): Promise<CronCaller> {
  const sessionFile = path.join(root, `x_${id}.jsonl`);
  await writeFile(sessionFile, `${JSON.stringify({ type: "session", id })}\n`);
  return { cwd: root, sessionId: id, sessionFile };
}
async function repository(name: string, remote: string): Promise<CronCaller> {
  const cwd = path.join(root, name);
  await mkdir(cwd);
  execFileSync("git", ["init", "-q"], { cwd });
  execFileSync("git", ["remote", "add", "origin", remote], { cwd });
  return { cwd };
}

describe("the grammar", () => {
  it("keeps Windows paths as they are written, and line breaks in the prompt", () => {
    expect(params(String.raw`cron upsert --name x --cwd C:\new\table --kind cron --schedule "0 9 * * *" -- "# T\n\nC:\\new"`)).toMatchObject({ cwd: String.raw`C:\new\table`, schedule: "0 9 * * *", promptMarkdown: "# T\n\nC:\\new" });
    expect(params(String.raw`cron update x --cwd="C:\my work\" --once`)).toMatchObject({ cwd: "C:\\my work\\", once: true });
    expect(params(`cron update x --guard "" --model ""`)).toEqual({ action: "update", id: "x", guard: "", model: "" });
  });

  it.each(["cron start-daemon", "cron install-launchd", "cron update-runtime"])("says of `%s` that Picky runs the jobs itself", (command) => {
    expect(() => params(command)).toThrow(/Picky runs the jobs itself/);
  });

  it.each(["cron bogus", "cron upsert --kind weekly", 'cron upsert --name "x', "cron run", "cron update x --guard-timeout 999999", "cron list extra"])("refuses `%s`", (command) => {
    expect(() => params(command)).toThrow(/❌/);
  });
});

describe("the commands", () => {
  it("make a job the scheduler runs, with its instructions beside it", async () => {
    expect(await cron('cron upsert --name "Daily Report" --kind cron --schedule "0 9 * * *" -- "# Report\\n\\nWrite it."')).toContain('Upserted cron job "daily-report"');
    const [job] = await jobs();
    expect(job).toMatchObject({ id: "daily-report", name: "Daily Report", enabled: true, once: false, scope: "user", cwd: root, nextRunAt: expect.any(String) });
    expect(await readFile(job!.promptFile, "utf8")).toBe("# Report\n\nWrite it.\n");
    expect(await cron("cron list --include-prompt")).toContain("    Write it.");
  });

  it("change only what is named, and start the guard's memory over with a new guard", async () => {
    await cron('cron upsert --name a --kind cron --schedule "0 9 * * *" --guard ./check.sh --guard-mode changed -- Text');
    await new CronStoreFile(cronDir).transaction(({ jobs: [job] }) => { Object.assign(job!, { lastGuardHash: "h", lastRunAt: "2026-09-17T09:00:00.000Z", future: 1 }); });
    await cron('cron update a --schedule "0 10 * * *"');
    expect((await jobs())[0]).toMatchObject({ schedule: "0 10 * * *", guard: "./check.sh", lastGuardHash: "h", lastRunAt: "2026-09-17T09:00:00.000Z", future: 1 });
    await cron("cron update a --guard ./other.sh");
    expect((await jobs())[0]).not.toHaveProperty("lastGuardHash");
    await cron('cron update a --guard ""');
    expect((await jobs())[0]).not.toHaveProperty("guard");
  });

  it("disable, enable, run, and remove", async () => {
    await cron('cron upsert --name a --kind cron --schedule "0 9 1 1 *" -- Text');
    await cron("cron disable a");
    expect((await jobs())[0]).toMatchObject({ enabled: false, disabledReason: "user_disabled" });
    expect((await jobs())[0]).not.toHaveProperty("nextRunAt");
    await cron("cron run a");
    expect((await jobs())[0]).toMatchObject({ enabled: true, nextRunAt: NOW.toISOString() });
    await cron("cron remove a");
    expect(await jobs()).toEqual([]);
    await expect(cron("cron enable a")).rejects.toThrow("not found");
  });

  it.each([
    ['cron upsert --name a --kind cron --schedule "61 * * * *" -- T', /Invalid cron expression/], ["cron upsert --name a --kind at --run-at soon -- T", /Invalid runAt/], ['cron upsert --name a --kind cron --schedule "0 9 * * *"', /promptMarkdown is required/],
    ['cron upsert nul --name a --kind cron --schedule "0 9 * * *" -- T', /Invalid cron job id/], ['cron upsert --name a --kind cron --schedule "0 9 * * *" --scope session -- T', /persisted current Pi session/],
    ['cron upsert --name a --kind cron --schedule "0 9 * * *" --guard-mode changed -- T', /require a guard/], ["cron update none --name b", /not found/],
  ])("refuse `%s` and leave nothing behind", async (command, problem) => {
    await expect(cron(command)).rejects.toThrow(problem);
    expect(await jobs()).toEqual([]);
    await expect(readFile(path.join(cronDir, "prompts", "a.md"))).rejects.toThrow("ENOENT");
  });

  it("show a session's job to its own session alone, and take no model for it", async () => {
    const [mine, other] = [await session("s1"), await session("s2")];
    await cron('cron upsert --name a --kind cron --schedule "0 9 * * *" --scope session -- T', mine);
    expect((await jobs())[0]).toMatchObject({ scope: "session", sessionId: "s1", sessionFile: mine.sessionFile });
    expect(await cron("cron list", mine)).toContain("**a**");
    expect(await cron("cron list", other)).toBe("No accessible current cron jobs configured.");
    await expect(cron("cron remove a", other)).rejects.toThrow("not found");
    await expect(cron("cron update a --model x/y", mine)).rejects.toThrow("not supported for --scope session");
  });

  it("share a project's job between the copies of one repository", async () => {
    const [clone, sameElsewhere, another] = [await repository("a", "git@github.com:me/x.git"), await repository("b", "https://github.com/me/x"), await repository("c", "https://github.com/me/y")];
    await cron('cron upsert --name a --kind cron --schedule "0 9 * * *" --scope project -- T', clone);
    expect((await jobs())[0]!.projectId).toBe(normalizeRemote("https://github.com/me/x"));
    expect(await cron("cron list", sameElsewhere)).toContain("**a**");
    expect(await cron("cron list", another)).toBe("No accessible current cron jobs configured.");
  });

  it("name the jobs that keep failing with nobody looking", async () => {
    const base = { kind: "cron" as const, schedule: "0 9 * * *", promptFile: "x", enabled: true };
    await mkdir(cronDir, { recursive: true });
    await writeFile(path.join(cronDir, "jobs.json"), JSON.stringify({
      version: 2,
      jobs: [{ ...base, id: "guard", name: "g", guard: "x", guardErrorStreak: 3, lastGuardError: "exit 127" }, { ...base, id: "exit", name: "e", lastExitCode: 2 }, { ...base, id: "fine", name: "f", lastExitCode: 0 }, { ...base, id: "off", name: "o", enabled: false, disabledReason: "user_disabled", lastExitCode: 2 }],
      history: [{ ...base, id: "new", name: "n", lastExitCode: 1, completedAt: "2026-09-18T00:00:00.000Z" }, { ...base, id: "old", name: "n", lastExitCode: 1, completedAt: "2026-09-16T00:00:00.000Z" }],
    }));
    expect(await commands.problems(caller, "en")).toBe("Scheduled jobs that need attention: 3\n- guard: guard failed 3 times in a row · exit 127\n- exit: run failed (exit 2)\n- new (ran once): run failed (exit 1)\nMore: cron list · cron history");
    expect(await commands.problems(caller, "ko")).toBe("확인이 필요한 예약 작업 3건\n- guard: guard 실패 (3회 연속) · exit 127\n- exit: 실행 실패 (exit 2)\n- new (한 번 실행): 실행 실패 (exit 1)\n자세히 보기: cron list · cron history");
  });
});
