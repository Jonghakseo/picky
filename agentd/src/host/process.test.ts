import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isDaemonProcess, NodeDaemonLauncher, parseListeningPort, READY_FD, type ProcessExit } from "./process.js";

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

describe("an adopted process", () => {
  it("notices its exit quickly once it was told to stop, however slowly it is polled otherwise", async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
    const reaped = new Promise((resolve) => child.on("exit", resolve));
    const handle = new NodeDaemonLauncher("unused", 60_000).attach(child.pid ?? 0);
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

describe("isDaemonProcess", () => {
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
