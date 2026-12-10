/**
 * One round trip of a messenger over real sockets (docs/remote-messenger-plan.md):
 * a real Host with the mock runtime, a gateway with only the messenger on, the
 * stand-in hub, and a fake Telegram Bot API in process. Connection code →
 * approval in the Hub → message → main reply back in Telegram → question
 * answered with a button → a Pickle finishing reaches Telegram.
 *
 * The mock runtime has no main agent, so the stand-in hub answers `main.*`
 * itself and the main agent's events are fed to the gateway the way its Host
 * link hands them over (`GatewayCore.handleMainEvent`). Everything is
 * throwaway: temp support directories, free ports, never the user's Picky.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import type { HubRequest } from "../remote/hub-protocol.js";
import { parseGatewayConfig } from "./config.js";
import { GatewayServer } from "./server.js";
import { startDevHost, type DevHost } from "./dev/host-process.js";
import { StandInHub } from "./dev/stand-in-hub.js";
import { FakeTelegram } from "./messenger/__tests__/fake-telegram.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const hubToken = randomBytes(24).toString("base64url");
const daemonToken = randomBytes(24).toString("base64url");
const botToken = "987654321:AAE-e2e_fake_token_never_sent_anywhere";
const owner = { id: 31337, first_name: "Jong", username: "jong", language_code: "ko" };

let host: DevHost;
let gateway: GatewayServer;
let hub: StandInHub;
let telegram: FakeTelegram;
let daemonSupportDir: string;
let gatewaySupportDir: string;
let origin = "";
const mainRequests: HubRequest[] = [];

beforeAll(async () => {
  daemonSupportDir = await mkdtemp(join(tmpdir(), "picky-messenger-e2e-agentd-"));
  gatewaySupportDir = await mkdtemp(join(tmpdir(), "picky-messenger-e2e-gateway-"));
  telegram = new FakeTelegram(botToken);
  host = await startDevHost({ packageRoot, token: daemonToken, supportDir: daemonSupportDir, hostPort: 0, cwd: daemonSupportDir });
  gateway = new GatewayServer({
    config: parseGatewayConfig({
      env: {
        PICKY_GATEWAY_PORT: "0",
        PICKY_GATEWAY_HUB_TOKEN: hubToken,
        PICKY_APP_SUPPORT_DIR: gatewaySupportDir,
        PICKY_GATEWAY_WEB: "0",
      },
      entryDir: join(packageRoot, "dist", "gateway"),
    }),
    messenger: {
      telegram: { fetch: telegram.fetch, apiOrigin: telegram.origin, backoffStartMs: 5, backoffMaxMs: 20, pollTimeoutSeconds: 0 },
      timing: { idleGraceMs: 200, queueRecheckMs: 30, typingRefreshMs: 10_000 },
    },
  });
  const port = await gateway.start();
  origin = `http://127.0.0.1:${port}`;
  hub = new StandInHub({
    gatewayUrl: `ws://127.0.0.1:${port}`,
    hubToken,
    host,
    daemonToken,
    cwd: daemonSupportDir,
    print: () => {},
    mainRequests: async (request) => {
      mainRequests.push(request);
      return undefined;
    },
  });
  await hub.start();
  await until(() => gateway.core.hub.connected && gateway.core.daemons.host() !== undefined, "hub and Host link");
}, 120_000);

afterAll(async () => {
  hub?.stop();
  await gateway?.stop();
  await host?.stop();
  await rm(daemonSupportDir, { recursive: true, force: true }).catch(() => {});
  await rm(gatewaySupportDir, { recursive: true, force: true }).catch(() => {});
});

async function until(check: () => boolean, label: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out: ${label}`);
}

function ownerTexts(): string[] {
  return telegram.sent(owner.id).map((message) => message.text);
}

describe("a gateway with only the messenger on", () => {
  it("serves nothing but /hub", async () => {
    expect((await fetch(`${origin}/`)).status).toBe(404);
    expect((await fetch(`${origin}/api/me`)).status).toBe(404);
    expect((await fetch(`${origin}/api/pair`, { method: "POST", headers: { "content-type": "application/json", Origin: origin }, body: "{}" })).status).toBe(404);
    const upgrade = await new Promise<number>((resolveStatus) => {
      const socket = new WebSocket(`${origin.replace("http", "ws")}/api/ws`, { headers: { Origin: origin } });
      socket.on("unexpected-response", (_request, response) => resolveStatus(response.statusCode ?? 0));
      socket.on("open", () => resolveStatus(101));
      socket.on("error", () => {});
    });
    expect(upgrade).toBe(404);
    expect(gateway.core.hub.connected).toBe(true);
  });

  it("sends no Web Push even when the Mac reports a public address", async () => {
    // The app still knows its tunnel address; a push would open a site that answers 404 everywhere.
    hub.sendConfig({ publicUrl: "https://mac.tailnet-1234.ts.net" });
    await until(() => gateway.core.hub.config?.publicUrl === "https://mac.tailnet-1234.ts.net", "config applied");
    expect(gateway.core.push.enabled).toBe(false);
  });
});

describe("Telegram from pairing to a Pickle notification", () => {
  it("connects the owner with the code the bot sent", async () => {
    hub.configureMessenger({ enabled: true, credential: botToken });
    await until(() => hub.messengerStatuses.at(-1)?.state === "awaitingOwner", "awaiting owner");
    telegram.message(owner, "/start");
    await until(() => ownerTexts().some((text) => /[A-Z0-9]{4}-[A-Z0-9]{4}/.test(text)), "code");
    const code = /([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(ownerTexts()[0])?.[1] ?? "";
    hub.approveMessenger(code);
    await until(() => hub.messengerApprovals.includes("approved"), "approved");
    await until(() => hub.messengerStatuses.at(-1)?.state === "connected", "connected");
    expect(hub.messengerStatuses.at(-1)?.owner).toMatchObject({ name: "Jong", username: "jong" });
    expect(JSON.stringify(hub.messengerStatuses)).not.toContain(botToken);
  });

  it("sends a message to the main conversation and brings its reply back", async () => {
    telegram.message(owner, "오늘 할 일 정리해 줘");
    await until(() => mainRequests.some((request) => request.type === "main.send"), "main.send");
    const send = mainRequests.find((request): request is Extract<HubRequest, { type: "main.send" }> => request.type === "main.send");
    expect(send?.text).toBe("오늘 할 일 정리해 줘");
    gateway.core.handleMainEvent({ type: "mainActivityUpdated", activity: { kind: "thinking" } });
    gateway.core.handleMainEvent({ type: "mainActivityUpdated" });
    gateway.core.handleMainEvent({ type: "quickReply", contextId: send?.contextId ?? "", text: "**오늘 할 일**\n- 리뷰\n- 배포", isFinal: true });
    await until(() => telegram.sent(owner.id).some((message) => message.text.includes("<b>오늘 할 일</b>") && message.parseMode === "HTML"), "reply in Telegram");
  });

  it("answers the main agent's question with a button", async () => {
    telegram.message(owner, "어떤 순서로 할지 물어봐");
    await until(() => mainRequests.filter((request) => request.type === "main.send").length === 2, "second main.send");
    gateway.core.handleMainEvent({
      type: "mainExtensionUiRequested",
      request: { id: "ask-1", sessionId: "picky", method: "askUserQuestion", createdAt: new Date().toISOString(), questions: [{ id: "order", type: "radio", prompt: "무엇부터?", options: [{ value: "review", label: "리뷰" }, { value: "deploy", label: "배포" }] }] },
    });
    await until(() => telegram.sent(owner.id).some((message) => message.buttons?.flat().some((button) => button.text === "배포")), "buttons");
    const question = telegram.sent(owner.id).find((message) => message.buttons?.flat().some((button) => button.text === "배포"));
    const data = question?.buttons?.flat().find((button) => button.text === "배포")?.callback_data ?? "";
    const questionCall = telegram.calls.find((call) => call.method === "sendMessage" && String(call.params.text).includes("무엇부터"));
    telegram.press(owner, questionCall?.sentMessageId ?? 0, data);
    await until(() => mainRequests.some((request) => request.type === "main.answer"), "main.answer");
    expect(mainRequests.find((request) => request.type === "main.answer")).toEqual({ type: "main.answer", requestId: "ask-1", value: { value: { order: "deploy" } } });
  });

  it("tells Telegram when a Pickle finishes while nobody uses the Mac", async () => {
    await hub.seed(["메신저 알림 E2E용 피클이에요"]);
    await until(() => gateway.core.rooms().rooms.some((room) => room.kind === "pickle" && room.status === "running"), "running Pickle");
    const pickle = gateway.core.rooms().rooms.find((room) => room.kind === "pickle");
    await hub.settle(pickle?.id ?? "");
    await until(() => ownerTexts().some((text) => text.startsWith("✅ 피클 완료")), "completion notice", 30_000);
  }, 60_000);

  it("tells Telegram the title of an item that reaches the Host's inbox, and nothing of its body", async () => {
    await postInboxItem({ title: "주간 보고 정리", body: "비밀 본문은 Mac에만 있어요." });
    await until(() => ownerTexts().some((text) => text.startsWith("📬 주간 보고 정리")), "inbox notice");
    const notice = telegram.sent(owner.id).find((message) => message.text.startsWith("📬 주간 보고 정리"));
    expect(notice?.text).toBe("📬 주간 보고 정리\n\nPicky 수신함에 왔어요. 내용은 여기서 Picky에게 읽어 달라고 하면 돼요.");
    expect(ownerTexts().some((text) => text.includes("비밀 본문"))).toBe(false);
  }, 30_000);
});

/** `picky inbox-add` without a caller: one command on the Host's session endpoint, answered with its ack. */
async function postInboxItem(item: { title: string; body: string }): Promise<void> {
  const socket = new WebSocket(host.url, { headers: { Authorization: `Bearer ${daemonToken}` } });
  try {
    await new Promise<void>((resolveOpen, rejectOpen) => {
      socket.once("open", () => resolveOpen());
      socket.once("error", rejectOpen);
    });
    const id = `inbox-e2e-${randomBytes(4).toString("hex")}`;
    const answered = new Promise<void>((resolveAck, rejectAck) => {
      socket.on("message", (data) => {
        const frame = JSON.parse(data.toString()) as { type?: string; commandId?: string; message?: string };
        if (frame.commandId !== id) return;
        if (frame.type === "ack") resolveAck();
        else if (frame.type === "error") rejectAck(new Error(frame.message));
      });
    });
    socket.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, type: "addInboxItem", ...item }));
    await answered;
  } finally {
    socket.terminate();
  }
}

