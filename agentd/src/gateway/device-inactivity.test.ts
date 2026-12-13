/**
 * The inactivity revocation counts only the time a phone could have connected (docs/remote-pwa-plan.md decision 28), and a
 * phone revoked that way is told why when it opens the app with its old cookie.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseGatewayConfig } from "./config.js";
import { GatewayCore } from "./core.js";
import { createDeviceToken, DEVICE_INACTIVITY_REVOKE_MS, hashDeviceToken } from "./device-store.js";
import { REACHABLE_MAX_STEP_MS, REACHABLE_TIME_FILE } from "./reachable-clock.js";
import { MAX_REVOKED_DEVICES, REVOKED_DEVICE_MEMORY_MS, RevokedDevices } from "./revoked-devices.js";
import { GatewayServer } from "./server.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const HUB_TOKEN = "hub-token";

let supportDir: string;
let monotonic = 0;

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-device-inactivity-"));
  monotonic = 1_000;
});

afterEach(async () => {
  await rm(supportDir, { recursive: true, force: true });
});

function config(env: Record<string, string> = {}) {
  return parseGatewayConfig({
    env: { PICKY_GATEWAY_HUB_TOKEN: HUB_TOKEN, PICKY_APP_SUPPORT_DIR: supportDir, PICKY_GATEWAY_PORT: "0", PICKY_GATEWAY_WEB_ROOT: join(supportDir, "web"), ...env },
    entryDir: join(supportDir, "dist", "gateway"),
  });
}

/** A gateway whose reachable clock this test moves, a day per tick unless `maxStepMs` says otherwise. */
async function startCore(options: { maxStepMs?: number; env?: Record<string, string> } = {}): Promise<GatewayCore> {
  const core = new GatewayCore({
    config: config(options.env),
    reachableClock: { monotonicNow: () => monotonic, maxStepMs: options.maxStepMs ?? DAY_MS },
  });
  await core.remoteLock.load();
  await core.reachable.load();
  await core.devices.load();
  await core.revokedDevices.load();
  return core;
}

/** Stops a gateway the way `GatewayServer.stop` does: the reachable time written first. */
async function stopCore(core: GatewayCore): Promise<void> {
  await core.reachable.stop();
  core.stop();
  await core.audit.flush();
}

/** Moves the gateway's monotonic clock on, a day per tick, as a gateway that keeps running does. */
function run(core: GatewayCore, days: number): void {
  for (let day = 0; day < days; day += 1) {
    monotonic += DAY_MS;
    core.reachable.tick();
  }
}

/** What a gateway left on disk: the reachable time it counted, and one device last seen at `seenReachableMs` of it. */
async function leftOnDisk(reachableMs: number, device: { id: string; seenReachableMs: number; lastSeenAt: string; tokenHash?: string }): Promise<void> {
  await mkdir(join(supportDir, "Remote"), { recursive: true });
  await writeFile(join(supportDir, "Remote", REACHABLE_TIME_FILE), JSON.stringify({ version: 1, reachableMs }));
  const record = { name: device.id, createdAt: device.lastSeenAt, seenReachableAt: device.lastSeenAt, pushSubscriptions: [], tokenHash: "00".repeat(32), ...device };
  await writeFile(join(supportDir, "Remote", "devices.json"), JSON.stringify({ version: 1, devices: [record] }));
}

const ids = (core: GatewayCore) => core.devices.list().map((device) => device.id);
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();

