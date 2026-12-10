import { afterEach, describe, expect, it, vi } from "vitest";
import { registerMessengerCommands } from "./messenger-cli.js";
import { runFakeCli, type FakeHandler } from "./__tests__/fake-cli-deps.js";
import { PickyCliServerError } from "./ws-client.js";

const TOKEN = "123456789:AAH-secret_token_value_0123456789abcd";
const awaiting = {
  channel: "telegram",
  enabled: true,
  tokenSaved: true,
  state: "awaitingOwner",
  account: { name: "Picky Bot", username: "my_picky_bot" },
  ownerLink: { expiresAt: new Date(2026, 11, 10, 9, 32).toISOString(), openedOnMac: false },
};
const connected = {
  channel: "telegram",
  enabled: true,
  tokenSaved: true,
  state: "connected",
  account: { name: "Picky Bot", username: "my_picky_bot" },
  owner: { name: "Jin", username: "jin", approvedAt: new Date(2026, 11, 10, 9, 25).toISOString() },
};
const answer = (messenger: object): FakeHandler => (frame) => ({ type: "appControlResult", action: frame.action, handledBy: "app", messenger });
const now = new Date(2026, 11, 10, 9, 22);

const caller = { bindingId: "b", sessionId: "main", piSessionId: "pi-1", generation: 0 };
const insideSession = { PICKY_CLI_CONTEXT: JSON.stringify(caller), PI_SESSION_ID: "pi-1" };
const identity = (remote: boolean): FakeHandler => () => ({
  type: "cliIdentity",
  identity: { schemaVersion: 1, kind: "picky", id: "main", name: "Picky", status: "idle", cwd: null, createdAt: null, group: null, ...(remote ? { remote: true } : {}) },
});

afterEach(() => {
  vi.useRealTimers();
});

describe("picky telegram-connect", () => {
  it("asks the app to read the clipboard and says where the owner link is, without printing it", async () => {
    const result = await runFakeCli(registerMessengerCommands, ["telegram-connect", "--from-clipboard"], { runAppControl: answer(awaiting) }, { now });
    expect(result.frames).toEqual([{ type: "runAppControl", action: "messengerConnect", messenger: { channel: "telegram", tokenFromClipboard: true } }]);
    expect(result.out).toBe([
      "Telegram: waiting for the owner to connect",
      "Bot: @my_picky_bot",
      "Owner: none yet",
      "Bot token: saved on this Mac",
      "Picky's Hub shows the owner link as a QR code until 09:32. Scan it with the phone's camera, open it in Telegram, and press Start.",
      "",
    ].join("\n"));
    expect(result.out).not.toMatch(/https?:|t\.me|start=/);
    expect(result.notes).toEqual(["Turning Telegram on or changing its bot token waits for the user to confirm in Picky's Hub on this Mac."]);
    // The user may have to confirm on the Mac, so the CLI waits longer than the daemon's 6 minutes.
    expect(result.sendOptions[0]?.timeoutMs).toBeGreaterThan(6 * 60_000);
  });

  it("sends a token read from standard input without ever printing it", async () => {
    const result = await runFakeCli(registerMessengerCommands, ["telegram-connect", "--token-stdin", "--json"], { runAppControl: answer(awaiting) }, { stdin: `  ${TOKEN}\n` });
    expect(result.frames).toEqual([{ type: "runAppControl", action: "messengerConnect", messenger: { channel: "telegram", token: TOKEN } }]);
    expect(JSON.parse(result.out)).toEqual({ schemaVersion: 1, messenger: awaiting });
    expect(result.out + result.notes.join("\n")).not.toContain("AAH-secret");

    const empty = await runFakeCli(registerMessengerCommands, ["telegram-connect", "--token-stdin"], {}, { stdin: "\n" });
    expect(empty.failure?.code).toBe(64);
    expect(empty.frames).toEqual([]);
  });

  it("passes the app's refusal on as the error", async () => {
    const result = await runFakeCli(registerMessengerCommands, ["telegram-connect", "--from-clipboard"], {
      runAppControl: () => new PickyCliServerError("MESSENGER_TOKEN_INVALID", "The clipboard does not hold a Telegram bot token. Copy the token BotFather sent and try again."),
    });
    expect(result.error).toMatchObject({ code: "MESSENGER_TOKEN_INVALID" });
  });

  it("changes nothing and makes no link for a request that began on the phone or in Telegram", async () => {
    for (const argv of [["telegram-connect", "--token-stdin"], ["telegram-link"]]) {
      const remote = await runFakeCli(registerMessengerCommands, argv, { whoami: identity(true), runAppControl: answer(awaiting) }, { env: insideSession, stdin: TOKEN });
      expect(remote.failure?.code, argv[0]).toBe(1);
      expect(remote.failure?.message).toMatch(/began on the phone/);
      expect(remote.failure?.message).not.toContain("AAH-secret");
      expect(remote.frames.map((frame) => frame.type)).toEqual(["whoami"]);
    }
    const local = await runFakeCli(registerMessengerCommands, ["telegram-link"], { whoami: identity(false), runAppControl: answer(awaiting) }, { env: insideSession });
    expect(local.frames.map((frame) => frame.type)).toEqual(["whoami", "runAppControl"]);
  });
});

