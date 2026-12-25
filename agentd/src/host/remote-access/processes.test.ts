import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { controlDirPrefix, controlledSource, KEY, windowsSeams } from "../../platform/__tests__/controlled-process.js";
import type { ProcessControlSeams } from "../../platform/process-control.js";
import { spawnRemoteProcess, type RemoteProcess } from "./processes.js";

/** A real process; outside Windows a Unix socket stands in for its control pipe. */
describe("stopping the gateway on Windows", { timeout: 60_000 }, () => {
  let dir: string;
  let seams: ProcessControlSeams;
  let started: RemoteProcess | undefined;

  beforeEach(() => {
    dir = mkdtempSync(controlDirPrefix());
    seams = windowsSeams(dir);
  });
  afterEach(async () => {
    await started?.terminate();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function start(endpoint: boolean, body = `control.installTerminationHandler(() => { writeFileSync(join(import.meta.dirname, "stopped"), "clean"); process.exit(0); }, seams);`): Promise<RemoteProcess> {
    const entry = join(dir, "gateway.mjs");
    writeFileSync(entry, endpoint ? controlledSource(dir, { role: "gateway", body }) : `setInterval(() => {}, 1_000);\nconsole.log("up");`);
    let up!: () => void;
    const ready = new Promise<void>((resolve) => { up = resolve; });
    started = spawnRemoteProcess({
      command: process.execPath, args: [entry], env: { ...process.env }, logs: {},
      onLine: (_stream, line) => { if (line === "up") up(); },
      gatewayControl: { ...seams, key: () => KEY },
    });
    await ready;
    return started;
  }

  it("runs the gateway's own shutdown", async () => {
    const gateway = await start(true);
    await gateway.terminate();
    expect(await gateway.exited).toEqual({ code: 0, signal: null });
    expect(readFileSync(join(dir, "stopped"), "utf8")).toBe("clean");
  });

  it("ends at once a gateway that cannot be asked", async () => {
    const gateway = await start(false);
    await gateway.terminate();
    // Windows reports a process that was ended with exit code 1 and no signal.
    expect(await gateway.exited).toEqual(process.platform === "win32" ? { code: 1, signal: null } : { code: null, signal: "SIGTERM" });
    expect(existsSync(join(dir, "stopped"))).toBe(false);
  });

  // parity: P24-010
  it("ends a gateway that hears the request and stays, after two seconds", async () => {
    const gateway = await start(true, `control.installTerminationHandler(() => { writeFileSync(join(import.meta.dirname, "stopped"), "heard"); }, seams);`);
    const began = Date.now();
    await gateway.terminate();
    expect(Date.now() - began).toBeGreaterThan(1_900);
    expect(await gateway.exited).toEqual(process.platform === "win32" ? { code: 1, signal: null } : { code: null, signal: "SIGKILL" });
    expect(readFileSync(join(dir, "stopped"), "utf8")).toBe("heard");
  });
});
