import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { expectPrivateToUser } from "../__tests__/private-path.js";
import { ControlledProcesses, controlDirPrefix, hang, windowsSeams } from "../platform/__tests__/controlled-process.js";
import { readControlKey, readOrCreateControlKey } from "../platform/control-key.js";
import { newControlId, openProcessControl } from "../platform/process-control.js";
import { acquireHostLock, acquireHostLockExclusively, describeHostHolder, findHostHolder, probePort, formatHostAlreadyRunningLine, parseHostAlreadyRunningLine, hostControlPath, hostPidPath, hostTokenPath, isHostOfFolder, takeHostLock, parseHostLifetime, readBuildInfo, readOrCreateHostToken } from "./lifetime.js";

const supportDir = () => mkdtempSync(join(tmpdir(), "picky-host-lifetime-"));

describe("the Host's lifetime", () => {
  it("is background only for the exact word", () => {
    expect(parseHostLifetime("background")).toBe("background");
    expect(parseHostLifetime(" background ")).toBe("background");
    expect(parseHostLifetime(undefined)).toBe("app");
    expect(parseHostLifetime("Background")).toBe("app");
    expect(parseHostLifetime("app")).toBe("app");
  });
});

describe("the background Host's token", () => {
  it("is made once with mode 0600 and read again by the next Host", () => {
    const dir = supportDir();
    const first = readOrCreateHostToken(dir);
    expect(first).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expectPrivateToUser(hostTokenPath(dir));
    expect(readOrCreateHostToken(dir)).toBe(first);
  });

  it("replaces a file that holds no usable token", () => {
    const dir = supportDir();
    mkdirSync(join(dir, "Host"), { recursive: true });
    writeFileSync(hostTokenPath(dir), "short\n");
    const token = readOrCreateHostToken(dir);
    expect(token).not.toBe("short");
    expect(readFileSync(hostTokenPath(dir), "utf8").trim()).toBe(token);
  });
});

describe("one Host per support folder", () => {
  const effects = (alive: number[], hosts: number[]) => ({ isPidAlive: (pid: number) => alive.includes(pid), isHostProcess: (pid: number) => hosts.includes(pid) });

  it("lets the second Host see the first one and releases the file only for its owner", () => {
    const dir = supportDir();
    const first = acquireHostLock(dir, 100, effects([100], [100]));
    expect(first.acquired).toBe(true);
    expect(acquireHostLock(dir, 200, effects([100, 200], [100, 200]))).toEqual({ acquired: false, holderPid: 100 });
    if (first.acquired) first.release();
    expect(() => statSync(hostPidPath(dir))).toThrow();
  });

  it("takes over a file left by a Host that is gone, or by a pid that is no Host now", () => {
    const dir = supportDir();
    expect(acquireHostLock(dir, 100, effects([], [])).acquired).toBe(true);
    expect(acquireHostLock(dir, 200, effects([100], [])).acquired).toBe(true);
    expect(readFileSync(hostPidPath(dir), "utf8").trim()).toBe("200");
  });
});

