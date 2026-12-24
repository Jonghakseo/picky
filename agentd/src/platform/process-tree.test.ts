import { once } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { killProcessTree, signalChild } from "./process-tree.js";
import { inspectProcess, type ProcessInfo } from "./process-inspector.js";
import { spawn } from "./spawn.js";

describe("killProcessTree", () => {
  /** A Windows kill with fake effects: `taskkill` ends with `code`. */
  function windows(code: number | "no answer" | Error = 0) {
    const run = vi.fn(async (_file: string, _args: readonly string[]) => {
      if (code instanceof Error) throw code;
      return code === "no answer" ? undefined : code;
    });
    const forceKill = vi.fn();
    return { run, forceKill, options: { signal: "SIGTERM", platform: "win32", env: { SYSTEMROOT: "D:\\Windows" }, run, forceKill } as const };
  }
  const running = { pid: 4242, exitCode: null, signalCode: null };

  it("runs Windows' own taskkill on the whole tree", async () => {
    const { run, forceKill, options } = windows();
    expect(await killProcessTree(running, options)).toBe("delivered");
    expect(run.mock.calls).toEqual([["D:\\Windows\\System32\\taskkill.exe", ["/T", "/F", "/PID", "4242"]]]);
    expect(forceKill).not.toHaveBeenCalled();
  });

  it("does nothing on Windows once the leader has exited: its pid may be another program's", async () => {
    const { run, forceKill, options } = windows();
    expect(await killProcessTree({ ...running, exitCode: 0 }, options)).toBe("gone");
    expect(await killProcessTree({ ...running, signalCode: "SIGTERM" }, options)).toBe("gone");
    expect(await killProcessTree(4242, { ...options, leaderExited: true })).toBe("gone");
    expect(run).not.toHaveBeenCalled();
    expect(forceKill).not.toHaveBeenCalled();
  });

  it("still signals a POSIX group whose leader has exited", async () => {
    const kill = vi.fn();
    expect(await killProcessTree({ ...running, exitCode: 0 }, { signal: "SIGKILL", platform: "darwin", kill })).toBe("delivered");
    expect(kill.mock.calls).toEqual([[-4242, "SIGKILL"]]);
  });

  it("ends a recorded pid on Windows only while it is the process that was recorded", async () => {
    const outcome = async (inspect: () => Promise<ProcessInfo | undefined>) => {
      const { run, forceKill, options } = windows();
      const result = await killProcessTree(4242, { ...options, startedAt: 100, inspect });
      expect(forceKill).not.toHaveBeenCalled();
      return [result, run.mock.calls.length];
    };
    expect(await outcome(async () => ({ startedAt: 100 }))).toEqual(["delivered", 1]);
    expect(await outcome(async () => ({ startedAt: 200 }))).toEqual(["gone", 0]);
    expect(await outcome(async () => undefined)).toEqual(["gone", 0]);
    expect(await outcome(async () => ({}))).toEqual(["failed", 0]);
    expect(await outcome(async () => { throw new Error("timed out"); })).toEqual(["failed", 0]);
  });

  it("takes the time a pid was recorded in for its start when nobody asked the system then", async () => {
    const outcome = async (startedAt: number) => {
      const { options } = windows();
      return await killProcessTree(4242, { ...options, startedAt: { from: 100, to: 200 }, inspect: async () => ({ startedAt }) });
    };
    expect([await outcome(99), await outcome(100), await outcome(200), await outcome(201)]).toEqual(["gone", "delivered", "delivered", "gone"]);
  });

  it("ends what a git hook's shell had started, which taskkill does not see", async () => {
    const { options } = windows();
    const run = vi.fn(async (_file: string, _args: readonly string[], onOutput?: (text: string) => void) => {
      // Korean Windows: the process, then its parent. 100 is this process.
      onOutput?.("\uC131\uACF5: PID 5584\uC778 \uD504\uB85C\uC138\uC2A4(PID 4242\uC778 \uC790\uC2DD \uD504\uB85C\uC138\uC2A4)\n\uC131\uACF5: PID 4242(PID 100)\n");
      return 0;
    });
    const listShellProcesses = async () => [
      { pid: 1201, parentPid: 1, groupId: 1201, windowsPid: 5584 },
      { pid: 1202, parentPid: 1201, groupId: 1201, windowsPid: 7392 },
      { pid: 1300, parentPid: 1, groupId: 1300, windowsPid: 9000 },
    ];
    expect(await killProcessTree(running, { ...options, run, gitShell: true, listShellProcesses })).toBe("delivered");
    expect(run.mock.calls.map(([, args]) => args)).toEqual([["/T", "/F", "/PID", "4242"], ["/T", "/F", "/PID", "7392"]]);
  });

  it("tells a missing process from a kill that failed, and then ends at least the leader", async () => {
    const outcome = async (code: Parameters<typeof windows>[0]) => {
      const { forceKill, options } = windows(code);
      return [await killProcessTree(running, options), forceKill.mock.calls];
    };
    expect(await outcome(128)).toEqual(["gone", []]);
    expect(await outcome(1)).toEqual(["failed", [[4242]]]);
    expect(await outcome(new Error("blocked"))).toEqual(["failed", [[4242]]]);
    // Ten seconds later the pid says nothing any more.
    expect(await outcome("no answer")).toEqual(["failed", []]);
  });

  it("signals the group on POSIX before it returns, and says when it could not", async () => {
    const failing = (code: string) => vi.fn(() => { throw Object.assign(new Error(code), { code }); });
    const kill = failing("ESRCH");
    const done = killProcessTree(4242, { signal: "SIGTERM", platform: "darwin", kill });
    expect(kill.mock.calls).toEqual([[-4242, "SIGTERM"]]);
    expect(await done).toBe("gone");
    expect(await killProcessTree(4242, { signal: "SIGTERM", platform: "darwin", kill: failing("EPERM") })).toBe("failed");
  });

  it("never signals everything or its own group", async () => {
    const kill = vi.fn();
    const { run, forceKill, options } = windows();
    for (const pid of [undefined, 0, 1, -5, Number.NaN]) {
      for (const platform of ["darwin", "win32"] as const) await killProcessTree(pid, { ...options, platform, kill });
    }
    for (const effect of [kill, run, forceKill]) expect(effect).not.toHaveBeenCalled();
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
    expect(await killProcessTree(leader, { signal: "SIGKILL" })).toBe("delivered");
    await exited;
    expect(await killProcessTree(leader, { signal: "SIGKILL" })).toBe("gone");
    await vi.waitFor(() => expect(() => process.kill(grandchild, 0)).toThrow(), { timeout: 5_000 });
  });

  it.runIf(process.platform === "win32")("checks a recorded start time and a missing pid with the real programs", { timeout: 90_000 }, async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
    const exited = once(child, "exit");
    const { startedAt } = (await inspectProcess(child.pid!))!;
    expect(await killProcessTree(child.pid, { signal: "SIGKILL", startedAt: startedAt! - 1 })).toBe("gone");
    expect(child.exitCode).toBeNull();
    expect(await killProcessTree(child.pid, { signal: "SIGKILL", startedAt: startedAt! })).toBe("delivered");
    await exited;
    expect(await killProcessTree(2 ** 30, { signal: "SIGKILL" })).toBe("gone");
  });
});

describe("signalChild", () => {
  it("signals only the child on POSIX, and ends its whole tree on Windows", () => {
    const child = { pid: 4242, exitCode: null, signalCode: null, kill: vi.fn(() => true) };
    const run = vi.fn(async (_file: string, _args: readonly string[]) => 0);

    signalChild(child, "SIGTERM", { platform: "darwin", run });
    expect(child.kill.mock.calls).toEqual([["SIGTERM"]]);
    expect(run).not.toHaveBeenCalled();

    signalChild(child, "SIGTERM", { platform: "win32", env: {}, run });
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(run.mock.calls.map(([, args]) => args)).toEqual([["/T", "/F", "/PID", "4242"]]);
  });
});
