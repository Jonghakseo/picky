/** First-run setup through a page, a shell and a scripted Host (`PickyOnboardingCoordinator`, `PickyOnboardingRequestTracker`). */
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fakeHost, FAST, listed, openSession, run, settled, startCore, state } from "../testing/core-page";
import { until, type FakeHost } from "../testing/fake-host";
import { FakeNative } from "../testing/fake-native";
import { FakeShell } from "../testing/fake-shell";
import { settle } from "../voice/testing/fake-clock";
import { runtimeSettings } from "../voice/testing/settings";
import { FINISH_SETUP } from "./onboarding";

const HUB = ["openWindow", { kind: "hub", page: "conversation" }];
const FRESH = { practiceStarted: false };
const DONE = { practiceStarted: false, completion: "skipped" };
const SETTINGS = { ...runtimeSettings(), notifications: { notifyOnFailed: true, notifyOnWaitingForInput: true } };
const MODELS = [{ provider: "anthropic", modelId: "claude" }];
const snapshot = (revision: number, onboardingProgress: unknown, file = "saved") => ({ type: "appSettingsSnapshot", revision, file, settings: { ...SETTINGS, appLanguage: "en", onboardingProgress }, secrets: {} });

interface Computer {
  progress?: unknown;
  file?: string;
  /** Null: the Host answers with an error; undefined: with silence. */
  models?: unknown[] | null;
  microphone?: boolean;
  environment?: NodeJS.ProcessEnv;
}

async function desktop({ progress = FRESH, file = "saved", microphone = true, environment = {}, ...rest }: Computer = {}) {
  const host = await fakeHost();
  host.add({ id: "a" });
  const shell = new FakeShell();
  shell.allowed = [{ id: "microphone", isGranted: microphone }];
  const at = { models: "models" in rest ? rest.models : MODELS, refusesSaves: false, messages: [] as unknown[] };
  host.answer = (command, reply) => {
    if (command.type === "listMainMessages") reply({ type: "mainMessagesSnapshot", messages: at.messages });
    else if (command.type === "listMainAgentModels") {
      if (at.models === undefined) return "handled";
      if (at.models === null) {
        reply({ type: "error", commandId: command.id, code: "failed", message: "Pi did not start" });
        return "handled";
      }
      reply({ type: "mainAgentModelsSnapshot", models: at.models });
    } else if (command.type === "changeAppSettings" && at.refusesSaves) {
      reply({ type: "error", commandId: command.id, code: "appSettingsWriteFailed", message: "The settings could not be saved." });
      return "handled";
    } else return undefined;
    reply({ type: "ack", commandId: command.id });
    return "handled";
  };
  const page = startCore(host, { shell, presenter: { onUnacknowledged: () => {} }, samplePages: "/pages/onboarding", environment, timing: { ...FAST, permissionPollMs: 10 } });
  for (const topic of ["onboarding", "permissions", "accounts"] as const) page.client.subscribe(topic, () => {});
  await listed(page);
  host.broadcast(snapshot(1, progress, file));
  await settled(page);
  await until("the shell said what is allowed", () => page.client.state("permissions")?.permissions !== null);
  await settled(page);
  const setup = () => state(page, "onboarding");
  return { host, shell, page, at, setup, stage: (stage: string) => until(`the step is ${stage}`, () => setup().stage === stage), saved: () => host.commandsOf("changeAppSettings").map(({ changes }) => changes) };
}

/** At the practice step, with the sample page open. */
async function practising() {
  const at = await desktop();
  await at.stage("ready");
  await run(at.page, "onboarding.openSample", {});
  return at;
}
const reply = (contextId: string, text: string, more = {}) => ({ type: "quickReply", contextId, text, replyKind: "main", isFinal: true, ...more });
const written = (host: FakeHost, text: string, createdAt = "2026-12-25T05:00:00.123Z") => host.broadcast({ type: "mainMessageAppended", message: { role: "assistant", text, createdAt } });

