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
import { lockoutKey } from "./lockout.js";
import { dataPath, ensureDirectory, randomId, readJsonFile, writeJsonFileAtomic } from "./storage.js";

/**
 * A device not seen for this long is revoked by the gateway itself (docs/remote-pwa-plan.md "보안"): a lost phone or a
 * browser nobody opens any more should not keep a key to the Mac. "Seen" is the last `hello` (`lastSeenAt`), or the
 * pairing for a device that never connected.
 */
export const DEVICE_INACTIVITY_REVOKE_MS = 90 * 24 * 60 * 60 * 1000;

/** A device remembers at most this many addresses it connected from; the oldest goes first. */
export const MAX_KNOWN_ADDRESSES_PER_DEVICE = 50;

/**
 * How a device's address is remembered (`knownAddresses`): a public IPv4 by its /24 and a public IPv6 by its /64, a private
 * IPv6 whole (`lockoutKey`). A phone on mobile data moves within its carrier's block from one connection to the next, and
 * each move would otherwise read as an address it had never used.
 */
export function addressKey(ip: string): string {
  const key = lockoutKey(ip);
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(key);
  return v4 ? `${v4[1]}.${v4[2]}.${v4[3]}.0/24` : key;
}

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
  /**
   * Rooms this device turned pushes off for (the room menu's "turn off notifications"): no push about them reaches it, questions
   * included. Absent means none. Unread marks and the badge still count them.
   */
  mutedRoomIds?: string[];
  /**
   * Addresses this device connected from, by `addressKey` (a public IPv4 by its /24, IPv6 by its /64), oldest first. Only
   * to notice a new one
   * (`device.newAddress` in the audit log); never sent anywhere. Absent on a device paired before it existed.
   */
  knownAddresses?: string[];
  /** Where it last connected from, for the Mac's device list. */
  lastIp?: string;
  lastIngress?: string;
}

/** A device keeps at most this many muted rooms; muting one more lets the oldest go. */
export const MAX_MUTED_ROOMS_PER_DEVICE = 500;

interface DevicesFile {
  version: 1;
  devices: DeviceRecord[];
}

function withMutedRooms(device: DeviceRecord, roomIds: string[]): DeviceRecord {
  const { mutedRoomIds: _previous, ...rest } = device;
  return roomIds.length > 0 ? { ...rest, mutedRoomIds: roomIds.slice(-MAX_MUTED_ROOMS_PER_DEVICE) } : rest;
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

  async add(name: string, options: { local?: boolean; ip?: string } = {}): Promise<{ device: DeviceRecord; token: string }> {
    const token = createDeviceToken();
    const device: DeviceRecord = {
      id: `dev_${randomId(6)}`,
      name,
      tokenHash: hashDeviceToken(token),
      createdAt: new Date().toISOString(),
      ...(options.local ? { local: true } : {}),
      // The address it paired from is not news when it connects from there.
      ...(options.ip ? { knownAddresses: [addressKey(options.ip)] } : {}),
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

  /**
   * A socket of this device opened from `ip`: remembered as its last address, and true when it is one this device has not
   * used before. A device with no list yet (paired before it existed) starts one quietly.
   */
  async noteAddress(deviceId: string, ip: string, ingress: string | undefined): Promise<boolean> {
    const key = addressKey(ip);
    let isNew = false;
    await this.update(deviceId, (device) => {
      const known = device.knownAddresses;
      isNew = known !== undefined && !known.includes(key);
      const next = known?.includes(key) ? known : [...(known ?? []), key].slice(-MAX_KNOWN_ADDRESSES_PER_DEVICE);
      const { lastIngress: _previous, ...rest } = device;
      return { ...rest, knownAddresses: next, lastIp: ip, ...(ingress ? { lastIngress: ingress } : {}) };
    });
    return isNew;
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

  /** Turns this device's pushes for one room off or on again. False for an unknown device. */
  async setRoomMuted(deviceId: string, roomId: string, muted: boolean): Promise<boolean> {
    return this.update(deviceId, (device) => withMutedRooms(device, [...(device.mutedRoomIds ?? []).filter((id) => id !== roomId), ...(muted ? [roomId] : [])]));
  }

  /** A room that no longer exists leaves every device's muted list. Returns the devices whose list changed. */
  async forgetMutedRoom(roomId: string): Promise<string[]> {
    const changed = this.devices.filter((device) => device.mutedRoomIds?.includes(roomId)).map((device) => device.id);
    for (const deviceId of changed) {
      await this.update(deviceId, (device) => withMutedRooms(device, (device.mutedRoomIds ?? []).filter((id) => id !== roomId)));
    }
    return changed;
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
      ...(device.lastIp ? { lastIp: device.lastIp } : {}),
      ...(device.lastIngress ? { lastIngress: device.lastIngress as HubDevice["lastIngress"] } : {}),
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