describe("one Host per support folder on Windows", () => {
  const effects = (alive: number[], hosts: number[]) => ({ isPidAlive: (pid: number) => alive.includes(pid), isHostProcess: async (pid: number) => hosts.includes(pid) });

  it("lets the second Host see the first one, and gives the folder to the next Host after a release", async () => {
    const dir = supportDir();
    const first = await acquireHostLockExclusively(dir, 100, effects([100], [100]));
    expect(first.acquired).toBe(true);
    expect(readFileSync(hostPidPath(dir), "utf8").trim()).toBe("100");
    expect(await acquireHostLockExclusively(dir, 200, effects([100, 200], [100, 200]))).toEqual({ acquired: false, holderPid: 100 });
    if (first.acquired) first.release();
    expect(existsSync(hostPidPath(dir))).toBe(false);
    expect((await acquireHostLockExclusively(dir, 200, effects([100, 200], [100, 200]))).acquired).toBe(true);
  });

  it("takes over a file whose pid is gone, is no Host now, or was never written", async () => {
    for (const [content, alive] of [["100\n", []], ["100\n", [100]], ["", []]] as Array<[string, number[]]>) {
      const dir = supportDir();
      mkdirSync(join(dir, "Host"), { recursive: true });
      writeFileSync(hostPidPath(dir), content);
      expect((await acquireHostLockExclusively(dir, 200, effects(alive, []))).acquired).toBe(true);
      expect(readFileSync(hostPidPath(dir), "utf8").trim()).toBe("200");
    }
  });

  // A file without read permission stands in for one another program keeps shut; Windows has no such mode.
  it.skipIf(process.platform === "win32")("does not take over a file it cannot read, which may be a running Host's", async () => {
    const dir = supportDir();
    mkdirSync(join(dir, "Host"), { recursive: true });
    writeFileSync(hostPidPath(dir), "100\n");
    chmodSync(hostPidPath(dir), 0o000);
    await expect(acquireHostLockExclusively(dir, 200, effects([100], [100]))).rejects.toMatchObject({ code: "EACCES" });
    chmodSync(hostPidPath(dir), 0o600);
    expect(readFileSync(hostPidPath(dir), "utf8").trim()).toBe("100");

    chmodSync(hostPidPath(dir), 0o000);
    setTimeout(() => chmodSync(hostPidPath(dir), 0o600), 300);
    expect(await acquireHostLockExclusively(dir, 200, effects([100], [100]))).toEqual({ acquired: false, holderPid: 100 });
  });

  it.skipIf(process.platform === "win32")("writes how it can be asked as soon as an earlier Host's record is no longer held open", async () => {
    const dir = supportDir();
    mkdirSync(join(dir, "Host"), { recursive: true });
    writeFileSync(hostControlPath(dir), "{}");
    chmodSync(hostControlPath(dir), 0o000);
    setTimeout(() => chmodSync(hostControlPath(dir), 0o600), 200);
    expect((await acquireHostLockExclusively(dir, 200, effects([], []), "name")).acquired).toBe(true);
    expect(JSON.parse(readFileSync(hostControlPath(dir), "utf8"))).toEqual({ pid: 200, controlId: "name" });
  });

  it("waits for the pid of a Host that is just writing the file", async () => {
    const dir = supportDir();
    mkdirSync(join(dir, "Host"), { recursive: true });
    writeFileSync(hostPidPath(dir), "");
    setTimeout(() => writeFileSync(hostPidPath(dir), "100\n"), 60);
    expect(await acquireHostLockExclusively(dir, 200, effects([100], [100]))).toEqual({ acquired: false, holderPid: 100 });
  });
});

/** Real processes answer for themselves; outside Windows a Unix socket stands in for the pipe. */
describe("the Host that a pid file names, on Windows", { timeout: 60_000 }, () => {
  /** A folder a Host with this script left its pid and control id in. */
  async function heldFolder(script: { supportDir?: string; body?: string } = {}) {
    const dir = mkdtempSync(controlDirPrefix());
    const seams = { ...windowsSeams(dir), timeoutMs: 1_000 };
    const controlId = newControlId();
    const processes = new ControlledProcesses(dir);
    const { pid } = await processes.start({ role: "host", controlId, key: readOrCreateControlKey(dir), details: { supportDir: script.supportDir ?? dir }, ...(script.body ? { body: script.body } : {}) });
    writeFileSync(hostPidPath(dir), `${pid}\n`);
    writeFileSync(hostControlPath(dir), JSON.stringify({ pid, controlId }));
    return { dir, seams, pid, processes };
  }

  it("holds the folder, also while it is too busy to answer", async () => {
    for (const script of [{}, { body: hang() }]) {
      const { dir, seams, pid, processes } = await heldFolder(script);
      expect(await takeHostLock(dir, process.pid, seams)).toEqual({ acquired: false, holderPid: pid });
      processes.stop();
    }
  });

  it("does not hold it when it serves another support folder or has no record under its pid", async () => {
    const elsewhere = await heldFolder({ supportDir: "C:\\Users\\u\\AppData\\Local\\Picky Dev" });
    expect(await takeHostLock(elsewhere.dir, process.pid, elsewhere.seams)).toMatchObject({ acquired: true });
    elsewhere.processes.stop();

    const reused = await heldFolder();
    writeFileSync(hostControlPath(reused.dir), JSON.stringify({ pid: reused.pid + 1, controlId: newControlId() }));
    expect(await takeHostLock(reused.dir, process.pid, reused.seams)).toMatchObject({ acquired: true });
    reused.processes.stop();
  });

  it("can be asked by the next Host, and leaves nothing behind when it stops", async () => {
    const dir = mkdtempSync(controlDirPrefix());
    const seams = windowsSeams(dir);
    const endpoint = openProcessControl({ role: "host", key: () => readControlKey(dir), details: () => ({ supportDir: dir }) }, seams);
    const lock = await takeHostLock(dir, process.pid, seams);
    expect(await isHostOfFolder(dir, process.pid, seams)).toBe(true);
    if (lock.acquired) lock.release();
    expect([existsSync(hostPidPath(dir)), existsSync(hostControlPath(dir))]).toEqual([false, false]);
    endpoint?.close();
  });
});

