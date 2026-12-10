/**
 * The Hub's messenger commands when saving the owner fails (docs/remote-messenger-plan.md).
 *
 * A real gateway core with the real messenger channel and Telegram adapter;
 * only the Bot API (`FakeTelegram`) and the hub socket are stand-ins. The
 * owner file cannot be written (a folder stands where the file goes), as on a
 * full or broken disk: the Hub must still get an answer and the gateway must stay up.
 */
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type WebSocket from "ws";
import type { GatewayToHubMessage } from "../remote/hub-protocol.js";
import { parseGatewayConfig } from "./config.js";
import { GatewayCore } from "./core.js";
import { FakeTelegram } from "./messenger/__tests__/fake-telegram.js";
import { MessengerStore } from "./messenger/store.js";

const TOKEN = "123456789:AAH-fake_token_for_core_tests_0123456";
const OWNER = { id: 4242, first_name: "Jong", username: "jong", language_code: "ko" };

class FakeHubSocket extends EventEmitter {
  readonly sent: GatewayToHubMessage[] = [];
  send(data: string): void {
    this.sent.push(JSON.parse(data) as GatewayToHubMessage);
  }
  close(): void {}
  deliver(message: unknown): void {
    this.emit("message", Buffer.from(JSON.stringify(message)));
  }
}

let supportDir: string;
let channelFile: string;
let core: GatewayCore;
let telegram: FakeTelegram;
let hub: FakeHubSocket;

async function until(check: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out: ${label}`);
}

function approvals(): string[] {
  return hub.sent.flatMap((message) => (message.type === "gateway.messenger.approval" ? [message.result] : []));
}

function lastState(): string | undefined {
  return hub.sent.flatMap((message) => (message.type === "gateway.messenger.status" ? [message.status.state] : [])).at(-1);
}

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-core-messenger-"));
  telegram = new FakeTelegram(TOKEN);
  core = new GatewayCore({
    config: parseGatewayConfig({ env: { PICKY_GATEWAY_HUB_TOKEN: "hub-token", PICKY_APP_SUPPORT_DIR: supportDir }, entryDir: join(supportDir, "dist", "gateway") }),
    messenger: { telegram: { fetch: telegram.fetch, apiOrigin: telegram.origin, backoffStartMs: 5, backoffMaxMs: 20, pollTimeoutSeconds: 0 } },
  });
  await core.start();
  channelFile = join(core.config.dataDir, "messenger", "telegram.json");
  hub = new FakeHubSocket();
  core.hub.attach(hub as unknown as WebSocket);
  hub.deliver({ type: "hub.messenger.config", channel: "telegram", enabled: true, credential: TOKEN, notifications: { pickles: true, whileMacInUse: false } });
  await until(() => lastState() === "awaitingOwner", "awaiting owner");
});

afterEach(async () => {
  core.stop();
  await core.messenger.stop();
  await rm(supportDir, { recursive: true, force: true });
});

describe("Hub messenger commands when the owner cannot be saved", () => {
  it("answers the approval as unavailable and keeps the gateway running", async () => {
    telegram.message(OWNER, "/start");
    await until(() => telegram.sent(OWNER.id).some((message) => /[A-Z0-9]{4}-[A-Z0-9]{4}/.test(message.text)), "code sent");
    const code = /([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(telegram.sent(OWNER.id).at(-1)?.text ?? "")?.[1] ?? "";
    // Every later save of the channel's file fails: an atomic write cannot rename onto a folder.
    await rm(channelFile, { force: true });
    await mkdir(channelFile);

    hub.deliver({ type: "hub.messenger.approve", channel: "telegram", code });
    await until(() => approvals().length === 1, "approval answered");
    expect(approvals()).toEqual(["unavailable"]);

    // A reset that cannot be saved either does not end the gateway; the next command is still answered.
    hub.deliver({ type: "hub.messenger.resetOwner", channel: "telegram" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    hub.deliver({ type: "hub.messenger.approve", channel: "telegram", code: "ZZZZ-ZZZZ" });
    await until(() => approvals().length === 2, "second approval answered");
  });

  it("does not keep an owner in memory that could not be saved, and keeps a removal that could not be saved", async () => {
    const store = new MessengerStore(core.config.dataDir, "telegram");
    await store.load();
    const owner = { userId: "4242", chatId: "4242", name: "Jong", approvedAt: new Date().toISOString() };
    await store.setOwner(owner);
    expect(store.owner?.userId).toBe("4242");

    await rm(channelFile, { force: true });
    await mkdir(channelFile);
    await expect(store.setOwner({ ...owner, userId: "9999", chatId: "9999" })).rejects.toThrow();
    expect(store.owner?.userId).toBe("4242");
    await expect(store.setOwner(undefined)).rejects.toThrow();
    expect(store.owner).toBeUndefined();
  });

  it("takes a failed approval back even when a cursor was saved while it was being written", async () => {
    const store = new MessengerStore(core.config.dataDir, "telegram");
    await store.load();
    const owner = { userId: "4242", chatId: "4242", name: "Jong", approvedAt: new Date().toISOString() };
    await store.setOwner(owner);
    await rm(channelFile, { force: true });
    await mkdir(channelFile);

    const approving = store.setOwner({ ...owner, userId: "9999", chatId: "9999" });
    const cursor = store.setCursor("41");
    await expect(approving).rejects.toThrow();
    await expect(cursor).rejects.toThrow();
    expect(store.owner?.userId).toBe("4242");
    expect(store.cursor).toBe("41");
  });
});

