import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renameWithRetry, renameWithRetrySync, retryLockRace, retryLockRaceSync, writeFileAtomic, writeFileAtomicSync } from "./atomic-file.js";

const failure = (code: string) => Object.assign(new Error(code), { code });

/** Work that fails with these codes, one per call, and then succeeds. */
function failing(...codes: string[]) {
  const state = { calls: 0, waited: 0 };
  const step = (): void => {
    const code = codes[state.calls];
    state.calls += 1;
    if (code !== undefined) throw failure(code);
  };
  return { state, step, rename: async () => step(), sleep: async (ms: number) => { state.waited += ms; }, sleepSync: (ms: number) => { state.waited += ms; } };
}

describe("replacing a file another Windows process has open", () => {
  it("tries again until the file is free", async () => {
    const busy = failing("EPERM", "EACCES", "EBUSY");
    await renameWithRetry("a", "b", { platform: "win32", rename: busy.rename, sleep: busy.sleep });
    expect(busy.state.calls).toBe(4);
    const busySync = failing("EPERM", "EACCES", "EBUSY");
    renameWithRetrySync("a", "b", { platform: "win32", rename: busySync.step, sleep: busySync.sleepSync });
    expect(busySync.state.calls).toBe(4);
  });

  it("gives up after about a second with the last error", async () => {
    const busy = failing(...Array<string>(50).fill("EBUSY"));
    await expect(renameWithRetry("a", "b", { platform: "win32", rename: busy.rename, sleep: busy.sleep })).rejects.toMatchObject({ code: "EBUSY" });
    expect(busy.state.waited).toBe(1_000);
  });

  it("does not wait for an error that is not about an open file", async () => {
    const gone = failing("ENOENT");
    await expect(renameWithRetry("a", "b", { platform: "win32", rename: gone.rename, sleep: gone.sleep })).rejects.toMatchObject({ code: "ENOENT" });
    expect(gone.state).toEqual({ calls: 1, waited: 0 });
  });

  it("renames exactly once on POSIX", async () => {
    const denied = failing("EPERM");
    await expect(renameWithRetry("a", "b", { platform: "darwin", rename: denied.rename, sleep: denied.sleep })).rejects.toMatchObject({ code: "EPERM" });
    expect(denied.state.calls).toBe(1);
    const deniedSync = failing("EPERM");
    expect(() => renameWithRetrySync("a", "b", { platform: "darwin", rename: deniedSync.step })).toThrow("EPERM");
    expect(deniedSync.state.calls).toBe(1);
  });
});

describe("taking a lock that was just removed", () => {
  it("tries EPERM again on Windows and returns the lock", async () => {
    const race = failing("EPERM", "EPERM");
    expect(await retryLockRace(async () => { race.step(); return "lock"; }, { platform: "win32", sleep: race.sleep })).toBe("lock");
    const raceSync = failing("EPERM", "EPERM");
    expect(retryLockRaceSync(() => { raceSync.step(); return "lock"; }, { platform: "win32", sleep: raceSync.sleepSync })).toBe("lock");
  });

  it("reports a held lock at once, a lasting EPERM soon, and any EPERM at once on POSIX", async () => {
    const calls = async (codes: string[], platform: NodeJS.Platform) => {
      const work = failing(...codes);
      await expect(retryLockRace(async () => work.step(), { platform, sleep: work.sleep })).rejects.toMatchObject({ code: codes[0] });
      return work.state.calls;
    };
    expect(await calls(["ELOCKED"], "win32")).toBe(1);
    expect(await calls(["EEXIST"], "win32")).toBe(1);
    expect(await calls(Array<string>(20).fill("EPERM"), "win32")).toBe(6);
    expect(await calls(["EPERM"], "darwin")).toBe(1);
  });
});

describe("writing a file atomically", () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "picky-atomic-")); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("replaces the target and leaves no temporary file", async () => {
    const target = join(root, "a.json");
    writeFileSync(target, "old");
    await writeFileAtomic(target, "new", { temporaryPath: `${target}.tmp`, flush: true });
    expect(readFileSync(target, "utf8")).toBe("new");
    writeFileAtomicSync(target, "newer", { temporaryPath: `${target}.tmp` });
    expect(readFileSync(target, "utf8")).toBe("newer");
    expect(readdirSync(root)).toEqual(["a.json"]);
  });

  it.skipIf(process.platform === "win32")("enforces the mode over a leftover temporary file when asked", async () => {
    const target = join(root, "token");
    for (const write of [writeFileAtomic, writeFileAtomicSync]) {
      writeFileSync(`${target}.tmp`, "leftover", { mode: 0o644 });
      await write(target, "secret", { temporaryPath: `${target}.tmp`, mode: 0o600, enforceMode: true });
      expect(statSync(target).mode & 0o777).toBe(0o600);
    }
  });

  it("keeps the old file after a failed replace, and the temporary one only when asked", async () => {
    const target = join(root, "a.json");
    writeFileSync(target, "old");
    const effects = { platform: "darwin", rename: async () => { throw failure("EIO"); } } as const;
    await expect(writeFileAtomic(target, "new", { temporaryPath: `${target}.tmp` }, effects)).rejects.toMatchObject({ code: "EIO" });
    expect(readdirSync(root)).toEqual(["a.json"]);
    await expect(writeFileAtomic(target, "new", { temporaryPath: `${target}.tmp`, keepTemporaryOnFailure: true }, effects)).rejects.toMatchObject({ code: "EIO" });
    expect(readdirSync(root)).toEqual(["a.json", "a.json.tmp"]);
    expect(readFileSync(target, "utf8")).toBe("old");
  });
});
