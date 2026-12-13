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
 * The most calendar age a device inherits when the reachable clock first counts it (`adoptReachableClock`): 14 days short
 * of the revocation, so updating to a build with the clock never revokes a device at once, even after the Mac was off for
 * months, and an old device gets the Mac's "disconnects in 14 days" mark instead.
 */
export const INHERITED_AGE_CAP_MS = (90 - 14) * 24 * 60 * 60 * 1000;

/** An older build saw this device after this one last counted it: it moved `lastSeenAt` and left `seenReachableAt`. */
function seenSinceCounted(device: DeviceRecord): boolean {
  if (!device.lastSeenAt || !device.seenReachableAt) return false;
  const seen = Date.parse(device.lastSeenAt);
  const counted = Date.parse(device.seenReachableAt);
  return Number.isFinite(seen) && Number.isFinite(counted) && seen > counted;
}

/**
 * A device not seen for this long is revoked by the gateway itself (docs/remote-pwa-plan.md "보안"): a lost phone or a
 * browser nobody opens any more should not keep a key to the Mac. "Seen" is the last `hello`, or the pairing for a device
 * that never connected. The time is counted on the gateway's reachable clock (`reachable-clock.ts`, decision 28): only while
 * a phone could have connected, so a Mac left off for months does not revoke every phone the moment it comes back.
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
  /**
   * The reachable clock's total (`ReachableClock.now`) when it was last seen: the inactivity revocation counts from here.
   * Absent only on a device stored by a build before it, which `adoptReachableClock` fills in at load.
   */
  seenReachableMs?: number;
  /**
   * When `seenReachableMs` was written, on the wall clock. An older build moves `lastSeenAt` but not this, so a `lastSeenAt`
   * after it means the device was seen while that build ran, and `adoptReachableClock` counts it again from there.
   */
  seenReachableAt?: string;
  /** `false`: this device gets no push when an inbox item arrives (phone settings). Absent means on. */
  pushInbox?: false;
  /** `false`: this device gets no push when an alarm rings (phone settings). Absent means on. */
  pushAlarms?: false;
}

/** This device's switches for the pushes that are not about a room. */
export interface DevicePushKinds {
  inbox?: boolean;
  alarms?: boolean;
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

  /** `reachableNow`: the reachable clock's total (`ReachableClock.now`); 0 for a store nothing counts for (tests). */
  constructor(private readonly dataDir: string, private readonly reachableNow: () => number = () => 0) {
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

  /**
   * Gives a device the reachable clock knows nothing about its starting point: one stored by a build before the clock, and
   * one an older build saw after this one last counted it (`lastSeenAt` newer than `seenReachableAt`: the gateway was
   * downgraded for a while). It inherits its calendar age, which may include time the Mac was off, so the age is capped at
   * `INHERITED_AGE_CAP_MS`: the first start of this build revokes nothing, and a device older than that is marked on the
   * Mac at once and goes only if it stays unused for the 14 days left. A date that does not parse starts now.
   *
   * A device whose starting point lies ahead of the total (the total's file was lost, restored, or not written before a
   * crash) is brought back to now, so a lost file delays its revocation by at most the 90 days, not by everything counted
   * before. Written at once, so a restart does not count the calendar again.
   */
  async adoptReachableClock(wallNowMs: number): Promise<void> {
    const reachable = this.reachableNow();
    const stamp = new Date(wallNowMs).toISOString();
    let changed = false;
    this.devices = this.devices.map((device) => {
      const counted = typeof device.seenReachableMs === "number" && Number.isFinite(device.seenReachableMs);
      if (counted && !seenSinceCounted(device)) {
        if ((device.seenReachableMs as number) <= reachable) return device;
        changed = true;
        return { ...device, seenReachableMs: reachable, seenReachableAt: stamp };
      }
      changed = true;
      const seenAt = Date.parse(device.lastSeenAt ?? device.createdAt);
      const ago = Number.isFinite(seenAt) ? Math.min(Math.max(0, wallNowMs - seenAt), INHERITED_AGE_CAP_MS) : 0;
      return { ...device, seenReachableMs: reachable - ago, seenReachableAt: stamp };
    });
    if (changed) await this.persist();
  }

  /** Devices not seen for `DEVICE_INACTIVITY_REVOKE_MS` of reachable time. */
  inactive(): DeviceRecord[] {
    const reachable = this.reachableNow();
    return this.devices.filter((device) => reachable - this.seenReachable(device, reachable) >= DEVICE_INACTIVITY_REVOKE_MS);
  }

  /**
   * When the gateway would revoke this device for inactivity if the Mac stays reachable from now on: the earliest it can
   * happen (time the Mac is off or locked moves it later).
   */
  autoRevokeAt(device: DeviceRecord, wallNowMs: number): Date {
    const reachable = this.reachableNow();
    const left = DEVICE_INACTIVITY_REVOKE_MS - (reachable - this.seenReachable(device, reachable));
    return new Date(wallNowMs + Math.max(0, left));
  }

  private seenReachable(device: DeviceRecord, reachable: number): number {
    return typeof device.seenReachableMs === "number" && Number.isFinite(device.seenReachableMs) ? device.seenReachableMs : reachable;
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
    const now = new Date().toISOString();
    const device: DeviceRecord = {
      id: `dev_${randomId(6)}`,
      name,
      tokenHash: hashDeviceToken(token),
      createdAt: now,
      seenReachableMs: this.reachableNow(),
      seenReachableAt: now,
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
    const now = new Date().toISOString();
    await this.update(deviceId, (device) => ({
      ...device,
      lastSeenAt: now,
      seenReachableMs: this.reachableNow(),
      seenReachableAt: now,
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
    await this.update(deviceId, (device) => ({ ...device, lastSeenAt: at.toISOString(), seenReachableMs: this.reachableNow(), seenReachableAt: at.toISOString() }));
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

  /** Turns this device's inbox and alarm pushes off or on; a kind left out stays as it was. */
  async setPushKinds(deviceId: string, kinds: DevicePushKinds): Promise<boolean> {
    return this.update(deviceId, (device) => {
      const { pushInbox, pushAlarms, ...rest } = device;
      const inbox = kinds.inbox ?? pushInbox !== false;
      const alarms = kinds.alarms ?? pushAlarms !== false;
      return { ...rest, ...(inbox ? {} : { pushInbox: false as const }), ...(alarms ? {} : { pushAlarms: false as const }) };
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

  hubDevices(onlineDeviceIds: ReadonlySet<string>, wallNowMs = Date.now()): HubDevice[] {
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
      autoRevokeAt: this.autoRevokeAt(device, wallNowMs).toISOString(),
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