describe("who sees setup", () => {
  // parity: P26-045, P26-046
  it("a new install, in the Hub that opens once; nobody whose settings are older, damaged, or newer", async () => {
    const fresh = await desktop({ models: [] });
    await fresh.stage("account");
    expect(fresh.setup().isPresented).toBe(true);
    expect(fresh.shell.calls).toEqual([HUB]);
    for (const computer of [{ progress: null }, { progress: { practiceStarted: false, completion: "legacy" } }, { progress: FRESH, file: "unreadable" }]) {
      const { setup, shell } = await desktop({ ...computer, models: [], microphone: false });
      expect([setup().isPresented, setup().stage, shell.calls]).toEqual([false, "completed", []]);
    }
  });

  // parity: P20-130
  it("no client but the user's desktop, and the system is not even asked what it allows", async () => {
    const host = await fakeHost();
    const shell = new FakeShell();
    shell.allowed = [{ id: "microphone", isGranted: false }];
    const page = startCore(host, { shell });
    for (const topic of ["onboarding", "permissions"] as const) page.client.subscribe(topic, () => {});
    await listed(page);
    host.broadcast(snapshot(1, FRESH));
    await settled(page);
    await run(page, "permissions.request", { id: "microphone" });
    expect([state(page, "onboarding").isPresented, state(page, "permissions").permissions, shell.permissionReads, shell.calls]).toEqual([false, null, 0, []]);
    await run(page, "main.send", { text: "hello" });
    expect(host.commandsOf("routeTask")).toHaveLength(1);
  });

  // parity: P13-202
  it("PICKY_FORCE_PERMISSIONS_MISSING shows everything as missing and never as allowed first", async () => {
    const seen: unknown[] = [];
    const { page, setup } = await desktop({ environment: { PICKY_FORCE_PERMISSIONS_MISSING: "1" } });
    page.client.subscribe("permissions", ({ permissions }) => void seen.push(permissions));
    await until("it was read several times", () => setup().stage === "permissions");
    expect(seen).toEqual([[{ id: "microphone", isGranted: false }]]);
  });
});

it("a check on the mock runtime leaves setup out", async () => {
  const { host, page, shell, setup } = await desktop({ models: [], environment: { PICKY_SKIP_ONBOARDING: "1" } });
  await run(page, "main.send", { text: "hello" });
  expect([setup().isPresented, shell.calls, host.commandsOf("routeTask").length]).toEqual([false, [], 1]);
});

describe("what setup waits for", () => {
  // parity: P19-087
  it("a usable model: checking, failed with the reason, missing, and ready also while it is read again", async () => {
    const { page, at, setup } = await desktop({ models: undefined });
    expect(setup().model).toEqual({ kind: "checking" });
    const check = async (models: unknown[] | null | undefined) => {
      at.models = models;
      await run(page, "onboarding.checkModels", {});
      await settled(page);
      return setup().model;
    };
    expect(await check(null)).toEqual({ kind: "failed", message: "Pi did not start" });
    expect(await check([])).toEqual({ kind: "missing" });
    expect(await check(MODELS)).toEqual({ kind: "ready" });
    expect(await check(undefined)).toEqual({ kind: "ready" });
    expect(await check(null)).toEqual({ kind: "ready" });
  });

  // parity: P19-091
  it("which account it is, asked once when the list of models first came", async () => {
    const { host, page, at } = await desktop({ models: undefined });
    expect(host.commandsOf("getPiOAuthStatus")).toEqual([]);
    at.models = MODELS;
    await run(page, "onboarding.checkModels", {});
    await until("the accounts were asked for", () => host.commandsOf("getPiOAuthStatus").length === 3);
    await run(page, "onboarding.checkModels", {});
    await settled(page);
    expect(host.commandsOf("getPiOAuthStatus")).toHaveLength(3);
  });

  // parity: P13-200
  it("a permission: its button opens the system's page once however often it is pressed, and the grant shows by itself", async () => {
    const { page, shell, stage } = await desktop({ microphone: false });
    await stage("permissions");
    let opened!: () => void;
    const presses: string[] = [];
    shell.requestPermission = (id) => {
      presses.push(id);
      return new Promise((resolve) => { opened = resolve; });
    };
    const pressed = run(page, "permissions.request", { id: "microphone" });
    await until("it is busy", () => state(page, "permissions").permissions?.[0]?.isBusy === true);
    await run(page, "permissions.request", { id: "microphone" });
    expect(presses).toEqual(["microphone"]);
    opened();
    await pressed;
    expect(state(page, "permissions").permissions).toEqual([{ id: "microphone", isGranted: false }]);
    shell.allowed = [{ id: "microphone", isGranted: true }];
    await until("the grant shows", () => state(page, "permissions").permissions?.[0]?.isGranted === true);
    expect(state(page, "onboarding").stage).toBe("permissions");
    await run(page, "onboarding.confirmPermissions", {});
    expect(state(page, "onboarding").stage).toBe("ready");
  });
});

