/**
 * The gateway can run for weeks, so expired uploads and orphaned dictation
 * recordings must be swept while it runs, not only when it starts.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseGatewayConfig } from "./config.js";
import { GatewayCore, MAINTENANCE_INTERVAL_MS, TEMPORARY_FILE_MAX_AGE_MS } from "./core.js";
import { UPLOAD_RETENTION_MS } from "./uploads.js";
import type { ClientHandle } from "./core.js";

let supportDir: string;
let core: GatewayCore;

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-core-maintenance-"));
  core = new GatewayCore({
    config: parseGatewayConfig({
      env: { PICKY_GATEWAY_HUB_TOKEN: "hub-token", PICKY_APP_SUPPORT_DIR: supportDir },
      entryDir: join(supportDir, "dist", "gateway"),
    }),
  });
});

afterEach(async () => {
  vi.useRealTimers();
  core.stop();
  await rm(supportDir, { recursive: true, force: true });
});

async function seed(relativePath: string, ageMs: number): Promise<string> {
  const path = join(supportDir, "Remote", relativePath);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, "x");
  const when = new Date(Date.now() - ageMs);
  await utimes(path, when, when);
  return path;
}

async function ageDirectory(relativePath: string, ageMs: number): Promise<void> {
  const when = new Date(Date.now() - ageMs);
  await utimes(join(supportDir, "Remote", relativePath), when, when);
}

describe("gateway housekeeping", () => {
  it("removes stale tmp files and expired uploads but keeps fresh ones", async () => {
    await seed("tmp/old.m4a", TEMPORARY_FILE_MAX_AGE_MS + 60_000);
    await seed("tmp/fresh.m4a", 1_000);
    await seed("uploads/expiredupload/a.png", 0);
    await ageDirectory("uploads/expiredupload", UPLOAD_RETENTION_MS + 60_000);
    await seed("uploads/liveupload/a.png", 0);

    await core.runMaintenance();

    expect(await readdir(join(supportDir, "Remote", "tmp"))).toEqual(["fresh.m4a"]);
    expect(await readdir(join(supportDir, "Remote", "uploads"))).toEqual(["liveupload"]);
  });

  it("sweeps again on a timer while running, and stops sweeping after stop()", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const staleAge = TEMPORARY_FILE_MAX_AGE_MS + 60_000;
    const exists = async () => (await readdir(join(supportDir, "Remote", "tmp"))).includes("orphan.m4a");
    await seed("tmp/orphan.m4a", staleAge);
    await core.start();
    // start() sweeps once up front.
    expect(await exists()).toBe(false);

    await seed("tmp/orphan.m4a", staleAge);
    await vi.advanceTimersByTimeAsync(MAINTENANCE_INTERVAL_MS);
    await vi.waitFor(async () => expect(await exists()).toBe(false));

    core.stop();
    const sweep = vi.spyOn(core, "runMaintenance");
    await seed("tmp/orphan.m4a", staleAge);
    await vi.advanceTimersByTimeAsync(MAINTENANCE_INTERVAL_MS * 2);
    expect(sweep).not.toHaveBeenCalled();
    expect(await exists()).toBe(true);
  });
});

describe("devices nobody has used for 90 days of reachable time", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const now = Date.parse("2026-12-12T00:00:00.000Z");
  const daysAgo = (days: number) => new Date(now - days * DAY_MS).toISOString();

  /**
   * Devices this build counted, each last seen `seenDaysAgo` days of reachable time ago (its calendar `lastSeenAt` the same),
   * with 400 days counted so far. The reachable clock (`reachable-clock.ts`) and its first-count rule have their own tests
   * in device-inactivity.test.ts.
   */
  const COUNTED_MS = 400 * DAY_MS;
  async function pair(devices: Array<{ id: string; createdAt: string; seenDaysAgo: number; lastSeenAt?: string }>): Promise<void> {
    await mkdir(join(supportDir, "Remote"), { recursive: true });
    await writeFile(join(supportDir, "Remote", "reachable-time.json"), JSON.stringify({ version: 1, reachableMs: COUNTED_MS }));
    const records = devices.map(({ seenDaysAgo, ...device }) => ({
      name: device.id,
      tokenHash: "00".repeat(32),
      pushSubscriptions: [],
      seenReachableMs: COUNTED_MS - seenDaysAgo * DAY_MS,
      seenReachableAt: device.lastSeenAt ?? device.createdAt,
      ...device,
    }));
    await writeFile(join(supportDir, "Remote", "devices.json"), JSON.stringify({ version: 1, devices: records }));
    await core.reachable.load();
    await core.devices.load();
  }

  async function auditLines(): Promise<Array<Record<string, unknown>>> {
    await core.audit.flush();
    const text = await readFile(join(supportDir, "Remote", "audit.jsonl"), "utf8").catch(() => "");
    return text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  it("revokes a device last seen 91 days ago, keeps one seen 89 days ago, and says why in the audit log", async () => {
    await pair([
      { id: "dev_old", createdAt: daysAgo(200), lastSeenAt: daysAgo(91), seenDaysAgo: 91 },
      { id: "dev_recent", createdAt: daysAgo(200), lastSeenAt: daysAgo(89), seenDaysAgo: 89 },
      // Never connected after pairing: the pairing is when it was last seen.
      { id: "dev_never", createdAt: daysAgo(91), seenDaysAgo: 91 },
    ]);

    await core.runMaintenance(now);

    expect(core.devices.list().map((device) => device.id)).toEqual(["dev_recent"]);
    const revokes = (await auditLines()).filter((line) => line.action === "device.revoke");
    expect(revokes).toEqual([
      expect.objectContaining({ deviceId: "dev_old", by: "inactivity", lastSeenAt: daysAgo(91) }),
      expect.objectContaining({ deviceId: "dev_never", by: "inactivity", lastSeenAt: daysAgo(91) }),
    ]);
    // Gone from the store means its cookie no longer matches a device.
    const stored = JSON.parse(await readFile(join(supportDir, "Remote", "devices.json"), "utf8")) as { devices: Array<{ id: string }> };
    expect(stored.devices.map((device) => device.id)).toEqual(["dev_recent"]);
  });

  it("keeps a device whose socket is open right now", async () => {
    await pair([{ id: "dev_open", createdAt: daysAgo(200), lastSeenAt: daysAgo(120), seenDaysAgo: 120 }]);
    const client: ClientHandle = { deviceId: "dev_open", visible: true, openRooms: new Set(), send: () => {}, close: () => {} };
    core.clients.add(client);

    await core.runMaintenance(now);

    expect(core.devices.list().map((device) => device.id)).toEqual(["dev_open"]);
  });

  it("counts a connection that outlived the window as use, so the device stays after it closes", async () => {
    // The last `hello` was 91 days ago, and the phone has been connected ever since.
    await pair([{ id: "dev_long", createdAt: daysAgo(200), lastSeenAt: daysAgo(91), seenDaysAgo: 91 }]);
    const client: ClientHandle = { deviceId: "dev_long", visible: true, openRooms: new Set(), send: () => {}, close: () => {} };
    core.clients.add(client);
    await core.runMaintenance(now);

    // The connection drops; the next sweep an hour later must not take the device that was in use until now.
    core.clients.delete(client);
    await core.runMaintenance(now + MAINTENANCE_INTERVAL_MS);

    expect(core.devices.list().map((device) => device.id)).toEqual(["dev_long"]);
    expect((await auditLines()).filter((line) => line.action === "device.revoke")).toEqual([]);
  });

  it("checks when the gateway starts", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"], now });
    await pair([{ id: "dev_old", createdAt: daysAgo(200), lastSeenAt: daysAgo(91), seenDaysAgo: 91 }]);

    await core.start();

    expect(core.devices.list()).toEqual([]);
  });
});
