import { access, mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "./protocol.js";
import { ConnectionInfoPublisher, connectionInfoPath, readConnectionInfo, removeConnectionInfo, writeConnectionInfo } from "./connection-info-store.js";

describe("connection info store", () => {
  it("writes a 0600 Picky daemon connection file for Pi extensions", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-connection-info-"));
    const info = {
      protocolVersion: PROTOCOL_VERSION,
      url: "ws://127.0.0.1:17631",
      token: "secret-token",
      port: 17631,
      pid: process.pid,
      appSupportDir: root,
      defaultCwd: "/tmp/project",
      startedAt: "2026-05-02T00:00:00.000Z",
    } as const;

    const path = await writeConnectionInfo(root, info);

    expect(path).toBe(connectionInfoPath(root));
    await expect(readConnectionInfo(root)).resolves.toEqual(info);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it("removes stale connection info without failing if it is already gone", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-connection-info-"));
    await writeConnectionInfo(root, {
      protocolVersion: PROTOCOL_VERSION,
      url: "ws://127.0.0.1:17631",
      token: "secret-token",
      port: 17631,
      pid: process.pid,
      appSupportDir: root,
      defaultCwd: "/tmp/project",
      startedAt: "2026-05-02T00:00:00.000Z",
    });

    await expect(removeConnectionInfo(root)).resolves.toBeUndefined();
    await expect(removeConnectionInfo(root)).resolves.toBeUndefined();
  });

  it("rewrites the file with the daemon's current default folder and never recreates it after removal", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-connection-info-"));
    let defaultCwd = "/tmp/first";
    const publisher = new ConnectionInfoPublisher(root, () => ({
      protocolVersion: PROTOCOL_VERSION,
      url: "ws://127.0.0.1:17631",
      token: "secret-token",
      port: 17631,
      pid: process.pid,
      appSupportDir: root,
      defaultCwd,
      startedAt: "2026-05-02T00:00:00.000Z",
    }));

    await publisher.publish();
    defaultCwd = "/tmp/second";
    // Overlapping rewrites end with the newest value.
    await Promise.all([publisher.publish(), publisher.publish()]);
    expect((await readConnectionInfo(root)).defaultCwd).toBe("/tmp/second");

    // A change that lands while shutdown removes the file must not bring it back.
    defaultCwd = "/tmp/third";
    const late = publisher.publish();
    await publisher.remove();
    await expect(late).resolves.toBeUndefined();
    await expect(publisher.publish()).resolves.toBeUndefined();
    await expect(access(connectionInfoPath(root))).rejects.toThrow();
  });
});
