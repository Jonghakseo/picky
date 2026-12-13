/**
 * Inbox items, alarms and room mutes on the phone, and where Pickle notifications go when Telegram is on too.
 *
 * A real gateway core with its real messenger channel and Telegram adapter; only the Bot API (`FakeTelegram`), the Mac's
 * presence answer and the push service are stand-ins. Events enter where the Host link hands them over
 * (`handleInboxArrival`, `handleAlarms`, a room-list rebuild), and the user's channel choice is read from the app's settings
 * file, as a background Host's gateway reads it without the app.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InboxItemSummary } from "../domain/inbox.js";
import type { Alarm } from "../features/alarms/schema.js";
import type { PickyAgentSession } from "../protocol.js";
import type { HubRequest } from "../remote/hub-protocol.js";
import type { RemoteServerMessage } from "../remote/protocol.js";
import { parseGatewayConfig, type GatewayConfig } from "./config.js";
import { GatewayCore, type ClientHandle } from "./core.js";
import { FakeTelegram } from "./messenger/__tests__/fake-telegram.js";
import { MessengerStore } from "./messenger/store.js";
import type { PushNotification } from "./push/push-copy.js";

const TOKEN = "123456789:AAH-fake_token_for_core_tests_0123456";
const OWNER_ID = 4242;

let supportDir: string;
let config: GatewayConfig;
let core: GatewayCore;
let telegram: FakeTelegram;
let presence: { idleSeconds: number; locked: boolean } | undefined;
let pushes: Array<{ notification: PushNotification; deviceIds: string[] }>;
let sessions: Map<string, PickyAgentSession>;
let quietPhone: string;
let loudPhone: string;

async function until(check: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out: ${label}`);
}

const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

async function chooseChannel(channel: string | undefined): Promise<void> {
  await mkdir(join(supportDir, "Settings"), { recursive: true });
  await writeFile(join(supportDir, "Settings", "settings.json"), JSON.stringify({ remoteAccess: { enabled: true, ...(channel ? { notificationChannel: channel } : {}) } }));
}

/** Starts the core; with `telegram` the channel already has its owner and is connected, as after pairing in the Hub. */
async function startCore(options: { telegram: boolean }): Promise<void> {
  if (options.telegram) {
    const store = new MessengerStore(config.dataDir, "telegram");
    await store.load();
    await store.setOwner({ userId: String(OWNER_ID), chatId: String(OWNER_ID), name: "Jong", approvedAt: new Date().toISOString() });
  }
  core = new GatewayCore({
    config,
    messenger: { telegram: { fetch: telegram.fetch, apiOrigin: telegram.origin, backoffStartMs: 5, backoffMaxMs: 20, pollTimeoutSeconds: 0 } },
  });
  await core.start();
  core.push.setSubject("https://mac.example");
  vi.spyOn(core.daemons, "sessionIds").mockImplementation(() => [...sessions.keys()]);
  vi.spyOn(core.daemons, "projection").mockImplementation((sessionId) => sessions.get(sessionId));
  vi.spyOn(core.hub, "connected", "get").mockImplementation(() => presence !== undefined);
  vi.spyOn(core.hub, "request").mockImplementation(async (_deviceId: string | undefined, request: HubRequest) => {
    if (request.type !== "mac.presence") throw new Error(`unexpected hub request ${request.type}`);
    return presence;
  });
  vi.spyOn(core.push, "notify").mockImplementation(async (deviceIds, notification) => {
    pushes.push({ notification, deviceIds: [...deviceIds] });
    return deviceIds.length;
  });
  quietPhone = await pairPhone("Quiet phone", "https://web.push.apple.com/quiet");
  loudPhone = await pairPhone("Loud phone", "https://fcm.googleapis.com/fcm/send/loud");
  await core.devices.setPushWhileMacInUse(loudPhone, true);
  if (options.telegram) {
    await core.messenger.configure("telegram", { enabled: true, credential: TOKEN, notifications: { pickles: true, whileMacInUse: false } });
    await until(() => core.messenger.sendsNotifications(), "telegram connected");
  }
}

