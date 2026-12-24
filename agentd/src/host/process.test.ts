import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ControlledProcesses, controlDirPrefix, controlledSource, hang, KEY, windowsSeams } from "../platform/__tests__/controlled-process.js";
import { CONTROL_ID_ENV, newControlId, requestTermination } from "../platform/process-control.js";
import { isDaemonProcess, isPidAlive, NodeDaemonLauncher, parseListeningPort, READY_FD, type DaemonControl, type DaemonProcess, type ProcessExit } from "./process.js";

describe("parseListeningPort", () => {
  it("reads the port from a ready line and nothing else", () => {
    expect(parseListeningPort("picky-agentd listening on 127.0.0.1:5123")).toBe(5123);
    expect(parseListeningPort("picky-agentd listening on 127.0.0.1:5123\r")).toBe(5123);
    expect(parseListeningPort("2026-01-01T00:00:00Z picky-agentd server listening port=5123")).toBeUndefined();
    expect(parseListeningPort("")).toBeUndefined();
  });
});

describe("NodeDaemonLauncher", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "picky-host-process-")); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("reports the port a daemon writes to its ready fd and its real exit", async () => {
    const entry = path.join(dir, "daemon.mjs");
    await writeFile(entry, `import { writeSync, closeSync } from "node:fs";
writeSync(${READY_FD}, "picky-agentd listening on 127.0.0.1:" + process.env.TEST_PORT + "\\n");
closeSync(${READY_FD});
setTimeout(() => process.exit(5), 100);
`);
    const handle = new NodeDaemonLauncher(entry).spawn({ env: { ...process.env, TEST_PORT: "4321" } });
    const ports: number[] = [];
    handle.onReady((port) => ports.push(port));
    const exit = await new Promise<ProcessExit>((resolve) => handle.onExit(resolve));
    expect(exit).toEqual({ code: 5, signal: null });
    expect(ports).toEqual([4321]);
  });

  it("still finds the ready line after an unrelated first line on the ready fd", async () => {
    const entry = path.join(dir, "daemon.mjs");
    await writeFile(entry, `import { writeSync, closeSync } from "node:fs";
writeSync(${READY_FD}, "starting up\\n");
setTimeout(() => {
  writeSync(${READY_FD}, "picky-agentd listening on 127.0.0.1:" + process.env.TEST_PORT + "\\n");
  closeSync(${READY_FD});
}, 50);
setTimeout(() => process.exit(0), 150);
`);
    const handle = new NodeDaemonLauncher(entry).spawn({ env: { ...process.env, TEST_PORT: "4322" } });
    const ports: number[] = [];
    handle.onReady((port) => ports.push(port));
    await new Promise<ProcessExit>((resolve) => handle.onExit(resolve));
    expect(ports).toEqual([4322]);
  });

  it("does not take the port from anything a daemon prints on stdout", async () => {
    const entry = path.join(dir, "daemon.mjs");
    await writeFile(entry, `console.log("picky-agentd listening on 127.0.0.1:9999");\n`);
    const handle = new NodeDaemonLauncher(entry).spawn({ env: process.env });
    const ports: number[] = [];
    handle.onReady((port) => ports.push(port));
    await new Promise<ProcessExit>((resolve) => handle.onExit(resolve));
    expect(ports).toEqual([]);
  });
});

// SIGTERM to a program that knows nothing of Picky; the Windows counterpart is below.
describe.skipIf(process.platform === "win32")("an adopted process", () => {
  it("notices its exit quickly once it was told to stop, however slowly it is polled otherwise", async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
    const reaped = new Promise((resolve) => child.on("exit", resolve));
    const handle = new NodeDaemonLauncher("unused", 60_000).attach({ pid: child.pid ?? 0, role: "child" });
    const exited = new Promise<ProcessExit>((resolve) => handle.onExit(resolve));
    try {
      const startedAt = Date.now();
      handle.signal("SIGTERM");
      await exited;
      expect(Date.now() - startedAt).toBeLessThan(2_000);
    } finally {
      child.kill("SIGKILL");
      await reaped;
    }
  });
});

/**
 * The launcher's Windows path with real processes: detached daemons, a control pipe instead of SIGTERM, and exits that read the same as
 * on POSIX. Elsewhere a Unix socket stands in for the pipe.
 */
