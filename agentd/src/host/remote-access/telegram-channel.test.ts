/** Telegram on the Remote access page and `picky telegram-*`. Ported from the Telegram cases of `PickyTests/PickyRemoteHubTests.swift`. */
import { afterEach, describe, expect, it } from "vitest";
import type { MessengerControlSnapshot } from "../../features/app-control/schema.js";
import type { GatewayToHubMessage, MessengerChannelStatus } from "../../remote/hub-protocol.js";
import { ControlHarness, OTHER_TOKEN, settled, TOKEN, type HarnessOptions, type SettingsPart } from "./__tests__/control-harness.js";
import type { RemoteAccessCommandError } from "./control.js";
import type { TelegramControlError } from "./telegram-channel.js";

const made: ControlHarness[] = [];
afterEach(() => { for (const harness of made.splice(0)) harness.dispose(); });
function make(settings: SettingsPart = {}, options: HarnessOptions = {}): ControlHarness {
  const harness = new ControlHarness(settings, options);
  made.push(harness);
  return harness;
}
const ON: SettingsPart = { telegram: { enabled: true } };
async function connected(settings: SettingsPart = ON, options: HarnessOptions = { token: TOKEN }): Promise<ControlHarness> {
  const harness = make(settings, options);
  await harness.connect();
  return harness;
}
const bot = { name: "Picky Bot", username: "my_picky_bot" };
const owner = { name: "Jong", username: "jong", approvedAt: "2026-12-13T05:00:00.000Z" };
const report = (state: MessengerChannelStatus["state"], part: Partial<MessengerChannelStatus> = {}): GatewayToHubMessage => ({ type: "gateway.messenger.status", status: { channel: "telegram", state, account: bot, candidates: [], ...part } });
const linkAnswer = (code: string, lifetimeMs = 600_000): GatewayToHubMessage => ({ type: "gateway.messenger.ownerLink", channel: "telegram", link: { url: `https://t.me/my_picky_bot?start=${code}`, expiresAt: new Date(Date.now() + lifetimeMs).toISOString() } });
const codeOf = (promise: Promise<unknown>): Promise<string> => promise.then(() => "no error", (error: TelegramControlError | RemoteAccessCommandError) => error.code);
const connect = (harness: ControlHarness, request: { token?: string; tokenFromClipboard?: true; openLinkOnMac?: true }): Promise<MessengerControlSnapshot> => harness.control.controlMessenger("messengerConnect", { channel: "telegram", ...request });
const confirmation = (harness: ControlHarness) => harness.state.telegram.confirmation;
const asked = (harness: ControlHarness) => expect.poll(() => confirmation(harness)?.kind);
const answer = (harness: ControlHarness, isConfirmed: boolean): Promise<void> => harness.run("answerTelegramConfirmation", { confirmationId: confirmation(harness)!.id, isConfirmed });
/** For a connect that is confirmed while no gateway answers. */
const QUICK = { channel: 30, answer: 30, settings: 30 };