async function pairPhone(name: string, endpoint: string): Promise<string> {
  const { device } = await core.devices.add(name);
  await core.devices.addSubscription(device.id, { endpoint, keys: { p256dh: "p256dh-key", auth: "auth-key" } });
  return device.id;
}

function telegramTexts(): string[] {
  return telegram.sent(OWNER_ID).map((message) => message.text);
}

function inboxItem(overrides: Partial<InboxItemSummary> = {}): InboxItemSummary {
  return {
    id: "inbox-1",
    title: "Release notes are ready",
    source: { kind: "main" },
    state: "unread",
    createdAt: "2026-12-10T09:00:00.000Z",
    updatedAt: "2026-12-10T09:00:00.000Z",
    attachmentCount: 1,
    updates: 0,
    ...overrides,
  } as InboxItemSummary;
}

function ringingAlarm(overrides: Partial<Alarm> = {}): Alarm {
  const firedAt = new Date(Date.now() - 1_000).toISOString();
  return { id: "alarm-1", message: "Leave for the meeting", label: "Meeting", fireAt: firedAt, state: "ringing", createdAt: "2026-12-10T08:00:00.000Z", firedAt, ...overrides };
}

function pickle(id: string, status: PickyAgentSession["status"]): PickyAgentSession {
  return { id, title: `Pickle ${id}`, status, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", logs: [], tools: [], artifacts: [], changedFiles: [], messages: [] } as PickyAgentSession;
}

async function finishPickle(id: string): Promise<void> {
  sessions.set(id, pickle(id, "running"));
  core.rebuildRooms();
  await settle(0);
  sessions.set(id, pickle(id, "completed"));
  core.rebuildRooms();
  await settle(0);
}

/** What the command path records when a phone sends to the Picky room. */
function executeOnMainSend(deviceId: string): void {
  core.commandContext().onMainSend(deviceId);
}

function phonePage(deviceId: string): ClientHandle & { received: RemoteServerMessage[] } {
  const received: RemoteServerMessage[] = [];
  const client = { deviceId, visible: false, openRooms: new Set<string>(), send: (message: RemoteServerMessage) => received.push(message), close: () => {}, received };
  core.addClient(client);
  return client;
}

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-core-alerts-"));
  config = parseGatewayConfig({ env: { PICKY_GATEWAY_HUB_TOKEN: "hub-token", PICKY_APP_SUPPORT_DIR: supportDir }, entryDir: join(supportDir, "dist", "gateway") });
  telegram = new FakeTelegram(TOKEN);
  presence = undefined;
  pushes = [];
  sessions = new Map();
});

afterEach(async () => {
  core.stop();
  await core.messenger.stop();
  vi.restoreAllMocks();
  await rm(supportDir, { recursive: true, force: true });
});