describe("the port probe", () => {
  /** A server whose bind fails with `code`. */
  const refusing = (code: string) => () => {
    const server = new EventEmitter() as EventEmitter & { listen: () => void };
    server.listen = () => void queueMicrotask(() => server.emit("error", Object.assign(new Error(code), { code })));
    return server as unknown as Server;
  };

  it("finds a port another program listens on in use, and free once it is closed", async () => {
    const holder = createServer();
    const port = await new Promise<number>((resolve) => holder.listen(0, "127.0.0.1", () => resolve((holder.address() as { port: number }).port)));
    expect(await probePort(port)).toEqual({ free: false, reason: "in-use" });
    await new Promise<void>((resolve) => holder.close(() => resolve()));
    expect(await probePort(port)).toEqual({ free: true });
  });

  it("reports a port Windows reserves, and leaves a refused bind to the listen elsewhere", async () => {
    expect(await probePort(17631, "win32", refusing("EACCES"))).toEqual({ free: false, reason: "reserved" });
    expect(await probePort(17631, "win32", refusing("EADDRINUSE"))).toEqual({ free: false, reason: "in-use" });
    expect(await probePort(80, "darwin", refusing("EACCES"))).toEqual({ free: true });
  });
});

describe("the build id", () => {
  it("is the one in build-info.json, and dev without a usable file", () => {
    const dir = supportDir();
    expect(readBuildInfo(dir)).toEqual({ buildId: "dev" });
    writeFileSync(join(dir, "build-info.json"), JSON.stringify({ buildId: "0.21.0+812.abc1234", appVersion: "0.21.0" }));
    expect(readBuildInfo(dir)).toEqual({ buildId: "0.21.0+812.abc1234", appVersion: "0.21.0" });
    writeFileSync(join(dir, "build-info.json"), "{");
    expect(readBuildInfo(dir)).toEqual({ buildId: "dev" });
  });
});

describe("the marker of a Host that found another one", () => {
  const effects = { isPidAlive: (pid: number) => pid === 100, isHostProcess: (pid: number) => pid === 100 };
  const connection = (dir: string, fields: Record<string, unknown>) => writeFileSync(join(dir, "agentd-connection.json"), JSON.stringify(fields));

  it("names a background holder's pid and build, read from its own connection file", () => {
    const dir = supportDir();
    connection(dir, { pid: 100, hostLifetime: "background", hostBuildId: "0.21.0+812" });
    const holder = describeHostHolder(dir, 100, effects);
    expect(holder).toEqual({ pid: 100, lifetime: "background", buildId: "0.21.0+812" });
    expect(parseHostAlreadyRunningLine(formatHostAlreadyRunningLine(holder))).toEqual(holder);
  });

  it("gives no build for an app-lifetime holder, and nothing from a file another Host left", () => {
    const dir = supportDir();
    connection(dir, { pid: 100, hostLifetime: "app", hostBuildId: "dev" });
    expect(describeHostHolder(dir, 100, effects)).toEqual({ pid: 100, lifetime: "app" });
    expect(describeHostHolder(dir, 200, effects)).toEqual({ pid: 200 });
    connection(dir, { pid: 300, hostLifetime: "background", hostBuildId: "old" });
    expect(describeHostHolder(dir, undefined, effects)).toEqual({});
  });

  it("names the same holder when the recorded process has to be asked", async () => {
    const dir = supportDir();
    connection(dir, { pid: 100, hostLifetime: "background", hostBuildId: "b1" });
    const asked = (host: boolean) => ({ isPidAlive: (pid: number) => pid === 100, isHostProcess: async () => host });
    expect(await findHostHolder(dir, undefined, asked(true))).toEqual({ pid: 100, lifetime: "background", buildId: "b1" });
    expect(await findHostHolder(dir, undefined, asked(false))).toEqual({});
    expect(await findHostHolder(dir, 100, asked(false))).toEqual({ pid: 100, lifetime: "background", buildId: "b1" });
  });

  it("is one line with a fixed first word", () => {
    expect(formatHostAlreadyRunningLine({ pid: 1 })).toBe('picky-host-already-running {"pid":1}');
    expect(parseHostAlreadyRunningLine("something else")).toBeUndefined();
  });
});