describe("a request before setup is done", () => {
  // parity: P19-085, P26-057, P20-141
  it("is not sent, from the conversation, Quick Input, a Pickle or the talk key, and the Hub opens on setup", async () => {
    const { host, page, shell } = await desktop({ models: [] });
    const native = new FakeNative();
    page.core.nativeEvents.attach(native);
    page.client.subscribe("voice", () => {});
    await until("the voice is on", () => page.client.state("voice")?.status === "on" && page.client.state("connection")?.status === "connected");
    await settled(page);
    shell.calls.length = 0;
    const refused = { ok: false, error: { code: "setupNeeded", message: FINISH_SETUP.en, uncertain: false } };
    expect(await page.client.command("main.send", { text: "hello" })).toEqual(refused);
    expect(await page.client.command("quickInput.submit", { text: "hello" })).toEqual(refused);
    expect(await page.client.command("session.send", { sessionId: "a", kind: "followUp", text: "hello" })).toEqual(refused);
    expect(await page.client.command("voice.dictate", { action: "start", draftId: "a" })).toEqual(refused);
    native.keys.talk(true);
    await settle();
    native.keys.talk(false);
    expect(shell.calls).toEqual([HUB, HUB, HUB, HUB, HUB]);
    expect([native.capture.opened, native.context.requests, host.commandsOf("routeTask"), host.commandsOf("followUp")]).toEqual([0, [], [], []]);
  });

  // parity: P21-116
  it("holds back what is typed on a Pickle, with its words still in the draft, but not New, which makes the Pickle", async () => {
    const { host, page, shell } = await desktop({ models: [] });
    host.answer = (command, reply) => {
      if (command.type !== "createEmptyPickleSession") return undefined;
      reply({ type: "ack", commandId: command.id });
      return "handled";
    };
    await until("connected", () => page.client.state("connection")?.status === "connected");
    page.client.subscribe("draft/a", () => {});
    await run(page, "draft.set", { draftId: "a", editorRevision: 0, text: "hello" });
    shell.calls.length = 0;
    expect(await page.client.command("session.send", { sessionId: "a", kind: "followUp", text: "hello" })).toMatchObject({ ok: false, error: { code: "setupNeeded" } });
    expect([shell.calls, host.commandsOf("followUp"), state(page, "draft/a").text]).toEqual([[HUB], [], "hello"]);
    // Also one for later.
    expect(await page.client.command("session.schedule", { sessionId: "a", text: "hello", delayMs: 60_000 })).toMatchObject({ ok: false, error: { code: "setupNeeded" } });
    expect([shell.calls, host.commandsOf("scheduleMessage"), state(page, "draft/a").text]).toEqual([[HUB, HUB], [], "hello"]);
    shell.calls.length = 1;
    expect(await page.client.command("pickle.create", { cwd: "/work" })).toMatchObject({ ok: true, value: { firstMessage: "none" } });
    expect([shell.calls, host.commandsOf("createEmptyPickleSession")]).toEqual([[HUB], [expect.objectContaining({ type: "createEmptyPickleSession" })]]);
    // What the phone or the CLI sends goes to the Host by itself; here it only shows.
    const view = openSession(page, "a");
    host.commit("a", [{ type: "messageAppend", message: { id: "phone", kind: "user_text", createdAt: "2026-12-01T00:00:00Z", text: "from the phone" } }]);
    await until("it shows", () => view().messages?.items.at(-1)?.id === "phone");
    expect(shell.calls).toEqual([HUB]);
  });

  // parity: P19-086, P26-058
  it("of somebody who finished it goes out while the models are still read, and is held back only by a real no", async () => {
    const { host, page, at, shell, setup } = await desktop({ progress: DONE, models: undefined });
    await run(page, "main.send", { text: "early" });
    expect(host.commandsOf("routeTask")).toHaveLength(1);
    at.models = [];
    await run(page, "onboarding.checkModels", {});
    await settled(page);
    expect([setup().isPresented, shell.calls]).toEqual([false, []]);
    expect(await page.client.command("main.send", { text: "late" })).toMatchObject({ ok: false, error: { code: "setupNeeded" } });
    expect([setup(), shell.calls]).toMatchObject([{ isPresented: true, isRepairing: true, stage: "account" }, [HUB]]);
    await run(page, "onboarding.continueLater", {});
    expect(setup().isPresented).toBe(false);
    await page.client.command("main.send", { text: "again" });
    expect(setup().isPresented).toBe(true);
    at.models = MODELS;
    await run(page, "onboarding.checkModels", {});
    await until("it closed by itself", () => !setup().isPresented);
    expect(host.commandsOf("changeAppSettings")).toEqual([]);
  });

  it("is refused in the words of the app's catalog", () => {
    const { strings } = JSON.parse(readFileSync(new URL("../../../../Picky/Resources/Localizable.xcstrings", import.meta.url), "utf8")) as { strings: Record<string, { localizations: Record<string, { stringUnit: { value: string } }> }> };
    const { localizations } = strings["onboarding.input.finishSetup"]!;
    expect(FINISH_SETUP).toEqual({ en: localizations.en!.stringUnit.value, ko: localizations.ko!.stringUnit.value });
  });
});

