import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CronStoreFile, removeStoredCronJob } from "./cron-store.js";

let cronDir: string;
beforeEach(async () => { cronDir = await mkdtemp(path.join(tmpdir(), "picky-cron-store-")); });
afterEach(async () => { await rm(cronDir, { recursive: true, force: true, maxRetries: 5 }); });
const write = (store: unknown): Promise<void> => writeFile(path.join(cronDir, "jobs.json"), typeof store === "string" ? store : JSON.stringify(store));
const job = (id: string, fields: object = {}) => ({ id, name: id, enabled: true, kind: "cron", promptFile: "x", ...fields });
const jobs = async (): Promise<unknown> => (JSON.parse(await readFile(path.join(cronDir, "jobs.json"), "utf8")) as { jobs: unknown }).jobs;

describe("the job store", () => {
  it("loses no change when many are made at once", async () => {
    await Promise.all(Array.from({ length: 20 }, (_, index) => new CronStoreFile(cronDir).transaction((store) => { store.jobs.push(job(`j${index}`) as never); })));
    expect(await jobs()).toHaveLength(20);
    expect(await readdir(cronDir)).toEqual(["jobs.json"]);
  });

  it("takes the lock of a process that ended, also when its number belongs to another one now", async () => {
    await writeFile(path.join(cronDir, "jobs.lock"), JSON.stringify({ pid: 2 ** 30, token: "x" }));
    await new CronStoreFile(cronDir).transaction((store) => { store.jobs.push(job("a") as never); });
    const lock = path.join(cronDir, "jobs.lock");
    await writeFile(lock, JSON.stringify({ pid: process.pid, token: "x" }));
    const old = new Date(Date.now() - 60_000);
    await utimes(lock, old, old);
    await new CronStoreFile(cronDir).transaction((store) => { store.jobs.push(job("b") as never); });
    expect(await jobs()).toHaveLength(2);
  });

  // parity: P23-165
  it("removes one job and answers as the extension's store does", async () => {
    await write({ version: 2, jobs: [job("a", { future: 1 }), job("b", { running: true })], history: [] });
    expect(await removeStoredCronJob(cronDir, "c")).toMatchObject({ ok: false, code: "notFound" });
    expect(await removeStoredCronJob(cronDir, "b")).toMatchObject({ ok: false, code: "running" });
    expect(await removeStoredCronJob(cronDir, "a")).toEqual({ ok: true });
    expect(await jobs()).toMatchObject([{ id: "b" }]);
  });

  it.each(["{ half", '{"version":3,"jobs":[],"history":[]}'])("never writes over a file it does not understand: %s", async (text) => {
    await write(text);
    expect(await removeStoredCronJob(cronDir, "a")).toMatchObject({ ok: false, code: "unreadable" });
    await expect(new CronStoreFile(cronDir).transaction((store) => { store.jobs.push(job("a") as never); })).rejects.toThrow();
    expect(await readFile(path.join(cronDir, "jobs.json"), "utf8")).toBe(text);
  });
});
