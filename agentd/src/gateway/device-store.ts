/**
 * Paired phones (`<dataDir>/devices.json`).
 *
 * Only `sha256(token)` is stored, so a stolen devices file cannot be replayed
 * as a cookie. Lookups are constant-time over the hash to keep the comparison
 * out of timing reach.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { HubDevice } from "../remote/hub-protocol.js";
import type { RemotePushSubscription } from "../remote/protocol.js";
import { dataPath, ensureDirectory, randomId, readJsonFile, writeJsonFileAtomic } from "./storage.js";

/**
 * A device not seen for this long is revoked by the gateway itself (docs/remote-pwa-plan.md "보안"): a lost phone or a
 * browser nobody opens any more should not keep a key to the Mac. "Seen" is the last `hello` (`lastSeenAt`), or the
 * pairing for a device that never connected.
 */
export const DEVICE_INACTIVITY_REVOKE_MS = 90 * 24 * 60 * 60 * 1000;

/** At most this many push subscriptions per device (docs 2.8). */
export const MAX_SUBSCRIPTIONS_PER_DEVICE = 5;

export interface StoredPushSubscription extends RemotePushSubscription {
  createdAt: string;
}

export interface DeviceRecord {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: string;
  lastSeenAt?: string;
  locale?: string;
  /** Paired from a browser on this Mac. Shown as "This Mac" on the Mac's device list. */
  local?: boolean;
  pushSubscriptions: StoredPushSubscription[];
  /**
   * Pickle pushes also while someone uses the Mac (phone settings, "also while using the Mac").
   * Absent means off: the Mac's dock already shows what the push would say.
   */
  pushWhileMacInUse?: boolean;
}

interface DevicesFile {
  version: 1;
  devices: DeviceRecord[];
}

export function hashDeviceToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createDeviceToken(): string {
  return randomBytes(32).toString("base64url");
}

export class DeviceStore {
  private devices: DeviceRecord[] = [];
  private readonly path: string;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly dataDir: string) {
    this.path = dataPath(dataDir, "devices.json");
  }

  async load(): Promise<void> {
    await ensureDirectory(this.dataDir);
    const file = await readJsonFile<DevicesFile>(this.path);
    this.devices = (file?.devices ?? []).map((device) => ({ ...device, pushSubscriptions: device.pushSubscriptions ?? [] }));
  }

  list(): readonly DeviceRecord[] {
    return this.devices;
  }

  /** Devices last seen (or paired, if never seen) `DEVICE_INACTIVITY_REVOKE_MS` or more before `nowMs`. A date that does not parse never counts. */
  inactive(nowMs: number): DeviceRecord[] {
    return this.devices.filter((device) => {
      const seenAt = Date.parse(device.lastSeenAt ?? device.createdAt);
      return Number.isFinite(seenAt) && nowMs - seenAt >= DEVICE_INACTIVITY_REVOKE_MS;
    });
  }

  get(deviceId: string): DeviceRecord | undefined {
    return this.devices.find((device) => device.id === deviceId);
  }

  findByToken(token: string): DeviceRecord | undefined {
    const candidate = Buffer.from(hashDeviceToken(token), "hex");
    return this.devices.find((device) => {
      const stored = Buffer.from(device.tokenHash, "hex");
      return stored.length === candidate.length && timingSafeEqual(stored, candidate);
    });
  }

  async add(name: string, options: { local?: boolean } = {}): Promise<{ device: DeviceRecord; token: string }> {
    const token = createDeviceToken();
    const device: DeviceRecord = {
      id: `dev_${randomId(6)}`,
      name,
      tokenHash: hashDeviceToken(token),
      createdAt: new Date().toISOString(),
      ...(options.local ? { local: true } : {}),
      pushSubscriptions: [],
    };
    this.devices = [...this.devices, device];
    await this.persist();
    return { device, token };
  }

  async remove(deviceId: string): Promise<boolean> {
    const next = this.devices.filter((device) => device.id !== deviceId);
    if (next.length === this.devices.length) return false;
    this.devices = next;
    await this.persist();
    return true;
  }

  async rename(deviceId: string, name: string): Promise<boolean> {
    return this.update(deviceId, (device) => ({ ...device, name }));
  }

  async touch(deviceId: string, locale?: string): Promise<void> {
    await this.update(deviceId, (device) => ({
      ...device,
      lastSeenAt: new Date().toISOString(),
      ...(locale ? { locale } : {}),
    }));
  }

  /** Records that the device is in use at `at` (an open connection the maintenance found), without a `hello`. */
  async markSeen(deviceId: string, at: Date): Promise<void> {
    await this.update(deviceId, (device) => ({ ...device, lastSeenAt: at.toISOString() }));
  }

  async addSubscription(deviceId: string, subscription: RemotePushSubscription): Promise<boolean> {
    return this.update(deviceId, (device) => {
      const kept = device.pushSubscriptions.filter((existing) => existing.endpoint !== subscription.endpoint);
      const next = [...kept, { ...subscription, createdAt: new Date().toISOString() }];
      // Oldest first, so trimming drops the stale ones.
      return { ...device, pushSubscriptions: next.slice(-MAX_SUBSCRIPTIONS_PER_DEVICE) };
    });
  }

  async setPushWhileMacInUse(deviceId: string, enabled: boolean): Promise<boolean> {
    return this.update(deviceId, (device) => {
      const { pushWhileMacInUse: _previous, ...rest } = device;
      return enabled ? { ...rest, pushWhileMacInUse: true } : rest;
    });
  }

  async removeSubscription(deviceId: string, endpoint: string): Promise<boolean> {
    return this.update(deviceId, (device) => ({
      ...device,
      pushSubscriptions: device.pushSubscriptions.filter((existing) => existing.endpoint !== endpoint),
    }));
  }

  hubDevices(onlineDeviceIds: ReadonlySet<string>): HubDevice[] {
    return this.devices.map((device) => ({
      id: device.id,
      name: device.name,
      createdAt: device.createdAt,
      ...(device.lastSeenAt ? { lastSeenAt: device.lastSeenAt } : {}),
      online: onlineDeviceIds.has(device.id),
      pushEnabled: device.pushSubscriptions.length > 0,
      ...(device.local ? { local: true } : {}),
    }));
  }

  private async update(deviceId: string, change: (device: DeviceRecord) => DeviceRecord): Promise<boolean> {
    const index = this.devices.findIndex((device) => device.id === deviceId);
    if (index < 0) return false;
    const next = [...this.devices];
    next[index] = change(next[index]);
    this.devices = next;
    await this.persist();
    return true;
  }

  private async persist(): Promise<void> {
    const file: DevicesFile = { version: 1, devices: this.devices };
    this.writing = this.writing.then(async () => {
      await ensureDirectory(this.dataDir);
      await writeJsonFileAtomic(this.path, file);
    });
    await this.writing;
  }
}
