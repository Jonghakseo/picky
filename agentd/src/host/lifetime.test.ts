import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { acquireHostLock, describeHostHolder, formatHostAlreadyRunningLine, parseHostAlreadyRunningLine, hostPidPath, hostTokenPath, parseHostLifetime, readBuildInfo, readOrCreateHostToken } from "./lifetime.js";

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
    expect(statSync(hostTokenPath(dir)).mode & 0o777).toBe(0o600);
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

  it("is one line with a fixed first word", () => {
    expect(formatHostAlreadyRunningLine({ pid: 1 })).toBe('picky-host-already-running {"pid":1}');
    expect(parseHostAlreadyRunningLine("something else")).toBeUndefined();
  });
});