describe("the bot's token", () => {
  // parity: P24-088, P24-089, P19-229
  it("is saved only in its shape, goes to the gateway only while the channel is on, and is shown to nobody", async () => {
    const harness = await connected(ON, {});
    expect(harness.hub.last("hub.messenger.config")).toMatchObject({ enabled: true });
    expect(harness.hub.last("hub.messenger.config")).not.toHaveProperty("credential");
    expect(await codeOf(harness.run("saveTelegramToken", { token: "not a token" }))).toBe("remoteAccessTokenInvalid");
    expect(harness.token).toBeUndefined();

    harness.say(report("failed"));
    await harness.run("saveTelegramToken", { token: `  ${TOKEN} ` });
    expect(harness.token).toBe(TOKEN);
    expect(harness.state.telegram).toMatchObject({ hasToken: true });
    // The report was about no bot, or another one.
    expect(harness.state.telegram.status).toBeUndefined();
    expect(harness.hub.last("hub.messenger.config")).toEqual({ type: "hub.messenger.config", channel: "telegram", enabled: true, credential: TOKEN, notifications: { pickles: true, whileMacInUse: false } });

    harness.apply({ enabled: true, telegram: { enabled: false } });
    await settled();
    expect(harness.hub.last("hub.messenger.config")).toEqual({ type: "hub.messenger.config", channel: "telegram", enabled: false, notifications: { pickles: true, whileMacInUse: false } });
    await harness.run("removeTelegramToken");
    expect(harness.token).toBeUndefined();
    expect(harness.state.telegram.hasToken).toBe(false);
    expect(JSON.stringify([harness.window.states, harness.window.opened, harness.window.attention])).not.toContain(TOKEN);
  });

  it("says when the system's secret store refused, and keeps what it had", async () => {
    const harness = await connected();
    harness.refusesSecrets = true;
    expect(await codeOf(harness.run("saveTelegramToken", { token: OTHER_TOKEN }))).toBe("remoteAccessSecretNotSaved");
    expect(await codeOf(harness.run("removeTelegramToken"))).toBe("remoteAccessSecretNotSaved");
    expect(harness.token).toBe(TOKEN);
    expect(harness.state.telegram.hasToken).toBe(true);
  });

  it("pushes a notification switch over the socket", async () => {
    const harness = await connected();
    harness.apply({ telegram: { notifyPickles: false } });
    await settled();
    expect(harness.hub.last("hub.messenger.config")?.notifications.pickles).toBe(false);
    expect(harness.hub.disconnects).toBe(0);
  });
});