describe("a daemon under the Windows launcher", { timeout: 60_000 }, () => {
  let dir: string;
  let control: DaemonControl;
  let processes: ControlledProcesses;
  const logged: Array<Record<string, unknown>> = [];
  const started: DaemonProcess[] = [];

  beforeEach(async () => {
    dir = await mkdtemp(controlDirPrefix());
    logged.length = 0;
    control = { key: () => KEY, log: (event, fields) => logged.push({ event, ...fields }), ...windowsSeams(dir) };
    processes = new ControlledProcesses(dir);
  });
  afterEach(async () => {
    for (const handle of started.splice(0)) handle.signal("SIGKILL");
    processes.stop();
    // Windows keeps the folder busy until the processes are really gone.
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  /** A daemon that opens its endpoint (unless `endpoint` is false), runs `body`, and with `ready` reports a port. */
  async function start(options: { endpoint?: boolean; ready?: boolean; body?: string; key?: string }): Promise<{ handle: DaemonProcess; exit: Promise<ProcessExit> }> {
    const entry = path.join(dir, "daemon.mjs");
    const up = path.join(dir, "up");
    const body = `${options.body ?? ""}
if (${options.ready === true}) writeSync(${READY_FD}, "picky-agentd listening on 127.0.0.1:4321\\n");
writeFileSync(${JSON.stringify(up)}, "");`;
    await writeFile(entry, options.endpoint === false
      ? `import { writeFileSync } from "node:fs";\nsetInterval(() => {}, 1_000);\nwriteFileSync(${JSON.stringify(up)}, "");`
      : controlledSource(dir, { role: "daemon", body, ...(options.key ? { key: options.key } : {}) }));
    const handle = new NodeDaemonLauncher(entry, 60_000, undefined, control).spawn({ env: { ...process.env, PICKY_AGENTD_MODE: "child" } });
    started.push(handle);
    const exit = new Promise<ProcessExit>((resolve) => handle.onExit(resolve));
    await expect.poll(() => existsSync(up), { timeout: 30_000 }).toBe(true);
    return { handle, exit };
  }

  const gracefulBody = `control.installTerminationHandler(() => { writeFileSync(join(import.meta.dirname, "stopped"), "last write"); process.exit(0); }, seams);`;

  it("reports ready over the ready pipe and runs its shutdown when it is told to stop", async () => {
    const { handle, exit } = await start({ ready: true, body: gracefulBody });
    expect(await new Promise<number>((resolve) => handle.onReady(resolve))).toBe(4321);
    handle.signal("SIGTERM");
    expect(await exit).toEqual({ code: 0, signal: null });
    expect(await readFile(path.join(dir, "stopped"), "utf8")).toBe("last write");
  });

  it("runs the shutdown of an adopted daemon too, and notices its exit quickly", async () => {
    const { handle } = await start({ ready: true, body: gracefulBody });
    const adopted = new NodeDaemonLauncher("unused", 60_000, undefined, control).attach({ pid: handle.pid, role: "child", controlId: handle.controlId });
    const exited = new Promise<ProcessExit>((resolve) => adopted.onExit(resolve));
    const startedAt = Date.now();
    adopted.signal("SIGTERM");
    await exited;
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(await readFile(path.join(dir, "stopped"), "utf8")).toBe("last write");
  });

  it("reports a daemon stopped before it had a handler, or before it had an endpoint, as ended by SIGTERM", async () => {
    const early = await start({});
    early.handle.signal("SIGTERM");
    expect(await early.exit).toEqual({ code: null, signal: "SIGTERM" });

    await rm(path.join(dir, "up"));
    const earlier = await start({ endpoint: false });
    earlier.handle.signal("SIGTERM");
    expect(await earlier.exit).toEqual({ code: null, signal: "SIGTERM" });
  });

  it("leaves a daemon that ignores the request to the forced kill, and reports that", async () => {
    const { handle, exit } = await start({ ready: true, body: "control.installTerminationHandler(() => {}, seams);" });
    handle.signal("SIGTERM");
    expect(await requestTermination({ role: "daemon", pid: handle.pid, controlId: handle.controlId, key: KEY }, control)).toBe("delivered");
    expect(isPidAlive(handle.pid)).toBe(true);
    handle.signal("SIGKILL");
    expect(await exit).toEqual({ code: null, signal: "SIGKILL" });
  });

  it("says which daemon did not take the request, so a forced kill can be explained", async () => {
    const { handle } = await start({ ready: true, key: "another folder's key" });
    handle.signal("SIGTERM");
    await expect.poll(() => logged).toEqual([{ event: "daemon stop request failed", role: "child", pid: handle.pid, outcome: "refused" }]);
  });

  it("follows a daemon that had to take another name", async () => {
    // The body runs in the daemon: it reports a name of its own the way a taken one is reported, and opens it.
    const moved = newControlId();
    const { handle, exit } = await start({ ready: true, body: `writeSync(${READY_FD}, control.controlMovedLine(${JSON.stringify(moved)}) + "\\n"); await control.openProcessControl({ role: "daemon", controlId: ${JSON.stringify(moved)}, key: () => ${JSON.stringify(KEY)}, details: () => ({}) }, seams).listening;\n${gracefulBody}` });
    await new Promise<number>((resolve) => handle.onReady(resolve));
    expect(handle.controlId).toBe(moved);
    handle.signal("SIGTERM");
    expect(await exit).toEqual({ code: 0, signal: null });
  });

  it("gives a daemon its own name, not the one of the process the Host was started from", async () => {
    const { handle } = await start({ ready: true, body: `writeFileSync(join(import.meta.dirname, "env"), JSON.stringify(process.env[${JSON.stringify(CONTROL_ID_ENV)}] ?? null));` });
    expect(await readFile(path.join(dir, "env"), "utf8")).toBe("null");
    expect(await requestTermination({ role: "daemon", pid: handle.pid, controlId: handle.controlId, key: KEY }, control)).toBe("delivered");
  });

  it("kills an adopted daemon that hangs", async () => {
    const controlId = newControlId();
    const daemon = await processes.start({ role: "daemon", controlId, body: hang() });
    const adopted = new NodeDaemonLauncher("unused", 60_000, undefined, control).attach({ pid: daemon.pid, role: "primary", controlId });
    const exited = new Promise<ProcessExit>((resolve) => adopted.onExit(resolve));
    adopted.signal("SIGTERM");
    adopted.signal("SIGKILL");
    await exited;
    expect(isPidAlive(daemon.pid)).toBe(false);
  });

  it("takes an adopted daemon for gone when its pid belongs to another program, and does not kill that program", async () => {
    // The daemon claims the pid the other program has: what is left when it died and Windows gave its number out again.
    const other = await processes.run(`setInterval(() => {}, 1_000);\nconsole.log("up");`);
    const controlId = newControlId();
    const daemon = await processes.start({ role: "daemon", controlId, pid: other.pid, body: `setTimeout(() => process.exit(0), 1_500);` });
    const adopted = new NodeDaemonLauncher("unused", 50, undefined, control).attach({ pid: other.pid, role: "child", controlId });
    const exited = new Promise<ProcessExit>((resolve) => adopted.onExit(resolve));
    await daemon.exited;
    adopted.signal("SIGTERM");
    adopted.signal("SIGKILL");
    expect(await exited).toEqual({ code: null, signal: null });
    expect(isPidAlive(other.pid)).toBe(true);
  });
});

// Reads `ps`; on Windows the control endpoint answers instead (daemon-identity.test.ts).
describe.skipIf(process.platform === "win32")("isDaemonProcess", () => {
  it("recognises a live process by the daemon entry on its command line, and nothing else", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "picky-host-ps-"));
    const entry = path.join(dir, "idle-daemon.mjs");
    await writeFile(entry, "setTimeout(() => {}, 30000);\n");
    const child = spawn(process.execPath, [entry], { stdio: "ignore" });
    try {
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(isDaemonProcess(child.pid ?? 0, entry)).toBe(true);
      expect(isDaemonProcess(child.pid ?? 0, path.join(dir, "other.mjs"))).toBe(false);
      expect(isDaemonProcess(2_000_000_000, entry)).toBe(false);
    } finally {
      child.kill("SIGKILL");
      await rm(dir, { recursive: true, force: true });
    }
  });
});
