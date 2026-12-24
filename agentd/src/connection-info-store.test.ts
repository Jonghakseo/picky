import { access, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { expectPrivateToUser } from "./__tests__/private-path.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { ConnectionInfoPublisher, connectionInfoPath, readConnectionInfo, removeConnectionInfo, writeConnectionInfo } from "./connection-info-store.js";
import { HostConnectionFile } from "./host/connection-file.js";

describe("connection info store", () => {
  it("writes a Picky daemon connection file only the user can read, for Pi extensions", async () => {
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
    expectPrivateToUser(path);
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

  it("keeps the primary's HTTP base apart from the endpoint, and refuses a base that is not a URL", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-connection-info-"));
    const info = {
      protocolVersion: PROTOCOL_VERSION,
      url: "ws://127.0.0.1:17631",
      primaryHttpUrl: "http://127.0.0.1:50123",
      token: "secret-token",
      port: 17631,
      pid: process.pid,
      appSupportDir: root,
      defaultCwd: "/tmp/project",
      startedAt: "2026-05-02T00:00:00.000Z",
    } as const;

    await writeConnectionInfo(root, info);

    await expect(readConnectionInfo(root)).resolves.toEqual(info);
    await expect(writeConnectionInfo(root, { ...info, primaryHttpUrl: "not a url" })).rejects.toThrow();
  });
});

describe("the Host's connection file", () => {
  const options = (root: string, primaryPort: () => number | undefined) => ({ appSupportDir: root, token: "host-token", port: 17631, pid: 4242, startedAt: "2026-05-02T00:00:00.000Z", hostBuildId: "0.21.0+812.abc1234", hostLifetime: "background" as const, hostRunId: "run-1", primaryPort });

  it("names the Host's endpoint, and says where the primary's HTTP is only once the primary is ready", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-host-connection-"));
    let primaryPort: number | undefined;
    const file = new HostConnectionFile({ ...options(root, () => primaryPort), fallbackCwd: "/launch/folder" });

    await file.publish();
    const early = await readConnectionInfo(root);
    primaryPort = 50123;
    await file.publish();
    const ready = await readConnectionInfo(root);

    expect(early).toMatchObject({ url: "ws://127.0.0.1:17631", token: "host-token", port: 17631, pid: 4242, defaultCwd: "/launch/folder", hostBuildId: "0.21.0+812.abc1234", hostLifetime: "background", hostRunId: "run-1" });
    expect(early).not.toHaveProperty("primaryHttpUrl");
    expect(ready.primaryHttpUrl).toBe("http://127.0.0.1:50123");
    expectPrivateToUser(connectionInfoPath(root));
  });

  it("follows the user's default folder, and never writes again once removed", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-host-connection-"));
    const file = new HostConnectionFile(options(root, () => 50123));
    await file.publish();

    file.setDefaultCwd("/work/elsewhere");
    await file.publish();
    expect((await readConnectionInfo(root)).defaultCwd).toBe("/work/elsewhere");

    await file.remove();
    file.setDefaultCwd("/work/late");
    await file.publish();
    await expect(access(connectionInfoPath(root))).rejects.toThrow();
  });
});
