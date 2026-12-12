/**
 * Fan-out across a device's subscriptions, and the pruning that keeps a phone
 * that uninstalled the PWA from costing a request on every notification.
 */
import { createDecipheriv, createECDH } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DeviceStore } from "../device-store.js";
import { deriveKeys } from "./encryption.js";
import { PushService } from "./push-service.js";
import type { PushFetch } from "./sender.js";

let root: string;
let devices: DeviceStore;
let deviceId: string;

const APPLE = "https://web.push.apple.com/one";
const FCM = "https://fcm.googleapis.com/fcm/send/two";

/**
 * The phone's key pair. Made per run instead of copied from RFC 8291, so the
 * test carries no private key; the payload check below is a round trip and
 * does not depend on which key it is.
 */
const userAgent = createECDH("prime256v1");
userAgent.generateKeys();

const subscription = (endpoint: string) => ({
  endpoint,
  keys: {
    p256dh: userAgent.getPublicKey("base64url"),
    auth: "BTBZMqHH6r4Tts7J_aSIgg",
  },
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "picky-push-"));
  devices = new DeviceStore(root);
  await devices.load();
  const added = await devices.add("iPhone");
  deviceId = added.device.id;
  await devices.addSubscription(deviceId, subscription(APPLE));
  await devices.addSubscription(deviceId, subscription(FCM));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function service(fetchImpl: PushFetch): PushService {
  return new PushService({ dataDir: root, devices, fetchImpl });
}

const notification = { roomId: "s1", roomTitle: "Pickle", kind: "completed" as const, badge: 2 };

/** Opens one aes128gcm push body the way the phone does, from the user agent's private key. */
function openPush(body: Buffer): unknown {
  const salt = body.subarray(0, 16);
  const keyLength = body[20] ?? 0;
  const serverPublicKey = body.subarray(21, 21 + keyLength);
  const record = body.subarray(21 + keyLength);
  const { keys } = subscription(APPLE);
  const { contentEncryptionKey, nonce } = deriveKeys({
    ecdhSecret: userAgent.computeSecret(serverPublicKey),
    authSecret: Buffer.from(keys.auth, "base64url"),
    userAgentPublicKey: Buffer.from(keys.p256dh, "base64url"),
    serverPublicKey,
    salt,
  });
  const decipher = createDecipheriv("aes-128-gcm", contentEncryptionKey, nonce);
  decipher.setAuthTag(record.subarray(-16));
  const padded = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
  // The padding delimiter that closes the only record.
  expect(padded.at(-1)).toBe(0x02);
  return JSON.parse(padded.subarray(0, -1).toString("utf8"));
}