describe("inbox items and alarms on the phone", () => {
  it("push an inbox item's title only, as Telegram gets it", async () => {
    await startCore({ telegram: false });
    await core.handleInboxArrival(inboxItem());
    expect(pushes).toEqual([{ notification: { kind: "inbox", itemId: "inbox-1", title: "Release notes are ready", badge: 0 }, deviceIds: [quietPhone, loudPhone] }]);
  });

  it("skip the phone that just put the item in to arrive now, while the other phone and Telegram are told", async () => {
    await startCore({ telegram: true });
    // The Host announces the arrival before it answers the phone's post, so the post is still on its way here.
    let answer!: (itemId: string | undefined) => void;
    core.commandContext().onInboxPost?.(quietPhone, new Promise((resolve) => (answer = resolve)));
    const arrival = core.handleInboxArrival(inboxItem({ source: { kind: "remote", label: "Quiet phone" } }));
    answer("inbox-1");
    await arrival;
    expect(pushes).toEqual([{ notification: { kind: "inbox", itemId: "inbox-1", title: "Release notes are ready", badge: 0 }, deviceIds: [loudPhone] }]);
    await until(() => telegramTexts().length === 1, "telegram told");

    // An item it put in with a time is not tracked: when the time comes, every phone hears of it.
    await core.handleInboxArrival(inboxItem({ id: "inbox-2", source: { kind: "remote", label: "Quiet phone" } }));
    expect(pushes[1]?.deviceIds).toEqual([quietPhone, loudPhone]);
  });

  it("push another source's item at once while a phone's post is still on its way", async () => {
    await startCore({ telegram: false });
    // A post that never answers within this test: a large file still being copied on the Mac.
    core.commandContext().onInboxPost?.(quietPhone, new Promise(() => {}));
    await core.handleInboxArrival(inboxItem({ id: "inbox-cron", source: { kind: "cron", label: "nightly" } }));
    expect(pushes.map((push) => [push.notification.kind, push.deviceIds])).toEqual([["inbox", [quietPhone, loudPhone]]]);
  });

  it("push a ringing alarm's line once per ring, and not one that rang long before the gateway heard of it", async () => {
    await startCore({ telegram: false });
    const ringing = ringingAlarm();
    await core.handleAlarms([{ ...ringing, state: "scheduled", firedAt: undefined }]);
    await core.handleAlarms([ringing]);
    await core.handleAlarms([ringing]);
    await core.handleAlarms([ringing, ringingAlarm({ id: "alarm-old", firedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString() })]);
    expect(pushes.map((push) => push.notification)).toEqual([{ kind: "alarm", alarmId: "alarm-1", text: "Meeting: Leave for the meeting", badge: 0 }]);
  });

  it("skip a phone that keeps pushes off while someone uses the Mac, for inbox items and alarms alike", async () => {
    await startCore({ telegram: false });
    presence = { idleSeconds: 3, locked: false };
    await core.handleInboxArrival(inboxItem());
    await core.handleAlarms([ringingAlarm()]);
    expect(pushes.map((push) => [push.notification.kind, push.deviceIds])).toEqual([["inbox", [loudPhone]], ["alarm", [loudPhone]]]);
  });

  it("leave out the phone that turned inbox or alarm pushes off, while the other phone, Telegram and the alarm row are told", async () => {
    await startCore({ telegram: true });
    await core.devices.setPushKinds(quietPhone, { inbox: false });
    await core.devices.setPushKinds(loudPhone, { alarms: false });
    const page = phonePage(loudPhone);

    await core.handleInboxArrival(inboxItem());
    await core.handleAlarms([ringingAlarm()]);

    expect(pushes.map((push) => [push.notification.kind, push.deviceIds])).toEqual([["inbox", [loudPhone]], ["alarm", [quietPhone]]]);
    await until(() => telegramTexts().length === 2, "telegram told both");
    // The room list's alarm row is not a push: the phone that turned alarm pushes off still sees the ring.
    expect(page.received.filter((message) => message.type === "alarms")).toHaveLength(1);

    // Turned back on, it is told again; a switch left out stays as it was.
    await core.devices.setPushKinds(quietPhone, { inbox: true });
    await core.handleInboxArrival(inboxItem({ id: "inbox-2" }));
    expect(pushes[2]?.deviceIds).toEqual([quietPhone, loudPhone]);
    expect(core.devices.get(loudPhone)?.pushAlarms).toBe(false);
  });

  it("show the ringing alarms to every open page, and an empty list once none rings", async () => {
    await startCore({ telegram: false });
    const page = phonePage(quietPhone);
    const ringing = ringingAlarm();
    await core.handleAlarms([ringing]);
    await core.handleAlarms([{ ...ringing, state: "scheduled" }]);
    expect(page.received.filter((message) => message.type === "alarms")).toEqual([
      { type: "alarms", alarms: [{ id: "alarm-1", message: "Leave for the meeting", label: "Meeting", firedAt: ringing.firedAt }] },
      { type: "alarms", alarms: [] },
    ]);
  });
});