describe("Telegram owner link", () => {
  it("connects whoever opens the Mac's owner link and presses Start", async () => {
    // The Mac lets the earlier owner go, asks for a link, and someone opens it on their phone.
    hub.resetMessengerOwner();
    await until(() => hub.messengerStatuses.at(-1)?.state === "awaitingOwner", "awaiting owner again");
    const answer = await hub.requestMessengerOwnerLink();
    if (!("link" in answer)) throw new Error(`no link: ${JSON.stringify(answer)}`);
    expect(answer.link.url).toMatch(/^https:\/\/t\.me\/picky_test_bot\?start=pk_[A-Za-z0-9_-]{32}$/);
    const newOwner = { id: 4040, first_name: "Phone", username: "phone_owner", language_code: "en" };
    telegram.message(newOwner, `/start ${new URL(answer.link.url).searchParams.get("start")}`);
    await until(() => hub.messengerStatuses.at(-1)?.state === "connected", "connected by link");
    expect(hub.messengerStatuses.at(-1)?.owner).toMatchObject({ name: "Phone", username: "phone_owner" });
    await until(() => telegram.sent(newOwner.id).some((message) => message.text.includes("This account is now connected to Picky.")), "welcome");
    expect(await hub.requestMessengerOwnerLink()).toEqual({ unavailable: "hasOwner" });
  });
});
