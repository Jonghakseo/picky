import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ControlledProcesses, controlDirPrefix, hang, KEY, windowsSeams, type ControlledScript } from "../platform/__tests__/controlled-process.js";
import { newControlId, type ProcessControlSeams } from "../platform/process-control.js";
import { daemonIdentity } from "./daemon-identity.js";

const SUPPORT = "C:\\Users\\u\\AppData\\Local\\Picky";

/** Real processes answer for themselves; outside Windows a Unix socket stands in for the pipe. */
describe("recognizing a recorded daemon on Windows", { timeout: 60_000 }, () => {
  let dir: string;
  let seams: ProcessControlSeams & { startingWaitMs: number; key: () => string };
  let processes: ControlledProcesses;

  beforeEach(() => {
    dir = mkdtempSync(controlDirPrefix());
    seams = { ...windowsSeams(dir), startingWaitMs: 5_000, key: () => KEY };
    processes = new ControlledProcesses(dir);
  });
  afterEach(() => {
    processes.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function start(options: Partial<ControlledScript> = {}): Promise<{ daemon: { pid: number; controlId: string }; entry: string }> {
    const controlId = newControlId();
    const { pid, entry } = await processes.start({ role: "daemon", controlId, details: { supportDir: SUPPORT }, ...options });
    return { daemon: { pid, controlId }, entry };
  }

  it("waits for a daemon that is still starting, of this build or another, and compares folders the way Windows does", async () => {
    const spelled = "c:/users/U/AppData/Local/Picky/";
    const own = await start({ opensAfterMs: 500 });
    expect(await daemonIdentity({ daemonEntry: own.entry, supportDir: spelled }, seams).isDaemonProcess(own.daemon)).toBe(true);
    const other = await start({ opensAfterMs: 500 });
    expect(await daemonIdentity({ daemonEntry: own.entry, supportDir: spelled }, seams).isOurDaemon(other.daemon)).toBe(true);
  });

  it("takes another build's entry for ours in this folder, but not for this Host's own daemon", async () => {
    const { daemon } = await start();
    const identity = daemonIdentity({ daemonEntry: join(dir, "newer", "index.mjs"), supportDir: SUPPORT }, seams);
    expect(await identity.isDaemonProcess(daemon)).toBe(false);
    expect(await identity.isOurDaemon(daemon)).toBe(true);
  });

  it("takes a daemon that hangs for ours: it still holds the session store", async () => {
    const { daemon, entry } = await start({ body: hang() });
    const identity = daemonIdentity({ daemonEntry: entry, supportDir: SUPPORT }, { ...seams, timeoutMs: 300 });
    expect(await identity.isOurDaemon(daemon)).toBe(true);
    expect(await identity.isDaemonProcess(daemon)).toBe(true);
  });

  it("asks a hung daemon again without holding up a Host that stops", async () => {
    const { daemon, entry } = await start({ body: hang() });
    const startedAt = Date.now();
    expect(await daemonIdentity({ daemonEntry: entry, supportDir: SUPPORT }, seams).isStillOurDaemon(daemon)).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    // Nothing is waited for that has no endpoint: it was seen running before.
    expect(await daemonIdentity({ daemonEntry: entry, supportDir: SUPPORT }, seams).isStillOurDaemon({ pid: process.pid, controlId: newControlId() })).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  it("says that it does not know when the plan's deadline comes before the daemon had its time to start", async () => {
    const recorded = { pid: process.pid, controlId: newControlId() };
    const undecided: unknown[] = [];
    const options = { ...seams, onUndecided: (daemon: unknown) => undecided.push(daemon) };
    expect(await daemonIdentity({ daemonEntry: "x", supportDir: SUPPORT }, { ...options, startingWaitMs: 60_000, deadlineAt: Date.now() + 300 }).isOurDaemon(recorded)).toBe(false);
    expect(undecided).toEqual([recorded]);
    // With its whole time gone, the pid is another program's.
    expect(await daemonIdentity({ daemonEntry: "x", supportDir: SUPPORT }, { ...options, startingWaitMs: 200, deadlineAt: Date.now() + 60_000 }).isOurDaemon(recorded)).toBe(false);
    expect(undecided).toHaveLength(1);
  });

  it("leaves alone a daemon of another support folder, and a process that is not the recorded one", async () => {
    const elsewhere = await start({ details: { supportDir: "C:\\Users\\u\\AppData\\Local\\Picky Dev" } });
    const identity = daemonIdentity({ daemonEntry: elsewhere.entry, supportDir: SUPPORT }, { ...seams, startingWaitMs: 300 });
    expect(await identity.isDaemonProcess(elsewhere.daemon)).toBe(false);
    expect(await identity.isOurDaemon(elsewhere.daemon)).toBe(false);

    // The recorded pid belongs to another program now.
    expect(await identity.isOurDaemon({ pid: process.pid, controlId: newControlId() })).toBe(false);
    expect(await identity.isOurDaemon({ pid: process.pid })).toBe(false);
  });
});