describe("picky telegram-link", () => {
  it("asks the app to open the link on this Mac with --open-here and says it did", async () => {
    const opened = { ...awaiting, ownerLink: { ...awaiting.ownerLink, openedOnMac: true } };
    const result = await runFakeCli(registerMessengerCommands, ["telegram-link", "--open-here"], { runAppControl: answer(opened) }, { now });
    expect(result.frames).toEqual([{ type: "runAppControl", action: "messengerOwnerLink", messenger: { channel: "telegram", openLinkOnMac: true } }]);
    expect(result.failure).toBeUndefined();
    expect(result.out.split("\n").slice(-3)).toEqual([
      "Picky's Hub shows the owner link as a QR code until 09:32. Scan it with the phone's camera, open it in Telegram, and press Start.",
      "It was also opened in Telegram on this Mac.",
      "",
    ]);
    expect(result.out).not.toMatch(/https?:|t\.me/);

    const connect = await runFakeCli(registerMessengerCommands, ["telegram-connect", "--from-clipboard", "--open-here"], { runAppControl: answer(opened) }, { now });
    expect(connect.frames).toEqual([{ type: "runAppControl", action: "messengerConnect", messenger: { channel: "telegram", tokenFromClipboard: true, openLinkOnMac: true } }]);
  });

  it("says why there is no link", async () => {
    const result = await runFakeCli(registerMessengerCommands, ["telegram-link"], { runAppControl: answer(connected) }, { now });
    expect(result.frames).toEqual([{ type: "runAppControl", action: "messengerOwnerLink", messenger: { channel: "telegram" } }]);
    expect(result.failure).toEqual({ code: 1, message: "No link was made: Telegram already has an owner. To connect a different account, remove the owner in Picky's Hub > Remote access first." });
  });
});

describe("picky telegram-status", () => {
  it("prints one line per fact, including a problem in plain words", async () => {
    const failing = { channel: "telegram", enabled: true, tokenSaved: true, state: "failed", failure: { code: "conflict" } };
    const result = await runFakeCli(registerMessengerCommands, ["telegram-status"], { runAppControl: answer(failing) }, { now });
    expect(result.out).toBe([
      "Telegram: stopped by an error",
      "Bot token: saved on this Mac",
      "Problem: Another program is reading this bot's messages. Stop it (or the other Picky), then turn Telegram on again. (conflict)",
      "",
    ].join("\n"));
  });

  it("waits for the owner and stops checking once one connects", async () => {
    vi.useFakeTimers({ now });
    const answers = [awaiting, awaiting, connected];
    const running = runFakeCli(registerMessengerCommands, ["telegram-status", "--wait-owner", "60"], { runAppControl: (frame) => answer(answers.shift() ?? connected)(frame) });
    await vi.advanceTimersByTimeAsync(10_000);
    const result = await running;
    expect(result.frames).toHaveLength(3);
    expect(result.failure).toBeUndefined();
    expect(result.out).toContain("Owner: Jin (@jin), since 09:25");
  });

  it("exits 1 when no owner connects in time", async () => {
    vi.useFakeTimers({ now });
    const running = runFakeCli(registerMessengerCommands, ["telegram-status", "--wait-owner", "5"], { runAppControl: answer(awaiting) });
    await vi.advanceTimersByTimeAsync(10_000);
    const result = await running;
    expect(result.failure).toEqual({ code: 1, message: "No owner connected within 5 seconds" });
    expect(result.frames.length).toBeLessThanOrEqual(4);
    expect((await runFakeCli(registerMessengerCommands, ["telegram-status", "--wait-owner", "soon"], {})).failure?.code).toBe(64);
  });

  it("refuses --wait-owner for the main agent, whose turn it would block, and asks nothing of the app", async () => {
    const result = await runFakeCli(registerMessengerCommands, ["telegram-status", "--wait-owner", "300"], { runAppControl: answer(awaiting) }, { mainAgent: true });
    expect(result.failure?.code).toBe(64);
    expect(result.failure?.message).toContain("run picky telegram-status once");
    expect(result.frames).toEqual([]);
    const once = await runFakeCli(registerMessengerCommands, ["telegram-status"], { runAppControl: answer(connected) }, { mainAgent: true });
    expect(once.failure).toBeUndefined();
  });
});

describe("picky telegram-off", () => {
  it("turns the channel off and prints the state", async () => {
    const off = { channel: "telegram", enabled: false, tokenSaved: true, state: "off" };
    const result = await runFakeCli(registerMessengerCommands, ["telegram-off"], { runAppControl: answer(off) });
    expect(result.frames).toEqual([{ type: "runAppControl", action: "messengerOff", messenger: { channel: "telegram" } }]);
    expect(result.out).toBe("Telegram: off\nBot token: saved on this Mac\n");
  });
});