describe("inactivity counted on the time phones could connect", () => {
  it("keeps a phone seen 91 days ago after the Mac was off for 100 of them, and revokes it after 90 days the gateway ran", async () => {
    // Seen one day before the gateway stopped; the Mac then stayed off for 100 days.
    await leftOnDisk(40 * DAY_MS, { id: "dev_phone", seenReachableMs: 39 * DAY_MS, lastSeenAt: daysAgo(101) });
    const core = await startCore();

    await core.revokeInactiveDevices();
    expect(ids(core)).toEqual(["dev_phone"]);

    run(core, 88);
    await core.revokeInactiveDevices();
    expect(ids(core)).toEqual(["dev_phone"]);

    run(core, 1);
    await core.revokeInactiveDevices();
    expect(ids(core)).toEqual([]);
    await stopCore(core);
  });

  it("does not revoke everything when the clocks jump far ahead", async () => {
    await leftOnDisk(10 * DAY_MS, { id: "dev_phone", seenReachableMs: 10 * DAY_MS, lastSeenAt: daysAgo(0) });
    const core = await startCore({ maxStepMs: REACHABLE_MAX_STEP_MS });

    // The wall clock set two years ahead, and a monotonic step of 200 days (a stalled process) in one tick.
    monotonic += 200 * DAY_MS;
    core.reachable.tick();
    await core.revokeInactiveDevices(Date.now() + 730 * DAY_MS);

    expect(ids(core)).toEqual(["dev_phone"]);
    expect(core.reachable.now()).toBeLessThanOrEqual(10 * DAY_MS + REACHABLE_MAX_STEP_MS);
    await stopCore(core);
  });

  it("does not count the time remote access was locked", async () => {
    await leftOnDisk(0, { id: "dev_phone", seenReachableMs: 0, lastSeenAt: daysAgo(0) });
    const core = await startCore();
    expect(await core.lockRemote({ kind: "messenger", channel: "telegram", userId: "1" })).toBe("locked");

    run(core, 120);
    await core.revokeInactiveDevices();
    expect(ids(core)).toEqual(["dev_phone"]);

    await core.releaseRemoteLock();
    run(core, 90);
    await core.revokeInactiveDevices();
    expect(ids(core)).toEqual([]);
    await stopCore(core);
  });

  it("does not count the time the web channel was off", async () => {
    await leftOnDisk(0, { id: "dev_phone", seenReachableMs: 0, lastSeenAt: daysAgo(0) });
    const core = await startCore({ env: { PICKY_GATEWAY_WEB: "0" } });

    run(core, 120);
    await core.revokeInactiveDevices();

    expect(ids(core)).toEqual(["dev_phone"]);
    await stopCore(core);
  });

  it("keeps the count across restarts, without the time in between", async () => {
    await leftOnDisk(0, { id: "dev_phone", seenReachableMs: 0, lastSeenAt: daysAgo(0) });
    const first = await startCore();
    run(first, 60);
    await stopCore(first);

    // The next run starts on a fresh monotonic clock, long after.
    monotonic = 5;
    const second = await startCore();
    expect(second.reachable.now()).toBe(60 * DAY_MS);
    run(second, 30);
    await second.revokeInactiveDevices();
    expect(ids(second)).toEqual([]);
    await stopCore(second);
  });

  /** Devices stored by a build before the reachable clock: no `seenReachableMs`, no reachable-time file. */
  async function olderBuildDevices(devices: Array<{ id: string; lastSeenAt: string }>): Promise<void> {
    await mkdir(join(supportDir, "Remote"), { recursive: true });
    const records = devices.map((device, index) => ({ name: device.id, createdAt: daysAgo(300), tokenHash: String(index).padStart(64, "0"), pushSubscriptions: [], ...device }));
    await writeFile(join(supportDir, "Remote", "devices.json"), JSON.stringify({ version: 1, devices: records }));
  }

  it("revokes nothing on the first start after the update, even after the Mac was off for months", async () => {
    // Seen 101 days ago by the older build, then the Mac stayed off and was updated.
    await olderBuildDevices([{ id: "dev_quiet", lastSeenAt: daysAgo(101) }, { id: "dev_back", lastSeenAt: daysAgo(101) }]);
    const core = await startCore();

    await core.revokeInactiveDevices();
    expect(ids(core)).toEqual(["dev_quiet", "dev_back"]);
    // Written at once, capped 14 days short of the revocation, so the Mac marks it right away.
    const stored = JSON.parse(await readFile(join(supportDir, "Remote", "devices.json"), "utf8")) as { devices: Array<{ seenReachableMs?: number }> };
    expect(stored.devices[0]?.seenReachableMs).toBe(-76 * DAY_MS);
    const now = Date.parse("2026-12-13T00:00:00.000Z");
    expect(core.devices.hubDevices(new Set(), now)[0]?.autoRevokeAt).toBe(new Date(now + 14 * DAY_MS).toISOString());

    // One of them connects within those 14 days and stays; the other does not and goes.
    run(core, 13);
    await core.devices.touch("dev_back");
    run(core, 1);
    await core.revokeInactiveDevices();
    expect(ids(core)).toEqual(["dev_back"]);
    await stopCore(core);
  });

  it("gives a device seen 30 days ago by the older build those 30 days", async () => {
    await olderBuildDevices([{ id: "dev_recent", lastSeenAt: daysAgo(30) }]);
    const core = await startCore();
    await core.revokeInactiveDevices();

    run(core, 59);
    await core.revokeInactiveDevices();
    expect(ids(core)).toEqual(["dev_recent"]);
    run(core, 1);
    await core.revokeInactiveDevices();
    expect(ids(core)).toEqual([]);
    await stopCore(core);
  });

  it("counts again from what an older build saw after a downgrade, so a device used meanwhile is not revoked early", async () => {
    // This build counted it 85 days ago (on both clocks); an older build then ran for a while and saw it 5 days ago.
    await leftOnDisk(100 * DAY_MS, { id: "dev_phone", seenReachableMs: 15 * DAY_MS, lastSeenAt: daysAgo(5) });
    const devicesFile = join(supportDir, "Remote", "devices.json");
    const file = JSON.parse(await readFile(devicesFile, "utf8")) as { devices: Array<Record<string, unknown>> };
    file.devices[0]!.seenReachableAt = daysAgo(85);
    await writeFile(devicesFile, JSON.stringify(file));
    const core = await startCore();
    await core.revokeInactiveDevices();

    // Counted only from this build, it would be gone after 5 more days.
    run(core, 10);
    await core.revokeInactiveDevices();
    expect(ids(core)).toEqual(["dev_phone"]);
    // Its 5 calendar days were inherited, so it goes 85 more days of reachable time after them.
    run(core, 75);
    await core.revokeInactiveDevices();
    expect(ids(core)).toEqual([]);
    await stopCore(core);
  });

  it("delays a device by at most 90 days when the counted time was lost", async () => {
    // Two years counted, then the file went missing: the device's starting point lies far ahead of the new total.
    await leftOnDisk(730 * DAY_MS, { id: "dev_lost", seenReachableMs: 720 * DAY_MS, lastSeenAt: daysAgo(10) });
    await rm(join(supportDir, "Remote", REACHABLE_TIME_FILE));
    const core = await startCore();

    await core.revokeInactiveDevices();
    expect(ids(core)).toEqual(["dev_lost"]);
    run(core, 90);
    await core.revokeInactiveDevices();
    expect(ids(core)).toEqual([]);
    await stopCore(core);
  });

  it("writes the counted time again after a write failed", async () => {
    const core = await startCore();
    // `Remote` is a file for a moment, so the first write fails.
    await rm(join(supportDir, "Remote"), { recursive: true, force: true });
    await writeFile(join(supportDir, "Remote"), "not a folder");
    run(core, 3);
    await expect(core.reachable.save()).rejects.toThrow();
    await rm(join(supportDir, "Remote"));
    await mkdir(join(supportDir, "Remote"));
    run(core, 1);
    await core.reachable.save();
    const saved = JSON.parse(await readFile(join(supportDir, "Remote", REACHABLE_TIME_FILE), "utf8")) as { reachableMs: number };
    expect(saved.reachableMs).toBe(4 * DAY_MS);
    await stopCore(core);
  });

  it("tells the Mac the earliest time a quiet device goes", async () => {
    await leftOnDisk(100 * DAY_MS, { id: "dev_phone", seenReachableMs: 20 * DAY_MS, lastSeenAt: daysAgo(80) });
    const core = await startCore();
    const now = Date.parse("2026-12-13T00:00:00.000Z");

    const [device] = core.devices.hubDevices(new Set(), now);

    expect(device?.autoRevokeAt).toBe(new Date(now + 10 * DAY_MS).toISOString());
    await stopCore(core);
  });
});

