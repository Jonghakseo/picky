import type { ChildProcess } from "node:child_process";
import { createBashToolDefinition } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { isPidAlive } from "../platform/process-control.js";
import { killProcessTree } from "../platform/process-tree.js";
import { loadPiSdkDistModule } from "./picky-mcp.js";
import { loadShellCommands } from "./shell-commands.js";

describe("the commands of the agents' shells", () => {
  it("are handed with their running shell to the tree kill that replaces Pi's on Windows, for an abort as for a timeout", async () => {
    // The SDK's own module with Picky's patch; only the system it believes to be on is changed.
    const sdk = await loadPiSdkDistModule("./utils/shell.js") as { killProcessTree(pid: number, child?: unknown): void; setWindowsTreeKiller(killer: unknown): void; trackedShellChildren(): ChildProcess[] };
    // As the product ends them: on Windows the process Pi started is Git's launcher, and ending only that leaves the shell and its command running.
    const system = process.platform;
    const killer = vi.fn((child: ChildProcess) => { void killProcessTree(child, { signal: "SIGKILL", gitShell: child.spawnfile, platform: system }); });
    const tool = createBashToolDefinition(process.cwd());
    const abort = new AbortController();
    const node = JSON.stringify(process.execPath.replaceAll("\\", "/"));
    const run = (timeout?: number) => tool.execute("call", { command: `exec ${node} -e 'setInterval(() => {}, 1000)'`, ...(timeout ? { timeout } : {}) }, abort.signal, undefined, undefined as never).then(() => "ended", (error: Error) => error.message);
    sdk.setWindowsTreeKiller(killer);
    let restorePlatform = (): void => {};
    try {
      const timedOut = run(1);
      const aborted = run();
      await vi.waitFor(() => expect(sdk.trackedShellChildren()).toHaveLength(2), { timeout: 10_000 });
      const shells = sdk.trackedShellChildren();
      const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
      restorePlatform = () => platform.mockRestore();
      expect(await timedOut).toMatch(/timed out/i);
      abort.abort();
      expect(await aborted).toMatch(/aborted/i);
      expect(killer.mock.calls.map(([child]) => child)).toEqual(shells);
      await vi.waitFor(() => expect(shells.map((shell) => isPidAlive(shell.pid!))).toEqual([false, false]));
      expect(sdk.trackedShellChildren()).toEqual([]);
    } finally {
      restorePlatform();
      sdk.setWindowsTreeKiller(undefined);
    }
  }, 30_000);

  it("end with what they started in shells of their own, when they time out and when the turn is aborted", async () => {
    await loadShellCommands();
    const tool = createBashToolDefinition(process.cwd());
    const node = process.execPath.replaceAll("\\", "/");
    const program = `bash -c '"${node}" -e "console.log(\\"pid=\\" + process.pid + \\";\\"); setInterval(() => {}, 1000)"; true'`;
    for (const timeout of [10, undefined]) {
      const abort = new AbortController();
      let printed = "";
      const ended = tool.execute("call", { command: program, ...(timeout ? { timeout } : {}) }, abort.signal, (update) => { printed = JSON.stringify(update); }, undefined as never).then(() => "ended", (error: Error) => error.message);
      await vi.waitFor(() => expect(printed).toMatch(/pid=\d+;/), { timeout: 9_000 });
      const pid = Number(/pid=(\d+);/.exec(printed)?.[1]);
      expect(isPidAlive(pid)).toBe(true);
      if (!timeout) abort.abort();
      expect(await ended).toMatch(timeout ? /timed out/i : /aborted/i);
      await vi.waitFor(() => expect(isPidAlive(pid)).toBe(false), { timeout: 10_000 });
    }
  }, 90_000);

  it("fail loudly when an SDK update moved the functions", async () => {
    await expect(loadShellCommands({ sdk: { killTrackedDetachedChildren: () => {} } as never })).rejects.toThrow("setWindowsTreeKiller");
  });
});
