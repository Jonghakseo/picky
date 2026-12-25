import { spawn as nodeSpawn } from "node:child_process";
import { once } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createSleepPreventer } from "./sleep-prevention.js";
import { spawn } from "./spawn.js";

describe("sleep prevention on Windows", () => {
  // parity: P24-013
  it("holds one hidden PowerShell that asks for the system to stay awake and waits for the Host", () => {
    const kill = vi.fn(() => true);
    const started: Array<{ command: string; args: string[] }> = [];
    const preventer = createSleepPreventer({
      watchPid: 777,
      platform: "win32",
      spawnProcess: (command, args) => { started.push({ command, args }); return { pid: 4001, once: vi.fn() as never, kill }; },
    })!;
    preventer.hold();
    preventer.hold();
    expect(started).toHaveLength(1);
    expect(started[0]!.command).toMatch(/\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
    expect(started[0]!.args.at(-1)).toContain("Get-Process -Id 777");
    // Only against idle sleep: ES_CONTINUOUS | ES_SYSTEM_REQUIRED. Neither the display nor away mode, and nothing about the lid.
    expect([...started[0]!.args.at(-1)!.matchAll(/SetThreadExecutionState\(\[uint32\](\d+)\)/g)].map(([, flags]) => Number(flags))).toEqual([0x8000_0001]);
    preventer.release();
    expect(kill).toHaveBeenCalledOnce();
    expect(preventer.held).toBe(false);
  });

  it("has no adapter on Linux", () => {
    expect(createSleepPreventer({ watchPid: 777, platform: "linux" })).toBeUndefined();
  });

  it.runIf(process.platform === "win32")("keeps the real helper while the watched process lives, and no longer", async () => {
    const watched = nodeSpawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "ignore" });
    let helper: ReturnType<typeof spawn> | undefined;
    const preventer = createSleepPreventer({
      watchPid: watched.pid!,
      spawnProcess: (command, args, env) => (helper = spawn(command, args, { stdio: "ignore", env })),
    })!;
    preventer.hold();
    const ended = once(helper!, "exit");
    // Longer than PowerShell takes to start and compile the import; a script that failed would have ended by now.
    await new Promise((resolve) => setTimeout(resolve, 12_000));
    expect(preventer.held).toBe(true);
    watched.kill();
    expect(await ended).toEqual([0, null]);
    expect(preventer.held).toBe(false);
  }, 60_000);
});