describe("the sample page", () => {
  // parity: P19-092, P26-080
  it("opens in the language of the app, and only then the practice begins", async () => {
    const { page, host, shell, stage, saved, setup } = await desktop();
    await stage("ready");
    shell.calls.length = 0;
    await run(page, "onboarding.openSample", {});
    expect(shell.calls).toEqual([["openFile", join("/pages/onboarding", "onboarding-sample.html")]]);
    expect([setup().stage, setup().sampleFailed]).toEqual(["practice", false]);
    await settled(page);
    // Only this setting, so a change of another one meanwhile stays.
    expect(saved()).toEqual([[{ path: ["onboardingProgress"], value: { practiceStarted: true } }]]);
    host.broadcast({ ...snapshot(2, { practiceStarted: true }), settings: { ...SETTINGS, appLanguage: "ko", onboardingProgress: { practiceStarted: true } } });
    await settled(page);
    await run(page, "onboarding.openSample", {});
    expect(shell.calls.at(-1)).toEqual(["openFile", join("/pages/onboarding", "onboarding-sample-ko.html")]);
  });

  // parity: P19-093, P26-080
  it("that does not open says so and leaves the step as it was", async () => {
    const { page, shell, stage, saved, setup } = await desktop();
    await stage("ready");
    shell.fails = "no program";
    await run(page, "onboarding.openSample", {});
    expect([setup().stage, setup().sampleFailed, saved()]).toEqual(["ready", true, []]);
    shell.fails = undefined;
    await run(page, "onboarding.openSample", {});
    expect([setup().stage, setup().sampleFailed]).toEqual(["practice", false]);
  });
});

