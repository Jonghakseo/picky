import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProcessControlSeams } from "../../platform/process-control.js";
import { spawnRemoteProcess, type RemoteProcess } from "./processes.js";

/** A real process; outside Windows a Unix socket stands in for its control pipe. */
describe("stopping the gateway on Windows", () => {
  let dir: string;
  let seams: ProcessControlSeams;
  let started: RemoteProcess | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "picky-gw-"));
    seams = { platform: "win32", ...(process.platform === "win32" ? {} : { pipePath: (role, pid) => join(dir, `${role}-${pid}`) }) };
  });
  afterEach(async () => {
    await started?.terminate();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function start(endpoint: boolean): Promise<RemoteProcess> {
    const entry = join(dir, "gateway.mjs");
    writeFileSync(entry, `import { writeFileSync } from "node:fs";
import { join } from "node:path";
const control = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "..", "..", "platform", "process-control.ts")).href)});
const seams = { platform: "win32", ...(${seams.pipePath !== undefined} ? { pipePath: (role, pid) => join(${JSON.stringify(dir)}, role + "-" + pid) } : {}) };
if (${endpoint}) control.openProcessControl({ role: "gateway", token: () => process.env.TEST_TOKEN, details: () => ({}) }, seams);
control.installTerminationHandler(() => { writeFileSync(join(import.meta.dirname, "stopped"), "clean"); process.exit(0); }, seams);
setInterval(() => {}, 1_000);
console.log("up");
`);
    let up!: () => void;
    const ready = new Promise<void>((resolve) => { up = resolve; });
    started = spawnRemoteProcess({
      command: process.execPath, args: [entry], env: { ...process.env, TEST_TOKEN: "host-token" }, logs: {},
      onLine: (_stream, line) => { if (line === "up") up(); },
      gatewayControl: { ...seams, token: "host-token" },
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
    expect((await gateway.exited).signal).toBe("SIGTERM");
    expect(existsSync(join(dir, "stopped"))).toBe(false);
  });
});