describe("connecting an account", () => {
  // parity: P24-090
  it("follows what the gateway says, until the gateway stops", async () => {
    const harness = await connected();
    harness.say(report("reconnecting", { owner, candidates: [{ name: "Ann", expiresAt: owner.approvedAt }], failure: { code: "rateLimited", retryAt: owner.approvedAt } }));
    const at = Date.parse(owner.approvedAt);
    expect(harness.state.telegram.status).toEqual({ state: "reconnecting", account: bot, owner: { name: "Jong", username: "jong", approvedAt: at }, failure: "rateLimited", retryAt: at, candidates: [{ name: "Ann" }] });
    harness.gateway({ state: "stopped" });
    expect(harness.state.telegram.status).toBeUndefined();
  });

  // parity: P24-091
  it("sends the code inside a pasted message, one at a time, and answers a text without one itself", async () => {
    const harness = await connected();
    await harness.run("approveTelegramOwner", { code: "Picky code: k7qm-2xrt\n\nType it into the Hub." });
    expect(harness.hub.last("hub.messenger.approve")?.code).toBe("K7QM-2XRT");
    expect(await codeOf(harness.run("approveTelegramOwner", { code: "ABCD-EFGH" }))).toBe("remoteAccessNotSent");
    harness.say({ type: "gateway.messenger.approval", channel: "telegram", result: "approved" });
    expect(harness.state.telegram).toMatchObject({ approval: "approved", isApproving: false });

    expect(await codeOf(harness.run("approveTelegramOwner", { code: "long text without a code ".repeat(3) }))).toBe("remoteAccessNotSent");
    expect(harness.state.telegram).toMatchObject({ approval: "wrongCode", isApproving: false });
    expect(harness.hub.types().filter((type) => type === "hub.messenger.approve")).toHaveLength(1);
    await harness.run("dismissTelegramApproval");
    expect(harness.state.telegram.approval).toBeUndefined();
  });

  // parity: P24-092
  it("says that a code nobody answered could not be checked", async () => {
    const harness = await connected(ON, { token: TOKEN, timeouts: QUICK });
    await harness.run("approveTelegramOwner", { code: "K7QM-2XRT" });
    expect(harness.state.telegram.isApproving).toBe(true);
    await expect.poll(() => harness.state.telegram).toMatchObject({ approval: "unavailable", isApproving: false });
  });

  it.each<[string, (harness: ControlHarness) => unknown]>([
    ["a new token", (harness) => harness.run("saveTelegramToken", { token: OTHER_TOKEN })],
    ["no token", (harness) => harness.run("removeTelegramToken")],
    ["the channel off", (harness) => harness.apply({ telegram: { enabled: false } })],
    ["another gateway", (harness) => harness.gateway({ state: "stopped" })],
  ])("forgets an old answer with %s", async (_name, change) => {
    const harness = await connected({ enabled: true, ...ON });
    await harness.run("approveTelegramOwner", { code: "K7QM-2XRT" });
    harness.say({ type: "gateway.messenger.approval", channel: "telegram", result: "wrongCode" });
    expect(harness.state.telegram.approval).toBe("wrongCode");
    await change(harness);
    expect(harness.state.telegram.approval).toBeUndefined();
  });

  // parity: P24-095
  it("disconnects the owner only while the gateway can hear it", async () => {
    const harness = await connected();
    harness.hub.setConnected(false);
    await harness.run("disconnectTelegramOwner");
    harness.hub.setConnected(true);
    expect(harness.hub.types()).not.toContain("hub.messenger.resetOwner");
    await harness.run("disconnectTelegramOwner");
    expect(harness.hub.sent.at(-1)).toEqual({ type: "hub.messenger.resetOwner", channel: "telegram" });
  });

  // parity: P24-093
  it("takes the old link off the screen when a new one is asked for, when it expires, and when an owner comes", async () => {
    const harness = await connected(ON, { token: TOKEN, timeouts: { answer: 60 } });
    harness.say(report("awaitingOwner"));
    harness.say(linkAnswer("pk_unasked"));
    expect(harness.state.telegram.ownerLink).toBeUndefined();
    const ask = async (message?: GatewayToHubMessage): Promise<void> => {
      await harness.run("requestTelegramOwnerLink");
      expect(harness.state.telegram).toMatchObject({ isRequestingLink: true });
      expect(harness.state.telegram.ownerLink).toBeUndefined();
      if (message) harness.say(message);
    };
    await ask(linkAnswer("pk_old"));
    expect(harness.state.telegram.ownerLink?.url).toBe("https://t.me/my_picky_bot?start=pk_old");
    await ask();
    await expect.poll(() => harness.state.telegram.isRequestingLink).toBe(false);
    await ask(linkAnswer("pk_short", 40));
    expect(harness.state.telegram.ownerLink).toBeDefined();
    await expect.poll(() => harness.state.telegram.ownerLink).toBeUndefined();
    await ask(linkAnswer("pk_new"));
    harness.say(report("connected", { owner }));
    expect(harness.state.telegram.ownerLink).toBeUndefined();
    await ask({ type: "gateway.messenger.ownerLink", channel: "telegram", unavailable: "hasOwner" });
    expect(harness.state.telegram.linkUnavailable).toBe("hasOwner");
  });

  // parity: P24-094
  it("opens only a link to t.me, for the window that asked", async () => {
    const harness = await connected();
    harness.say(report("awaitingOwner"));
    await harness.run("openTelegramOwnerLink");
    await harness.run("requestTelegramOwnerLink");
    harness.say({ type: "gateway.messenger.ownerLink", channel: "telegram", link: { url: "https://t.me.evil.example/x?start=a", expiresAt: "2033-05-18T03:33:20.000Z" } });
    await harness.run("openTelegramOwnerLink");
    expect(harness.window.opened).toEqual([]);
    await harness.run("requestTelegramOwnerLink");
    harness.say(linkAnswer("pk_abc"));
    await harness.run("openTelegramOwnerLink");
    expect(harness.window.opened).toEqual([{ target: "telegram", url: "https://t.me/my_picky_bot?start=pk_abc" }]);
  });
});

