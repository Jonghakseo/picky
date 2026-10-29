import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadCronStoreLock, removeCronJob, type CronStoreLock } from "./cron-job-store.js";

const dirs: string[] = [];
function cronDir(store: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "picky-cron-store-"));
  dirs.push(dir);
  if (store !== undefined) writeFileSync(join(dir, "jobs.json"), typeof store === "string" ? store : JSON.stringify(store));
  return dir;
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const locked: string[] = [];
const lock: CronStoreLock = {
  withStoreLock: (dir, action) => { locked.push(dir); return action(); },
  writeAtomicFile: (path, content) => { writeFileSync(path, content); },
};

const orphan = { id: "pr6128-watch", scope: "session", cwd: "/gone", guardErrorStreak: 311 };
const other = { id: "morning-briefing", scope: "user" };
const history = [{ id: "old", disabledReason: "completed_once" }];

describe("removeCronJob", () => {
  it("removes only the named job under the store lock and keeps everything else", () => {
    const dir = cronDir({ version: 2, jobs: [orphan, other], history });
    expect(removeCronJob({ cronDir: dir, jobId: "pr6128-watch" }, lock)).toEqual({ ok: true });
    expect(locked.at(-1)).toBe(dir);
    expect(JSON.parse(readFileSync(join(dir, "jobs.json"), "utf8"))).toEqual({ version: 2, jobs: [other], history });
  });

  it("leaves a running job alone", () => {
    const dir = cronDir({ version: 2, jobs: [{ ...orphan, running: true }], history: [] });
    const before = readFileSync(join(dir, "jobs.json"), "utf8");
    expect(removeCronJob({ cronDir: dir, jobId: "pr6128-watch" }, lock)).toMatchObject({ ok: false, code: "running" });
    expect(readFileSync(join(dir, "jobs.json"), "utf8")).toBe(before);
  });

  it("reports a job that is already gone", () => {
    expect(removeCronJob({ cronDir: cronDir({ version: 2, jobs: [other], history: [] }), jobId: "pr6128-watch" }, lock))
      .toMatchObject({ ok: false, code: "notFound" });
    expect(removeCronJob({ cronDir: cronDir(undefined), jobId: "pr6128-watch" }, lock)).toMatchObject({ ok: false, code: "notFound" });
  });

  it("never rewrites a store it cannot read", () => {
    for (const content of ["{not json", JSON.stringify({ version: 1, jobs: [orphan] }), JSON.stringify({ version: 2, jobs: [orphan] })]) {
      const dir = cronDir(content);
      expect(removeCronJob({ cronDir: dir, jobId: "pr6128-watch" }, lock)).toMatchObject({ ok: false, code: "unreadable" });
      expect(readFileSync(join(dir, "jobs.json"), "utf8")).toBe(content);
    }
  });
});

describe("loadCronStoreLock", () => {
  it("loads the lock the extension ships and rejects a package without one", async () => {
    const withLock = cronDir(undefined);
    writeFileSync(join(withLock, "store-lock.mjs"), "export const withStoreLock = (_dir, action) => action();\nexport const writeAtomicFile = () => {};\n");
    await expect(loadCronStoreLock(withLock)).resolves.toMatchObject({ withStoreLock: expect.any(Function) });
    const without = cronDir(undefined);
    mkdirSync(join(without, "empty"));
    writeFileSync(join(without, "store-lock.mjs"), "export const other = 1;\n");
    await expect(loadCronStoreLock(without)).rejects.toThrow(/store lock/);
  });
});
