import { once } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inspectProcess, parseWindowsProcess, type ProcessInfoCache } from "./process-inspector.js";
import { spawn } from "./spawn.js";

const record = (commandLine: string, startedAt: number) => `process ${startedAt} ${Buffer.from(commandLine, "utf8").toString("base64")}`;

describe("what the Windows query prints about a process", () => {
  it("is read as Windows 11 printed it", () => {
    expect(parseWindowsProcess("process 1798115416572 bm9kZSAgLS1pbXBvcnQgdHN4IHdwYS1iZW5jaC5tdHM="))
      .toEqual({ commandLine: "node  --import tsx wpa-bench.mts", startedAt: 1798115416572 });
  });

  it.each([
    ["a quoted path with spaces", '"C:\\Program Files\\Picky\\node.exe" C:\\p\\host\\index.js'],
    ["an unquoted path with spaces", "C:\\Program Files\\Picky\\node.exe -v"],
    ["Korean characters", "C:\\사용자\\피키.exe"],
  ])("keeps %s", (_name, commandLine) => {
    expect(parseWindowsProcess(`${record(commandLine, 1766574361123)}\r\n`)).toEqual({ commandLine, startedAt: 1766574361123 });
  });

  it("has no command line for a protected process, and nothing for a missing one", () => {
    expect(parseWindowsProcess("process 1766574361123 -")).toEqual({ startedAt: 1766574361123 });
    expect(parseWindowsProcess("process - -")).toEqual({});
    expect(parseWindowsProcess("\r\n")).toBeUndefined();
  });

  it("does not take a failed query for a missing process", () => {
    expect(() => parseWindowsProcess("Access denied")).toThrow();
    expect(() => parseWindowsProcess("process ")).toThrow();
  });
});

describe("inspecting on Windows", () => {
  function windows() {
    const state = { alive: true, now: 0, startedAt: 100, queries: 0 };
    const cache: ProcessInfoCache = new Map();
    const inspect = (maxAgeMs?: number) => inspectProcess(42, {
      platform: "win32", cache, now: () => state.now, isAlive: () => state.alive, ...(maxAgeMs === undefined ? {} : { maxAgeMs }),
      run: async () => { state.queries += 1; return record("node host", state.startedAt); },
    });
    return { state, inspect };
  }

  it("starts PowerShell once for a caller that polls", async () => {
    const { state, inspect } = windows();
    for (state.now = 0; state.now < 60_000; state.now += 10_000) expect(await inspect()).toEqual({ commandLine: "node host", startedAt: 100 });
    expect(state.queries).toBe(1);
  });

  it("sees a reused pid after the answer aged, or at once when asked to", async () => {
    const { state, inspect } = windows();
    await inspect();
    state.startedAt = 200;
    expect((await inspect(0))?.startedAt).toBe(200);
    state.startedAt = 300;
    state.now += 60_000;
    expect((await inspect())?.startedAt).toBe(300);
  });

  it("forgets a process that ended, without asking PowerShell", async () => {
    const { state, inspect } = windows();
    await inspect();
    state.alive = false;
    expect(await inspect()).toBeUndefined();
    expect(state.queries).toBe(1);
    state.alive = true;
    state.startedAt = 200;
    expect((await inspect())?.startedAt).toBe(200);
  });

  it("shares one PowerShell between callers that ask at the same time, except one that wants a new answer", async () => {
    const { state, inspect } = windows();
    const answers = await Promise.all([inspect(), inspect(), inspect()]);
    expect(answers.map((info) => info?.startedAt)).toEqual([100, 100, 100]);
    expect(state.queries).toBe(1);
    await Promise.all([inspect(0), inspect(0)]);
    expect(state.queries).toBe(3);
  });

  it("rejects when PowerShell fails, and asks again the next time", async () => {
    let calls = 0;
    const run = async () => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error("timed out"), { code: null });
      return record("node host", 100);
    };
    const options = { platform: "win32", cache: new Map(), isAlive: () => true, run } as const;
    await expect(Promise.all([inspectProcess(42, options), inspectProcess(42, options)])).rejects.toThrow("timed out");
    expect(await inspectProcess(42, options)).toEqual({ commandLine: "node host", startedAt: 100 });
  });
});

describe("the start time on POSIX", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("does not depend on the zone this process or ps is in", async () => {
    // Like `ps`: local time of the zone it is started with, and the Mac's own zone (Seoul) when it is given none.
    const run = async (_file: string, args: readonly string[], options: { env: NodeJS.ProcessEnv }) =>
      args.includes("command=") ? "node host\n" : options.env.TZ === "UTC" ? "Thu Dec 24 11:06:01 2026    \n" : "Thu Dec 24 20:06:01 2026    \n";
    for (const zone of ["Asia/Seoul", "America/New_York"]) {
      vi.stubEnv("TZ", zone);
      expect(await inspectProcess(42, { platform: "darwin", run })).toEqual({ commandLine: "node host", startedAt: Date.UTC(2026, 11, 24, 11, 6, 1) });
    }
  });
});

describe("inspecting a real process", () => {
  // On Windows this starts PowerShell: seconds, and more on a busy machine (the header of process-inspector.ts).
  it("names this process and when it started", { timeout: 40_000 }, async () => {
    const startedAt = Date.now() - process.uptime() * 1_000;
    const info = await inspectProcess(process.pid);
    expect(info?.commandLine).toContain("node");
    expect(Math.abs(info!.startedAt! - startedAt)).toBeLessThan(5_000);
  });

  it("knows no process for a pid that cannot exist", async () => {
    expect(await inspectProcess(2 ** 30)).toBeUndefined();
  });

  it.runIf(process.platform === "win32")("reads a Korean argument whatever the system's code page is", { timeout: 40_000 }, async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", "피키 회의록"], { stdio: "ignore" });
    try {
      expect((await inspectProcess(child.pid!))?.commandLine).toContain('"피키 회의록"');
    } finally {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  });
});
