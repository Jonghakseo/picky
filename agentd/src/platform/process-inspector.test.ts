import { describe, expect, it } from "vitest";
import { inspectProcess, parseWindowsProcess, processCommandSync, type ProcessInfoCache } from "./process-inspector.js";

describe("what Windows PowerShell prints about a process", () => {
  it.each([
    ["a quoted path with spaces", '{"CreationDate":1766574361123,"CommandLine":"\\"C:\\\\Program Files\\\\Picky\\\\node.exe\\" C:\\\\p\\\\host\\\\index.js"}', '"C:\\Program Files\\Picky\\node.exe" C:\\p\\host\\index.js'],
    ["an unquoted path", '{"CommandLine":"C:\\\\node.exe  -v","CreationDate":1766574361123}\r\n', "C:\\node.exe  -v"],
    ["Korean characters", '\uFEFF{"CommandLine":"C:\\\\사용자\\\\피키.exe","CreationDate":1766574361123}', "C:\\사용자\\피키.exe"],
    ["PowerShell's escapes", '{"CommandLine":"a \\u0026 \\u0027b\\u0027","CreationDate":1766574361123}', "a & 'b'"],
  ])("reads %s", (_name, output, commandLine) => {
    expect(parseWindowsProcess(output)).toEqual({ commandLine, startedAt: 1766574361123 });
  });

  it("has no command line for a protected process, and nothing for a missing one", () => {
    expect(parseWindowsProcess('{"CommandLine":null,"CreationDate":1766574361123}')).toEqual({ startedAt: 1766574361123 });
    expect(parseWindowsProcess('{"CommandLine":null,"CreationDate":null}')).toEqual({});
    expect(parseWindowsProcess("\r\n")).toBeUndefined();
  });

  it("does not take a failed query for a missing process", () => {
    expect(() => parseWindowsProcess("Get-CimInstance : Access denied")).toThrow();
    expect(() => parseWindowsProcess("null")).toThrow();
  });
});

describe("inspecting on Windows", () => {
  function windows() {
    const state = { alive: true, now: 0, startedAt: 100, queries: 0 };
    const cache: ProcessInfoCache = new Map();
    const inspect = (maxAgeMs?: number) => inspectProcess(42, {
      platform: "win32", cache, now: () => state.now, isAlive: () => state.alive, ...(maxAgeMs === undefined ? {} : { maxAgeMs }),
      run: async () => { state.queries += 1; return JSON.stringify({ CommandLine: "node host", CreationDate: state.startedAt }); },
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

  it("rejects when PowerShell fails", async () => {
    const run = async () => { throw Object.assign(new Error("timed out"), { code: null }); };
    await expect(inspectProcess(42, { platform: "win32", cache: new Map(), isAlive: () => true, run })).rejects.toThrow("timed out");
  });
});

describe("inspecting a real process", () => {
  it("names this process and when it started", async () => {
    const info = await inspectProcess(process.pid);
    expect(info?.commandLine).toContain("node");
    expect(Math.abs(info!.startedAt! - (Date.now() - process.uptime() * 1_000))).toBeLessThan(5_000);
  });

  it("knows no process for a pid that cannot exist", async () => {
    expect(await inspectProcess(2 ** 30)).toBeUndefined();
    expect(processCommandSync(2 ** 30)).toBeUndefined();
  });

  it.skipIf(process.platform === "win32")("reads the command line at once on POSIX", () => {
    expect(processCommandSync(process.pid)).toContain("node");
  });
});