describe("picky telegram-*", () => {
  // parity: P24-096, P19-077, P23-153, P23-154
  it("connects from the clipboard only after a click here, and never hands out the link", async () => {
    const harness = make();
    harness.clipboard = `  ${TOKEN}\n`;
    const run = connect(harness, { tokenFromClipboard: true });
    await asked(harness).toBe("turnOn");
    expect(harness.token).toBeUndefined();
    expect(harness.settings.telegram.enabled).toBe(false);
    expect(harness.window.pagesShown).toBe(1);

    await answer(harness, true);
    expect(harness.token).toBe(TOKEN);
    expect(harness.settings.telegram.enabled).toBe(true);
    await harness.connect();
    expect(harness.hub.last("hub.messenger.config")).toMatchObject({ credential: TOKEN });
    harness.say(report("awaitingOwner"));
    await expect.poll(() => harness.hub.types()).toContain("hub.messenger.ownerLink");
    harness.say(linkAnswer("pk_abc"));
    const snapshot = await run;
    expect(snapshot).toMatchObject({ enabled: true, tokenSaved: true, state: "awaitingOwner", account: bot, ownerLink: { openedOnMac: false } });
    expect(JSON.stringify(snapshot)).not.toMatch(/pk_abc|t\.me/);
    expect(harness.state.telegram.ownerLink).toBeDefined();
    expect(harness.window.opened).toEqual([]);
    expect(harness.window.pagesShown).toBe(2);
  });

  // parity: P24-098, P23-153
  it("changes nothing when the user declines, nobody answers, or nobody is there to ask", async () => {
    const harness = make();
    const declined = codeOf(connect(harness, { token: TOKEN }));
    await asked(harness).toBe("turnOn");
    await answer(harness, false);
    expect(await declined).toBe("MESSENGER_NOT_CONFIRMED");
    const unanswered = make({}, { timeouts: { confirmation: 40 } });
    expect(await codeOf(connect(unanswered, { token: TOKEN }))).toBe("MESSENGER_CONFIRM_TIMEOUT");
    expect(unanswered.token).toBeUndefined();
    expect(confirmation(unanswered)).toBeUndefined();
    harness.control.detach(harness.window);
    expect(await codeOf(connect(harness, { token: TOKEN }))).toBe("APP_CONTROL_UNAVAILABLE");
    expect(harness.token).toBeUndefined();
    expect(harness.settings.telegram.enabled).toBe(false);
    expect(confirmation(harness)).toBeUndefined();
  });

  it("gives the question to a newer command, with its own token, and ignores a late answer to the older one", async () => {
    const harness = make({}, { timeouts: QUICK });
    const older = codeOf(connect(harness, { token: OTHER_TOKEN }));
    await asked(harness).toBe("turnOn");
    const first = confirmation(harness)!.id;
    const newer = connect(harness, { token: TOKEN });
    expect(await older).toBe("MESSENGER_SUPERSEDED");
    await asked(harness).toBe("turnOn");
    await harness.run("answerTelegramConfirmation", { confirmationId: first, isConfirmed: true });
    expect(harness.token).toBeUndefined();
    await answer(harness, true);
    expect(harness.token).toBe(TOKEN);
    await newer;
  });

  it("warns before another bot, also while the channel is off, and not for the saved one", async () => {
    const harness = make({}, { token: OTHER_TOKEN, timeouts: QUICK });
    const other = connect(harness, { token: TOKEN });
    await asked(harness).toBe("replaceBotAndTurnOn");
    await answer(harness, true);
    expect(harness.token).toBe(TOKEN);
    expect(harness.settings.telegram.enabled).toBe(true);
    await other;

    const same = make({}, { token: TOKEN });
    const turnOn = codeOf(connect(same, { token: TOKEN }));
    await asked(same).toBe("turnOn");
    await answer(same, false);
    expect(await turnOn).toBe("MESSENGER_NOT_CONFIRMED");
  });

  it("keeps a question about another bot through an unrelated save", async () => {
    const harness = make(ON, { token: OTHER_TOKEN, timeouts: QUICK });
    const replace = connect(harness, { token: TOKEN });
    await asked(harness).toBe("replaceBot");
    harness.apply({ telegram: { notifyPickles: false } });
    await settled();
    expect(confirmation(harness)?.kind).toBe("replaceBot");
    expect(harness.token).toBe(OTHER_TOKEN);
    await answer(harness, true);
    expect(harness.token).toBe(TOKEN);
    await replace;
  });

  it("takes the page's own switch as the answer, and saves the token that came with the question", async () => {
    const harness = make({}, { timeouts: QUICK });
    const run = connect(harness, { token: TOKEN });
    await asked(harness).toBe("turnOn");
    harness.apply(ON);
    await expect.poll(() => confirmation(harness)).toBeUndefined();
    expect(harness.token).toBe(TOKEN);
    await run;
  });

  it("tells the command line that the token was not kept", async () => {
    const harness = make();
    harness.refusesSecrets = true;
    const run = codeOf(connect(harness, { token: TOKEN }));
    await asked(harness).toBe("turnOn");
    await answer(harness, true);
    expect(await run).toBe("MESSENGER_TOKEN_SAVE_FAILED");
    expect(harness.settings.telegram.enabled).toBe(false);
  });

  it("asks nothing when nothing would change", async () => {
    const harness = await connected();
    harness.clipboard = TOKEN;
    harness.say(report("connected", { owner }));
    for (const request of [{ tokenFromClipboard: true as const }, {}]) expect((await connect(harness, request)).state).toBe("connected");
    expect(harness.window.pagesShown).toBe(0);
  });

  // parity: P24-097
  it("refuses a value that is no token without repeating it, and a connect without one", async () => {
    const harness = make();
    harness.clipboard = "hello";
    await expect(connect(harness, { tokenFromClipboard: true })).rejects.toMatchObject({ code: "MESSENGER_TOKEN_INVALID", message: expect.stringContaining("clipboard") as string });
    await expect(connect(harness, { token: "nope" })).rejects.toMatchObject({ code: "MESSENGER_TOKEN_INVALID", message: expect.not.stringContaining("nope") as string });
    expect(await codeOf(connect(harness, {}))).toBe("MESSENGER_TOKEN_REQUIRED");
    expect(harness.window.pagesShown).toBe(0);
  });

  // parity: P24-099
  it("opens the link in the Telegram app when there is one, and never in a browser", async () => {
    const harness = await connected();
    harness.say(report("awaitingOwner"));
    const ownerLink = async (code: string): Promise<MessengerControlSnapshot> => {
      const before = harness.hub.types().filter((type) => type === "hub.messenger.ownerLink").length;
      const run = harness.control.controlMessenger("messengerOwnerLink", { channel: "telegram", openLinkOnMac: true });
      await expect.poll(() => harness.hub.types().filter((type) => type === "hub.messenger.ownerLink").length).toBe(before + 1);
      harness.say(linkAnswer(code));
      return run;
    };
    expect((await ownerLink("pk_def")).ownerLink?.openedOnMac).toBe(true);
    expect(harness.window.opened).toEqual([{ target: "telegram", url: "tg://resolve?domain=my_picky_bot&start=pk_def" }]);
    harness.hasTelegramApp = false;
    expect((await ownerLink("pk_ghi")).ownerLink?.openedOnMac).toBe(false);
    expect(harness.window.opened).toHaveLength(1);
  });

  // parity: P24-100
  it("answers status and off with the state the row shows", async () => {
    const status = (harness: ControlHarness): Promise<MessengerControlSnapshot> => harness.control.controlMessenger("messengerStatus", { channel: "telegram" });
    expect((await status(make())).state).toBe("off");
    expect((await status(make(ON))).state).toBe("tokenRequired");
    const harness = make(ON, { token: TOKEN });
    expect((await status(harness)).state).toBe("connecting");
    harness.gateway({ state: "failed", port: 1, reason: "exited" });
    expect(await status(harness)).toMatchObject({ state: "failed", failure: { code: "failed" } });
    await harness.connect();
    harness.say(report("connected", { owner }));
    expect(await status(harness)).toMatchObject({ state: "connected", owner });
    expect(await harness.control.controlMessenger("messengerOff", { channel: "telegram" })).toMatchObject({ state: "off", enabled: false, tokenSaved: true });
    expect(harness.settings.telegram.enabled).toBe(false);
  });
});
