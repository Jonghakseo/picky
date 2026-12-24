import { once } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { killProcessTree } from "./process-tree.js";
import { spawn } from "./spawn.js";

describe("killProcessTree", () => {
  it("runs Windows' own taskkill on the whole tree", async () => {
    const kill = vi.fn();
    const run = vi.fn(async () => true);
    await killProcessTree(4242, { signal: "SIGTERM", platform: "win32", env: { SYSTEMROOT: "D:\\Windows" }, kill, run });
    expect(run.mock.calls).toEqual([["D:\\Windows\\System32\\taskkill.exe", ["/T", "/F", "/PID", "4242"]]]);
    expect(kill).not.toHaveBeenCalled();
  });

  it("ends at least the process itself when taskkill cannot start", async () => {
    const kill = vi.fn();
    await killProcessTree(4242, { signal: "SIGTERM", platform: "win32", env: {}, kill, run: async () => { throw new Error("blocked"); } });
    expect(kill.mock.calls).toEqual([[4242, "SIGKILL"]]);
  });

  it("signals the group on POSIX before it returns, and ignores one that is gone", async () => {
    const kill = vi.fn(() => { throw Object.assign(new Error("ESRCH"), { code: "ESRCH" }); });
    const done = killProcessTree(4242, { signal: "SIGTERM", platform: "darwin", kill });
    expect(kill.mock.calls).toEqual([[-4242, "SIGTERM"]]);
    await expect(done).resolves.toBeUndefined();
  });

  it("never signals everything or its own group", async () => {
    const kill = vi.fn();
    const run = vi.fn(async () => true);
    for (const pid of [undefined, 0, 1, -5, Number.NaN]) {
      for (const platform of ["darwin", "win32"] as const) await killProcessTree(pid, { signal: "SIGKILL", platform, kill, run });
    }
    expect(kill).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("ends what the process started too", async () => {
    // The leader prints the pid of a child that would run for a minute.
    const leader = spawn(process.execPath, ["-e", `
      const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
      console.log(child.pid);
      setTimeout(() => {}, 60000);
    `], { stdio: ["ignore", "pipe", "ignore"], detached: process.platform !== "win32" });
    const [chunk] = await once(leader.stdout, "data") as [Buffer];
    const grandchild = Number(chunk.toString());
    const exited = once(leader, "exit");
    await killProcessTree(leader.pid, { signal: "SIGKILL" });
    await exited;
    await vi.waitFor(() => expect(() => process.kill(grandchild, 0)).toThrow(), { timeout: 5_000 });
  });
});