describe("where Pickle notifications go with Telegram on too", () => {
  async function everyKind(): Promise<void> {
    await finishPickle("pickle-1");
    await core.handleInboxArrival(inboxItem());
    await core.handleAlarms([ringingAlarm()]);
    await settle(60);
  }

  it("go to both, as before, when the user has not chosen", async () => {
    await chooseChannel(undefined);
    await startCore({ telegram: true });
    await everyKind();
    expect(pushes.map((push) => push.notification.kind)).toEqual(["completed", "inbox", "alarm"]);
    await until(() => telegramTexts().length === 3, "telegram got all three");
  });

  it("go only to the phone app when the user chose it", async () => {
    await chooseChannel("web");
    await startCore({ telegram: true });
    await everyKind();
    expect(pushes.map((push) => push.notification.kind)).toEqual(["completed", "inbox", "alarm"]);
    expect(telegramTexts()).toEqual([]);
  });

  it("go only to Telegram when the user chose it", async () => {
    await chooseChannel("telegram");
    await startCore({ telegram: true });
    await everyKind();
    await until(() => telegramTexts().length === 3, "telegram got all three");
    expect(pushes).toEqual([]);
  });

  it("leave the Picky room's questions on the phone when Telegram is chosen, since Telegram does not tell them", async () => {
    await chooseChannel("telegram");
    await startCore({ telegram: true });
    core.rebuildRooms();
    await settle(0);
    vi.spyOn(core.main, "hasPendingQuestion", "get").mockReturnValue(true);
    core.rebuildRooms();
    await settle(0);
    expect(pushes.map((push) => push.notification.kind)).toEqual(["question"]);
  });

  it("leave replies to the phone's own requests on the phone, unread mark included, when Telegram is chosen", async () => {
    await chooseChannel("telegram");
    await startCore({ telegram: true });
    executeOnMainSend(quietPhone);
    core.main.handleEvent({ type: "mainMessageAppended", message: { role: "assistant", text: "Done", createdAt: new Date().toISOString() } });
    core.rebuildRooms();
    await settle(0);
    expect(pushes.map((push) => [push.notification.kind, push.deviceIds])).toEqual([["reply", [quietPhone]]]);
    expect(core.rooms().rooms.find((room) => room.id === "main")?.unread).toBe(true);
  });

  it("still reach the phone when Telegram is chosen but cannot send", async () => {
    await chooseChannel("telegram");
    await startCore({ telegram: false });
    await everyKind();
    expect(pushes.map((push) => push.notification.kind)).toEqual(["completed", "inbox", "alarm"]);
  });
});

describe("a room a phone turned off", () => {
  it("is not pushed to that phone, questions included, and still is to the others", async () => {
    await startCore({ telegram: false });
    await core.setRoomMuted(quietPhone, "pickle-1", true);
    await core.setRoomMuted(quietPhone, "pickle-2", true);
    await finishPickle("pickle-1");
    sessions.set("pickle-2", pickle("pickle-2", "running"));
    core.rebuildRooms();
    await settle(0);
    sessions.set("pickle-2", { ...pickle("pickle-2", "waiting_for_input"), pendingExtensionUiRequest: { id: "q1", method: "select", title: "Which one?" } } as PickyAgentSession);
    core.rebuildRooms();
    await settle(0);
    expect(pushes.map((push) => [push.notification.kind, push.deviceIds])).toEqual([["completed", [loudPhone]], ["question", [loudPhone]]]);
  });

  it("leaves the phone's list when the Pickle is deleted, and the phone is told", async () => {
    await startCore({ telegram: false });
    const page = phonePage(quietPhone);
    await core.setRoomMuted(quietPhone, "pickle-1", true);
    await core.setRoomMuted(quietPhone, "main", true);
    await core.forgetRoom("pickle-1");
    expect(core.mutedRooms(quietPhone)).toEqual(["main"]);
    expect(page.received.filter((message) => message.type === "push.muted").at(-1)).toEqual({ type: "push.muted", roomIds: ["main"] });
  });
});