describe("a phone revoked for inactivity is told why", () => {
  let gateway: GatewayServer;
  let origin = "";

  async function startGateway(): Promise<void> {
    gateway = new GatewayServer({ config: config(), reachableClock: { monotonicNow: () => monotonic, maxStepMs: DAY_MS } });
    const port = await gateway.start();
    origin = `http://127.0.0.1:${port}`;
  }

  afterEach(async () => {
    await gateway?.stop();
  });

  async function me(cookie?: string, ip = "203.0.113.50"): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await fetch(`${origin}/api/me`, { headers: { "x-forwarded-for": ip, ...(cookie ? { cookie: `picky_remote=${cookie}` } : {}) } });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  }

  it("answers that cookie with the reason, and nothing else with it", async () => {
    const revokedToken = createDeviceToken();
    await leftOnDisk(DEVICE_INACTIVITY_REVOKE_MS, { id: "dev_quiet", seenReachableMs: 0, lastSeenAt: daysAgo(0), tokenHash: hashDeviceToken(revokedToken) });
    await startGateway();
    // The start's sweep revoked it: 90 days of reachable time since it was seen.
    expect(gateway.core.devices.list()).toEqual([]);

    const told = await me(revokedToken);
    expect(told.status).toBe(200);
    expect(told.body).toMatchObject({ paired: false, revoked: "inactivity" });

    expect((await me()).body.revoked).toBeUndefined();
    expect((await me(createDeviceToken())).body.revoked).toBeUndefined();
  });

  it("gives no reason to a device the Mac removed", async () => {
    await startGateway();
    const { device, token } = await gateway.core.devices.add("Phone");
    await gateway.core.revokeDevice(device.id, "hub");

    const answer = await me(token);

    expect(answer.body).toMatchObject({ paired: false });
    expect(answer.body.revoked).toBeUndefined();
  });

  it("does not count the revoked cookie as a guess", async () => {
    await startGateway();
    const { device, token } = await gateway.core.devices.add("Phone");
    await gateway.core.revokeDevice(device.id, "inactivity");

    for (let launch = 0; launch < 8; launch += 1) expect((await me(token, "203.0.113.77")).status).toBe(200);
  });
});