describe("the first request", () => {
  // parity: P19-096, P26-086
  it("finishes the practice with its own final reply, found by its time in the conversation", async () => {
    const { host, page, setup, saved } = await practising();
    const { contextId } = await run(page, "main.send", { text: "Summarize this page in three lines." });
    expect(setup().request).toEqual({ kind: "waitingForReply" });
    written(host, "One. Two. Three.");
    host.broadcast(reply("someone-else", "One. Two. Three."));
    host.broadcast(reply(contextId, "One. Two. Three.", { isFinal: false }));
    host.broadcast(reply(contextId, "Not in the conversation"));
    host.broadcast(reply(contextId, "One. Two. Three.", { replyKind: "pickleCompletion" }));
    await settled(page);
    expect(setup().stage).toBe("practice");
    host.broadcast(reply(contextId, "One. Two. Three."));
    await until("the reply is there", () => setup().stage === "reply");
    const date = Date.parse("2026-12-25T05:00:00.123Z") / 1_000 - 978_307_200;
    expect(setup().firstReply).toEqual({ date, text: "One. Two. Three." });
    expect(saved().at(-1)).toEqual([{ path: ["onboardingProgress"], value: { practiceStarted: true, firstReplyDate: date } }]);
  });

  // parity: P19-096, P26-085
  it("from Quick Input is followed from the capture on", async () => {
    const { host, page, setup } = await practising();
    const native = new FakeNative();
    page.core.nativeEvents.attach(native);
    page.client.subscribe("voice", () => {});
    await until("the voice is on", () => page.client.state("voice")?.status === "on" && page.client.state("connection")?.status === "connected");
    native.context.hold();
    const sent = page.client.command("quickInput.submit", { text: "Summarize this page in three lines." });
    await until("it is prepared", () => setup().request.kind === "preparing");
    native.context.release!();
    expect(await sent).toMatchObject({ ok: true });
    await until("it waits", () => setup().request.kind === "waitingForReply");
    await until("it arrived", () => host.commandsOf("routeTask").length === 1);
    const { id } = host.commandsOf("routeTask")[0]!.context as { id: string };
    written(host, "Three lines.");
    host.broadcast(reply(id, "Three lines."));
    await until("the reply is there", () => setup().stage === "reply");
  });

  // parity: P19-097
  it("that fails, needs a sign-in, or was cut off shows that and never counts", async () => {
    const { host, page, setup } = await practising();
    for (const more of [{ isError: true }, { replyKind: "error" }, ...["providerAuthRequired", "agentFailedWithoutDetail", "sessionCancelledByUser", "sessionInterruptedByRestart"].map((code) => ({ presentation: { code } }))]) {
      const { contextId } = await run(page, "main.send", { text: "Summarize" });
      written(host, "Sign in first.");
      host.broadcast(reply(contextId, "Sign in first.", more));
      await until("it failed", () => setup().request.kind === "failed");
      expect(setup()).toMatchObject({ stage: "practice", request: { problem: { message: "Sign in first.", ..."presentation" in more ? more : {} } } });
      await run(page, "onboarding.openSample", { isRetry: true });
      expect(setup().request).toEqual({ kind: "idle" });
    }
  });

  // parity: P19-098
  it('"aTurnThatEndsWithoutAReplyOffersRecoveryButARealLateReplyStillCounts"', async () => {
    const { host, page, setup } = await practising();
    const { contextId } = await run(page, "main.send", { text: "Summarize" });
    host.broadcast({ type: "mainTurnSettled", contextId: "someone-else", isFinal: true });
    host.broadcast({ type: "mainTurnSettled", contextId });
    await settled(page);
    expect(setup().request.kind).toBe("waitingForReply");
    host.broadcast({ type: "mainTurnSettled", contextId, isFinal: true });
    await settled(page);
    expect(setup().request).toEqual({ kind: "failed", problem: { code: "noReply" } });
    written(host, "Four days in Seoul.");
    host.broadcast(reply(contextId, "Four days in Seoul."));
    await until("the reply is there", () => setup().stage === "reply");
  });

  // parity: P19-099
  it("that the user stopped, or that lost its connection, cannot be finished by a late reply", async () => {
    const { host, page, setup } = await practising();
    const first = await run(page, "main.send", { text: "Summarize" });
    await run(page, "main.abort", {});
    expect(setup().request).toEqual({ kind: "failed", problem: { code: "cancelled" } });
    written(host, "late");
    host.broadcast(reply(first.contextId, "late"));
    await settled(page);
    expect(setup().stage).toBe("practice");
    await run(page, "onboarding.openSample", { isRetry: true });
    expect(setup().request).toEqual({ kind: "idle" });

    const second = await run(page, "main.send", { text: "Summarize" });
    host.dropClients();
    await until("it is told", () => setup().request.kind === "failed");
    expect(setup().request).toEqual({ kind: "failed", problem: { code: "interrupted" } });
    await until("the Host is back", () => page.client.state("connection")?.status === "connected");
    host.broadcast(reply(second.contextId, "late"));
    await settled(page);
    expect(setup().stage).toBe("practice");
  });

  // parity: P26-089, P26-091
  it("is neither repeated nor forgotten by a restart", async () => {
    const half = await desktop({ progress: { practiceStarted: true } });
    await half.stage("practice");
    expect([half.setup().request.kind, half.host.commandsOf("routeTask")]).toEqual(["idle", []]);
    const createdAt = "2026-12-24T01:02:03.456Z";
    const date = Date.parse(createdAt) / 1_000 - 978_307_200;
    const done = await desktop({ progress: { practiceStarted: true, firstReplyDate: date } });
    expect(done.setup()).toMatchObject({ stage: "reply", firstReply: { date } });
    expect(done.setup().firstReply).not.toHaveProperty("text");
    done.host.broadcast({ type: "mainMessagesSnapshot", messages: [{ role: "assistant", text: "Four days.", createdAt }] });
    await until("it was found", () => done.setup().firstReply?.text === "Four days.");
  });

  // parity: P26-056, P26-054
  it("whose end cannot be saved keeps setup open until the user decides", async () => {
    const { page, at, stage, setup, saved } = await desktop();
    await stage("ready");
    at.refusesSaves = true;
    await run(page, "onboarding.finish", {});
    await until("the failure is told", () => setup().saveFailed);
    expect(setup()).toMatchObject({ isPresented: true, stage: "completed" });
    at.refusesSaves = false;
    await run(page, "onboarding.retrySave", {});
    await until("it closed", () => !setup().isPresented);
    expect(saved()).toHaveLength(2);
  });
});
