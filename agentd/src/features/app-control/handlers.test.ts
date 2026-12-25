import type { WebSocket } from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEnvelopeSchema, parseCommand, PROTOCOL_VERSION } from "../../protocol.js";
import { commandLogFields, eventLogFields } from "../../server-log-fields.js";
import type { EventPayload } from "../slice-contract.js";
import { createAppControlRequests, type AppControlError } from "./app-requests.js";
import { appControlCommandHandlers } from "./handlers.js";
import type { MessengerControlSnapshot } from "./schema.js";

/**
 * The messenger actions of `runAppControl` (`picky telegram-*`) against the real request line, with a fake app socket: what the
 * app is asked, what the caller gets back, and that nothing stands in for the app.
 */

const TOKEN = "123456789:AAH-secret_token_value_0123456789abcd";
const snapshot: MessengerControlSnapshot = {
  channel: "telegram",
  enabled: true,
  tokenSaved: true,
  state: "awaitingOwner",
  account: { name: "Picky Bot", username: "my_picky_bot" },
  ownerLink: { expiresAt: "2026-12-10T09:32:00.000Z", openedOnMac: true },
};

function harness(options: { app: boolean }) {
  const app = { name: "app" } as unknown as WebSocket;
  const cli = { name: "cli" } as unknown as WebSocket;
  const requests = createAppControlRequests((capability) => (options.app && capability === "appControl" ? app : undefined));
  const sent: Array<{ to: WebSocket; event: EventPayload }> = [];
  const mainAgent = { stop: vi.fn(async () => undefined), startNewConversation: vi.fn(async () => undefined) };
  const context = (socket: WebSocket) => appControlCommandHandlers({ socket, ...requests, mainAgent, send: (to, event) => { sent.push({ to, event }); } });
  const run = async (frame: Record<string, unknown>): Promise<unknown> => await context(cli).runAppControl(parseCommand({ id: "cmd-1", protocolVersion: PROTOCOL_VERSION, type: "runAppControl", ...frame }) as never);
  const answer = (frame: Record<string, unknown>) => context(app).completeAppControl(parseCommand({ id: "cmd-2", protocolVersion: PROTOCOL_VERSION, type: "completeAppControl", ...frame }) as never);
  const asked = () => sent.filter((entry) => entry.to === app).map((entry) => entry.event as Extract<EventPayload, { type: "appControlRequested" }>);
  const results = () => sent.filter((entry) => entry.to === cli).map((entry) => entry.event);
  return { run, answer, asked, results, mainAgent, requests };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("messenger app control", () => {
  it("asks the app with the channel and token source, and returns the app's snapshot", async () => {
    const h = harness({ app: true });
    const running = h.run({ action: "messengerConnect", messenger: { channel: "telegram", tokenFromClipboard: true } });
    await vi.waitFor(() => expect(h.asked()).toHaveLength(1));
    expect(h.asked()[0]).toMatchObject({ type: "appControlRequested", action: "messengerConnect", messenger: { channel: "telegram", tokenFromClipboard: true } });
    h.answer({ requestId: h.asked()[0]!.requestId, messenger: snapshot });
    await running;
    expect(h.results()).toEqual([{ type: "appControlResult", commandId: "cmd-1", action: "messengerConnect", handledBy: "app", messenger: snapshot }]);
  });

  it("fails without the app instead of acting in the daemon", async () => {
    const h = harness({ app: false });
    for (const action of ["messengerStatus", "messengerConnect", "messengerOwnerLink", "messengerOff"]) {
      await expect(h.run({ action, messenger: { channel: "telegram" } })).rejects.toMatchObject({ code: "APP_CONTROL_UNAVAILABLE", message: "Picky app is not connected" });
    }
    expect(h.mainAgent.stop).not.toHaveBeenCalled();
    expect(h.mainAgent.startNewConversation).not.toHaveBeenCalled();
    expect(h.results()).toEqual([]);
  });

  it("passes the app's refusal on with its code", async () => {
    const h = harness({ app: true });
    const running = h.run({ action: "messengerConnect", messenger: { channel: "telegram", tokenFromClipboard: true } });
    await vi.waitFor(() => expect(h.asked()).toHaveLength(1));
    h.answer({ requestId: h.asked()[0]!.requestId, errorCode: "MESSENGER_NOT_CONFIRMED", errorMessage: "The user did not turn Telegram on." });
    await expect(running).rejects.toMatchObject({ code: "MESSENGER_NOT_CONFIRMED", message: "The user did not turn Telegram on." });
  });

  it("gives a connection time for the user to confirm on the Mac, and the other actions 30 seconds", async () => {
    vi.useFakeTimers();
    const h = harness({ app: true });
    const status = h.run({ action: "messengerStatus", messenger: { channel: "telegram" } }).catch((error: unknown) => error);
    const connect = h.run({ action: "messengerConnect", messenger: { channel: "telegram", tokenFromClipboard: true } }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await status).toMatchObject({ code: "APP_CONTROL_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    h.answer({ requestId: h.asked()[1]!.requestId, messenger: snapshot });
    expect(await connect).toBeUndefined();
    expect(h.results().at(-1)).toMatchObject({ action: "messengerConnect", messenger: snapshot });
  });

  it("passes the request to open the owner link on this Mac to the app", async () => {
    const h = harness({ app: true });
    const running = h.run({ action: "messengerOwnerLink", messenger: { channel: "telegram", openLinkOnMac: true } });
    await vi.waitFor(() => expect(h.asked()).toHaveLength(1));
    expect(h.asked()[0]).toMatchObject({ action: "messengerOwnerLink", messenger: { channel: "telegram", openLinkOnMac: true } });
    h.answer({ requestId: h.asked()[0]!.requestId, messenger: snapshot });
    await running;
    expect(h.results()).toEqual([{ type: "appControlResult", commandId: "cmd-1", action: "messengerOwnerLink", handledBy: "app", messenger: snapshot }]);
  });

  // parity: P23-154
  it("never hands the owner link itself to the caller, even if an app sends it", async () => {
    const h = harness({ app: true });
    const running = h.run({ action: "messengerOwnerLink", messenger: { channel: "telegram" } });
    await vi.waitFor(() => expect(h.asked()).toHaveLength(1));
    h.answer({ requestId: h.asked()[0]!.requestId, messenger: { ...snapshot, ownerLink: { url: "https://t.me/my_picky_bot?start=pk_abc", expiresAt: "2026-12-10T09:32:00.000Z", openedOnMac: false } } });
    await running;
    expect(JSON.stringify(h.results())).not.toContain("pk_abc");
    expect(h.results()[0]).toMatchObject({ messenger: { ownerLink: { expiresAt: "2026-12-10T09:32:00.000Z", openedOnMac: false } } });
  });

  // parity: P19-078
  it("refuses a messenger action without a channel, a token where none belongs, and two token sources", async () => {
    const h = harness({ app: true });
    const refused = async (frame: Record<string, unknown>) => (await h.run(frame).catch((error: unknown) => error)) as AppControlError;
    expect((await refused({ action: "messengerStatus" })).code).toBe("APP_CONTROL_MESSENGER_REQUIRED");
    expect((await refused({ action: "messengerStatus", messenger: { channel: "telegram", token: TOKEN } })).code).toBe("APP_CONTROL_MESSENGER_TOKEN_UNEXPECTED");
    expect((await refused({ action: "messengerConnect", messenger: { channel: "telegram", token: TOKEN, tokenFromClipboard: true } })).code).toBe("APP_CONTROL_MESSENGER_TOKEN_CONFLICT");
    expect((await refused({ action: "stopMain", messenger: { channel: "telegram" } })).code).toBe("APP_CONTROL_MESSENGER_UNEXPECTED");
    for (const action of ["messengerStatus", "messengerOff"]) {
      expect((await refused({ action, messenger: { channel: "telegram", openLinkOnMac: true } })).code, action).toBe("APP_CONTROL_MESSENGER_OPEN_UNEXPECTED");
    }
    expect(h.asked()).toEqual([]);
  });
});

describe("a bot token in app control", () => {
  it("leaves no trace in the command and event log fields", () => {
    const command = parseCommand({ id: "cmd-1", protocolVersion: PROTOCOL_VERSION, type: "runAppControl", action: "messengerConnect", messenger: { channel: "telegram", token: TOKEN } });
    const event = EventEnvelopeSchema.parse({ id: "e-1", protocolVersion: PROTOCOL_VERSION, timestamp: "2026-12-10T00:00:00.000Z", type: "appControlRequested", requestId: "app-control-1", action: "messengerConnect", messenger: { channel: "telegram", token: TOKEN } });
    const logged = JSON.stringify([commandLogFields(command), eventLogFields(event)]);
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain("AAH-secret");
    expect(commandLogFields(command)).toMatchObject({ messenger: "telegram", tokenSource: "given" });
  });

  it("is not quoted when the command fails validation", () => {
    for (const messenger of [{ channel: "slack", token: TOKEN }, { channel: "telegram", token: `${TOKEN}${"x".repeat(600)}` }, { channel: "telegram", token: TOKEN, tokenFromClipboard: "yes" }]) {
      let message = "";
      try {
        parseCommand({ id: "cmd-1", protocolVersion: PROTOCOL_VERSION, type: "runAppControl", action: "messengerConnect", messenger });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, JSON.stringify(messenger.channel)).not.toBe("");
      expect(message).not.toContain("AAH-secret");
    }
  });
});