describe("revoked cookies are remembered for a while, and only so many", () => {
  it("keeps remembering after a write failed", async () => {
    const remote = join(supportDir, "Remote");
    await writeFile(remote, "not a folder");
    const store = new RevokedDevices(remote);
    await expect(store.remember("aa".repeat(32), "inactivity", new Date())).rejects.toThrow();
    await rm(remote);
    await mkdir(remote);
    await store.remember("bb".repeat(32), "inactivity", new Date());
    const reloaded = new RevokedDevices(remote);
    await reloaded.load();
    expect(reloaded.reasonFor("bb".repeat(32), Date.now())).toBe("inactivity");
    expect(reloaded.reasonFor("aa".repeat(32), Date.now())).toBe("inactivity");
  });

  it("forgets a cookie after its memory and keeps at most the newest", async () => {
    const store = new RevokedDevices(join(supportDir, "Remote"));
    await store.load();
    const start = Date.parse("2026-12-13T00:00:00.000Z");
    await store.remember("aa".repeat(32), "inactivity", new Date(start));
    expect(store.reasonFor("aa".repeat(32), start + REVOKED_DEVICE_MEMORY_MS - 1)).toBe("inactivity");
    expect(store.reasonFor("aa".repeat(32), start + REVOKED_DEVICE_MEMORY_MS)).toBeUndefined();

    for (let index = 0; index < MAX_REVOKED_DEVICES + 1; index += 1) {
      await store.remember(index.toString(16).padStart(64, "0"), "inactivity", new Date(start + index));
    }
    const reloaded = new RevokedDevices(join(supportDir, "Remote"));
    await reloaded.load();
    expect(reloaded.reasonFor("aa".repeat(32), start + MAX_REVOKED_DEVICES + 10)).toBeUndefined();
    expect(reloaded.reasonFor((0).toString(16).padStart(64, "0"), start + MAX_REVOKED_DEVICES + 10)).toBeUndefined();
    expect(reloaded.reasonFor((MAX_REVOKED_DEVICES).toString(16).padStart(64, "0"), start + MAX_REVOKED_DEVICES + 10)).toBe("inactivity");
  });
});