describe("push service", () => {
  it("stays off until the Mac reports a public URL", async () => {
    const calls: string[] = [];
    const push = service(async (url) => { calls.push(url); return { status: 201 }; });
    await push.init();
    expect(push.enabled).toBe(false);
    expect(await push.notify([deviceId], notification)).toBe(0);
    expect(calls).toHaveLength(0);

    push.setSubject("https://mac.tail1234.ts.net");
    expect(push.enabled).toBe(true);
    expect(await push.notify([deviceId], notification)).toBe(2);
    expect(calls.sort()).toEqual([FCM, APPLE].sort());
  });

  it("turns back off when remote access loses its public URL", async () => {
    const push = service(async () => ({ status: 201 }));
    await push.init();
    push.setSubject("https://mac.tail1234.ts.net");
    push.setSubject("   ");
    expect(push.enabled).toBe(false);
  });

  it("drops a subscription the push service reports as gone, and keeps the others", async () => {
    const push = service(async (url) => ({ status: url === APPLE ? 410 : 201 }));
    await push.init();
    push.setSubject("https://mac.tail1234.ts.net");

    expect(await push.notify([deviceId], notification)).toBe(1);
    expect(devices.get(deviceId)?.pushSubscriptions.map((item) => item.endpoint)).toEqual([FCM]);
  });

  it("keeps a subscription that failed temporarily", async () => {
    const push = service(async () => ({ status: 500 }));
    await push.init();
    push.setSubject("https://mac.tail1234.ts.net");

    expect(await push.notify([deviceId], notification)).toBe(0);
    expect(devices.get(deviceId)?.pushSubscriptions).toHaveLength(2);
  });

  it("ignores a device that is no longer paired", async () => {
    const push = service(async () => ({ status: 201 }));
    await push.init();
    push.setSubject("https://mac.tail1234.ts.net");
    expect(await push.notify(["gone"], notification)).toBe(0);
  });

  it("writes the room title and the localized body into the payload", async () => {
    await devices.touch(deviceId, "ko-KR");
    const sent: Buffer[] = [];
    const push = service(async (_url, init) => { sent.push(init.body); return { status: 201 }; });
    await push.init();
    push.setSubject("https://mac.tail1234.ts.net");
    expect(await push.notify([deviceId], notification)).toBe(2);
    expect(sent).toHaveLength(2);
    for (const body of sent) {
      // The body is encrypted end to end, so the relay cannot read the title.
      expect(body.toString("utf8")).not.toContain("Pickle");
      expect(openPush(body)).toEqual({ title: "Pickle", body: "작업을 마쳤어요", roomId: "s1", kind: "completed", badge: 2 });
    }
  });

  it("writes only an inbox item's title, and opens the Picky room with its own tag", async () => {
    await devices.touch(deviceId, "ko-KR");
    const sent: Buffer[] = [];
    const push = service(async (_url, init) => { sent.push(init.body); return { status: 201 }; });
    await push.init();
    push.setSubject("https://mac.tail1234.ts.net");
    await push.notify([deviceId], { kind: "inbox", itemId: "inbox-1", title: "배포 결과", badge: 0 });
    expect(openPush(sent[0] ?? Buffer.alloc(0))).toEqual({
      title: "배포 결과",
      body: "Picky 수신함에 왔어요. Picky에게 읽어 달라고 할 수 있어요.",
      roomId: "main",
      kind: "inbox",
      badge: 0,
      tag: "inbox:inbox-1",
    });
  });

  it("writes an alarm's line and opens the room list", async () => {
    const sent: Buffer[] = [];
    const push = service(async (_url, init) => { sent.push(init.body); return { status: 201 }; });
    await push.init();
    push.setSubject("https://mac.tail1234.ts.net");
    await push.notify([deviceId], { kind: "alarm", alarmId: "a1", text: "Meeting: Leave now", badge: 1 });
    expect(openPush(sent[0] ?? Buffer.alloc(0))).toEqual({ title: "Alarm ringing", body: "Meeting: Leave now", roomId: "main", kind: "alarm", badge: 1, tag: "alarm:a1", open: "rooms" });
  });

  it.each([
    ["question", "high", "86400"],
    ["alarm", "high", "86400"],
    ["completed", "normal", "3600"],
    ["failed", "normal", "3600"],
    ["reply", "normal", "3600"],
  ] as const)("sends a %s push with Urgency %s and a TTL of %s seconds", async (kind, urgency, ttl) => {
    const headers: Array<Record<string, string>> = [];
    const push = service(async (_url, init) => { headers.push(init.headers); return { status: 201 }; });
    await push.init();
    push.setSubject("https://mac.tail1234.ts.net");
    await push.notify([deviceId], kind === "alarm" ? { kind, alarmId: "a1", text: "Leave", badge: 0 } : { ...notification, kind });
    expect(headers.map((sent) => [sent.Urgency, sent.TTL])).toEqual([[urgency, ttl], [urgency, ttl]]);
  });

  it("delivers to every other subscription within the time limit while one push service never answers", async () => {
    const other = await devices.add("Pixel");
    const PIXEL = "https://fcm.googleapis.com/fcm/send/pixel";
    await devices.addSubscription(other.device.id, subscription(PIXEL));
    const answered: string[] = [];
    // The Apple endpoint hangs; it is also the first subscription of the first device, so a one-by-one fan-out would wait on it.
    const push = new PushService({
      dataDir: root,
      devices,
      requestTimeoutMs: 50,
      fetchImpl: (url) => {
        if (url === APPLE) return new Promise(() => {});
        answered.push(url);
        return Promise.resolve({ status: 201 });
      },
    });
    await push.init();
    push.setSubject("https://mac.tail1234.ts.net");
    const started = Date.now();
    expect(await push.notify([deviceId, other.device.id], notification)).toBe(2);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(answered.sort()).toEqual([FCM, PIXEL].sort());
    // A push service that timed out says nothing about the phone: its subscription stays.
    expect(devices.get(deviceId)?.pushSubscriptions).toHaveLength(2);
  });
});
