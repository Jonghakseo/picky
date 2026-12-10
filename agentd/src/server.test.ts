import { once } from "node:events";
import type { Socket } from "node:net";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import WebSocket from "ws";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROTOCOL_VERSION, PickyAgentSessionSchema, parseCommand, type EventEnvelope, type PickyAgentSession, type PickyContextPacket, type PickyExtensionUiRequest } from "./protocol.js";
import { MockRuntime, type MockRuntimeSession } from "./runtime/mock-runtime.js";
import { PI_MODEL_SCOPE_CONFLICT_CODE, PiModelScopeConflictError } from "./runtime/model-scope-errors.js";
import { AgentdServer, createDefaultPackageManager, PICKLE_CREATION_UNAVAILABLE } from "./server.js";
import { commandLogFields } from "./server-log-fields.js";
import { sanitizeForJson } from "./domain/sanitize-for-json.js";
import { StaleAutocompleteGenerationError } from "./domain/session-input-errors.js";
import { EdgeTTSService, type EdgeTTSClient } from "./edge-tts-service.js";
import { SessionStore } from "./session-store.js";
import { createPickyCliCallerBinding } from "./runtime/picky-cli-context.js";
import { SessionSupervisor } from "./session-supervisor.js";
import type { PiOAuthHandling } from "./runtime/pi-oauth-service.js";
import { CoreSettingsStore } from "./features/core-settings/core-settings-store.js";
import { defaultCoreSettings } from "./features/core-settings/defaults.js";
import { MODEL_BUNDLES, modelBundlePatterns, type ModelBundleSettings } from "./domain/model-bundles.js";
import type { PickleClassifier } from "./application/pickle-classifier.js";
import { attachCreationHost, type CreationHost, type CreationHostOptions } from "./__tests__/creation-host.js";

let server: AgentdServer;
let port: number;
let supervisor: SessionSupervisor;
let runtime: TrackingRuntime;
let store: SessionStore;

class TrackingRuntime extends MockRuntime {
  handle?: MockRuntimeSession;

  override async create(...args: Parameters<MockRuntime["create"]>): Promise<MockRuntimeSession> {
    const handle = await super.create(...args) as MockRuntimeSession;
    this.handle = handle;
    return handle;
  }
}

class TrackingMainRuntime extends MockRuntime {
  handle?: MockRuntimeSession;

  override async create(...args: Parameters<MockRuntime["create"]>): Promise<MockRuntimeSession> {
    const handle = await super.create(...args) as MockRuntimeSession;
    this.handle = handle;
    return handle;
  }
}

beforeEach(async () => {
  const dir = await mkdtemp(join(tmpdir(), "picky-agentd-server-test-"));
  runtime = new TrackingRuntime();
  store = new SessionStore(dir);
  supervisor = new SessionSupervisor(runtime, store);
  await supervisor.load();
  server = new AgentdServer({ port: 0, token: "test-token", supervisor });
  port = await server.start();
});

afterEach(async () => {
  await Promise.all(creationHosts.splice(0).map((host) => host.close()));
  await server.stop();
});

/** The stand-in for the Host that creates the Pickles the primary asks for (see `__tests__/creation-host.ts`). */
const creationHosts: CreationHost[] = [];
async function withCreationHost(options: Partial<CreationHostOptions> = {}): Promise<Awaited<ReturnType<typeof attachCreationHost>>> {
  const host = await attachCreationHost({ url: `ws://127.0.0.1:${port}?token=test-token`, supervisor, ...options });
  creationHosts.push(host);
  if (!options.deferRegistration) await waitForRegisteredCapability("pickleCreation");
  return host;
}

describe("AgentdServer", () => {
  it("rejects unauthorized connections", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await once(ws, "error");
    expect(ws.readyState).toBe(WebSocket.CLOSED);
  });

  it("sends hello to authorized clients", async () => {
    const { ws, hello } = await connectWithHello();
    expect(hello.type).toBe("hello");
    ws.close();
  });

  it("tells a Host which process answered, so it can verify a daemon before adopting it", async () => {
    const plain = await connectWithHello();
    expect(plain.hello).not.toHaveProperty("instance");
    plain.ws.close();

    await server.stop();
    const instance = { pid: 4242, mode: "child" as const, sessionId: "session-1" };
    server = new AgentdServer({ port: 0, token: "test-token", supervisor, instance });
    port = await server.start();
    const identified = await connectWithHello();
    expect(identified.hello).toMatchObject({ type: "hello", serverName: "picky-agentd", instance });
    identified.ws.close();
  });

  it("returns a structured unavailable result when Hub statistics are requested from a daemon without the primary service", async () => {
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-hub-unavailable", protocolVersion: PROTOCOL_VERSION, type: "getHubStatistics" }));

    await expect(waitForEvent(ws, "hubStatisticsResult")).resolves.toMatchObject({
      commandId: "cmd-hub-unavailable",
      ok: false,
      errorMessage: "Hub statistics unavailable on this daemon",
    });
    await expect(waitForEvent(ws, "ack")).resolves.toMatchObject({ commandId: "cmd-hub-unavailable" });
    ws.close();
  });

  it("returns a Hub snapshot and a refreshed snapshot after reset", async () => {
    await server.stop();
    const snapshot = {
      generatedAt: "2026-09-07T06:00:00.000Z",
      records: [],
      usageSamples: [],
      pendingClassificationCount: 0,
      classificationEnabled: false,
    };
    const statistics = {
      snapshot: vi.fn(async () => snapshot),
      reset: vi.fn(async () => snapshot),
      configureClassification: vi.fn(async (enabled: boolean) => ({ ...snapshot, classificationEnabled: enabled })),
    };
    const classifierControl = { setClassificationEnabled: vi.fn(), stop: vi.fn() };
    server = new AgentdServer({
      port: 0,
      token: "test-token",
      supervisor,
      hubStatistics: statistics,
      pickleClassifier: classifierControl as unknown as PickleClassifier,
    });
    port = await server.start();
    const { ws } = await connectWithHello();

    ws.send(JSON.stringify({ id: "cmd-hub-statistics", protocolVersion: PROTOCOL_VERSION, type: "getHubStatistics" }));
    await expect(waitForEvent(ws, "hubStatisticsResult")).resolves.toMatchObject({ commandId: "cmd-hub-statistics", ok: true, errorMessage: null, snapshot });
    await expect(waitForEvent(ws, "ack")).resolves.toMatchObject({ commandId: "cmd-hub-statistics" });

    ws.send(JSON.stringify({ id: "cmd-hub-statistics-reset", protocolVersion: PROTOCOL_VERSION, type: "resetHubStatistics" }));
    await expect(waitForEvent(ws, "hubStatisticsResult")).resolves.toMatchObject({ commandId: "cmd-hub-statistics-reset", ok: true, snapshot });
    expect(statistics.snapshot).toHaveBeenCalledOnce();
    expect(statistics.reset).toHaveBeenCalledOnce();

    ws.send(JSON.stringify({ id: "cmd-hub-statistics-configure", protocolVersion: PROTOCOL_VERSION, type: "configureHubStatistics", classificationEnabled: true }));
    await expect(waitForMatchingEvent(ws, (event) => event.type === "hubStatisticsResult" && event.commandId === "cmd-hub-statistics-configure")).resolves.toMatchObject({
      commandId: "cmd-hub-statistics-configure",
      ok: true,
      snapshot: { classificationEnabled: true },
    });
    await expect(waitForMatchingEvent(ws, (event) => event.type === "ack" && event.commandId === "cmd-hub-statistics-configure")).resolves.toMatchObject({ commandId: "cmd-hub-statistics-configure" });
    expect(statistics.configureClassification).toHaveBeenCalledWith(true);
    expect(classifierControl.setClassificationEnabled).toHaveBeenCalledWith(true);

    statistics.snapshot.mockResolvedValueOnce({ ...snapshot, classificationEnabled: true });
    statistics.configureClassification.mockRejectedValueOnce(new Error("Consent storage denied"));
    ws.send(JSON.stringify({ id: "cmd-hub-statistics-configure-failed", protocolVersion: PROTOCOL_VERSION, type: "configureHubStatistics", classificationEnabled: false }));
    await expect(waitForMatchingEvent(ws, (event) => event.type === "hubStatisticsResult" && event.commandId === "cmd-hub-statistics-configure-failed")).resolves.toMatchObject({
      commandId: "cmd-hub-statistics-configure-failed",
      ok: false,
      errorMessage: "Consent storage denied",
    });
    expect(classifierControl.setClassificationEnabled).toHaveBeenLastCalledWith(false);
    ws.close();
  });

  it("serializes consent writes and does not resume an older opt-in after withdrawal", async () => {
    await server.stop();
    const snapshot = { generatedAt: "2026-09-07T06:00:00.000Z", records: [], usageSamples: [], pendingClassificationCount: 0, classificationEnabled: false };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const statistics = {
      snapshot: async () => snapshot,
      reset: async () => snapshot,
      configureClassification: vi.fn(async (enabled: boolean) => {
        if (enabled) await gate;
        return { ...snapshot, classificationEnabled: enabled };
      }),
    };
    const classifier = { setClassificationEnabled: vi.fn(), stop: vi.fn() };
    server = new AgentdServer({ port: 0, token: "test-token", supervisor, hubStatistics: statistics, pickleClassifier: classifier as unknown as PickleClassifier });
    port = await server.start();
    const { ws } = await connectWithHello();
    try {
      ws.send(JSON.stringify({ id: "opt-in", protocolVersion: PROTOCOL_VERSION, type: "configureHubStatistics", classificationEnabled: true }));
      await vi.waitFor(() => expect(statistics.configureClassification).toHaveBeenCalledWith(true));
      ws.send(JSON.stringify({ id: "withdraw", protocolVersion: PROTOCOL_VERSION, type: "configureHubStatistics", classificationEnabled: false }));
      await vi.waitFor(() => expect(classifier.setClassificationEnabled).toHaveBeenCalledWith(false));
      expect(statistics.configureClassification).toHaveBeenCalledTimes(1);
      release();
      await expect(waitForMatchingEvent(ws, (event) => event.type === "hubStatisticsResult" && event.commandId === "withdraw")).resolves.toMatchObject({ ok: true, snapshot: { classificationEnabled: false } });
      expect(statistics.configureClassification.mock.calls).toEqual([[true], [false]]);
      expect(classifier.setClassificationEnabled).not.toHaveBeenCalledWith(true);
    } finally {
      release();
      ws.close();
    }
  });

  it("records the Host's system note in the conversation without starting a turn, and answers an unknown session with an error", async () => {
    const { ws } = await connectWithHello();
    trackEvents(ws);
    const session = await supervisor.create(context("note target"));
    const before = supervisor.get(session.id)!;

    ws.send(JSON.stringify({ id: "cmd-note", protocolVersion: PROTOCOL_VERSION, type: "recordSystemNote", sessionId: session.id, text: "The user merged PR #812 (squash)." }));
    await expect(waitForMatchingEvent(ws, (event) => event.type === "ack" && event.commandId === "cmd-note")).resolves.toBeDefined();
    const after = supervisor.get(session.id)!;
    expect(after.messages?.at(-1)).toMatchObject({ kind: "system", text: "The user merged PR #812 (squash)." });
    expect(after.status).toBe(before.status);
    expect(after.logs).toEqual(before.logs);
    expect(after.messages?.at(-1)?.presentation).toBeUndefined();

    // The same line with a code lets the app draw it in its own language; the English text stays for the Pickle and the CLI.
    const presentation = { code: "githubPullRequestMerged", params: { number: 812, method: "squash", remoteBranchDeleted: true } };
    ws.send(JSON.stringify({ id: "cmd-note-coded", protocolVersion: PROTOCOL_VERSION, type: "recordSystemNote", sessionId: session.id, text: "The user merged PR #812 (squash).", presentation }));
    await expect(waitForMatchingEvent(ws, (event) => event.type === "ack" && event.commandId === "cmd-note-coded")).resolves.toBeDefined();
    expect(supervisor.get(session.id)!.messages?.at(-1)).toMatchObject({ kind: "system", text: "The user merged PR #812 (squash).", presentation });

    // A code this build cannot read must not cost the note: it is recorded with its English text alone.
    ws.send(JSON.stringify({ id: "cmd-note-odd", protocolVersion: PROTOCOL_VERSION, type: "recordSystemNote", sessionId: session.id, text: "odd note", presentation: { code: "githubPullRequestMerged", params: { number: "812" } } }));
    await expect(waitForMatchingEvent(ws, (event) => event.type === "ack" && event.commandId === "cmd-note-odd")).resolves.toBeDefined();
    const odd = supervisor.get(session.id)!.messages?.at(-1);
    expect(odd).toMatchObject({ kind: "system", text: "odd note" });
    expect(odd?.presentation).toBeUndefined();

    ws.send(JSON.stringify({ id: "cmd-note-missing", protocolVersion: PROTOCOL_VERSION, type: "recordSystemNote", sessionId: "no-such-session", text: "x" }));
    await expect(waitForMatchingEvent(ws, (event) => event.type === "error" && event.commandId === "cmd-note-missing")).resolves.toBeDefined();
    ws.close();
  });

  it("keeps unsubscribed sockets free of session projection frames", async () => {
    const { ws } = await connectWithHello();
    trackEvents(ws);

    const session = await supervisor.create(context("unsubscribed projection"));
    await (supervisor as unknown as {
      patch(sessionId: string, patch: Partial<PickyAgentSession>): Promise<void>;
    }).patch(session.id, { status: "completed" });
    ws.send(JSON.stringify({ id: "cmd-unsubscribed-control", protocolVersion: PROTOCOL_VERSION, type: "listMainMessages" }));
    await waitForEvent(ws, "ack");

    expect(eventBuffers.get(ws)?.filter((event) => isProjectionFrame(event))).toEqual([]);
    ws.close();
  });

  it("registers app capabilities without projection when sessionProjectionV2 is absent", async () => {
    await supervisor.create(context("capability without projection"));
    const { ws } = await connectWithHello();
    trackEvents(ws);

    ws.send(JSON.stringify({ id: "cmd-register-no-projection", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["externalEntry"] }));
    await waitForEvent(ws, "ack");
    await expect(nextEventWithin(ws, 50)).resolves.toBeUndefined();
    expect(eventBuffers.get(ws)?.filter((event) => isProjectionFrame(event))).toEqual([]);
    ws.close();
  });

  it("bootstraps subscribed sockets before one revision transaction per changed commit", async () => {
    const first = await supervisor.create(context("first v2 projection"));
    const second = await supervisor.create(context("second v2 projection"));
    const { ws } = await connectWithHello();
    trackEvents(ws);

    ws.send(JSON.stringify({
      id: "cmd-register-v2-app",
      protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities",
      capabilities: ["sessionProjectionV2"],
    }));
    await waitUntil(() => eventBuffers.get(ws)?.filter((event) => event.type === "sessionProjectionSnapshot").length === 2);
    await waitForEvent(ws, "ack");

    const snapshots = eventBuffers.get(ws)?.filter((event) => event.type === "sessionProjectionSnapshot") ?? [];
    const completion = await waitForEvent(ws, "sessionProjectionBootstrapComplete");
    expect(snapshots).toHaveLength(2);
    expect(snapshots.map((event) => event.sessionId).sort()).toEqual([first.id, second.id].sort());
    expect(snapshots.every((event) => event.type === "sessionProjectionSnapshot" && event.requestId === undefined && event.revision >= 0)).toBe(true);
    expect(new Set(snapshots.map((event) => event.epoch))).toHaveLength(1);
    expect(completion).toMatchObject({
      type: "sessionProjectionBootstrapComplete",
      bootstrapId: "cmd-register-v2-app",
      sessionIds: expect.arrayContaining([first.id, second.id]),
    });
    if (completion.type === "sessionProjectionBootstrapComplete") {
      expect(completion.sessionIds).toHaveLength(2);
      expect(completion.epoch).toBe(snapshots[0]?.epoch);
    }

    await (supervisor as unknown as {
      patch(sessionId: string, patch: Partial<PickyAgentSession>): Promise<void>;
    }).patch(first.id, { status: "completed" });
    const transaction = await waitForEvent(ws, "sessionProjectionTransaction");
    expect(transaction).toMatchObject({
      sessionId: first.id,
      baseRevision: first.revision ?? 0,
      revision: (first.revision ?? 0) + 1,
      mutations: [{ type: "metaPatch", patch: { status: "completed" } }],
    });
    if (transaction.type === "sessionProjectionTransaction") {
      expect(transaction.epoch).toBe(snapshots[0]?.epoch);
    }

    await (supervisor as unknown as {
      patch(sessionId: string, patch: Partial<PickyAgentSession>): Promise<void>;
    }).patch(first.id, { status: "completed" });
    await expect(nextEventWithin(ws, 50)).resolves.toBeUndefined();

    ws.send(JSON.stringify({
      id: "cmd-reregister-without-projection",
      protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities",
      capabilities: ["externalEntry"],
    }));
    await expect(waitForEvent(ws, "error")).resolves.toMatchObject({
      commandId: "cmd-reregister-without-projection",
      message: "Socket already subscribed to sessionProjectionV2; re-registration must keep the capability",
    });
    ws.close();
  });

  it("emits one terminal projection transaction per terminal commit", async () => {
    const session = await supervisor.create(context("terminal v2 projection"));
    await waitUntil(() => supervisor.get(session.id)?.status === "running");
    const { ws } = await connectWithHello();
    trackEvents(ws);
    await registerV2(ws, "cmd-register-v2-terminal");
    await waitUntil(() => eventBuffers.get(ws)?.some((event) => event.type === "sessionProjectionSnapshot" && event.sessionId === session.id) === true);
    eventBuffers.get(ws)?.splice(0);

    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed", finalAnswer: "Done" });
    const transaction = await waitForEvent(ws, "sessionProjectionTransaction");
    expect(transaction).toMatchObject({
      sessionId: session.id,
      revision: (supervisor.get(session.id)?.revision ?? 0),
      mutations: expect.arrayContaining([{ type: "metaPatch", patch: expect.objectContaining({ status: "completed" }) }]),
    });
    await expect(nextEventWithin(ws, 50)).resolves.toBeUndefined();
    ws.close();
  });

  it("rewinds through a v2 projection transaction without v1 session frames", async () => {
    const session = await supervisor.create(context("rewind v2 projection"));
    await waitUntil(() => supervisor.get(session.id)?.status === "running");
    const target = runtime.handle?.appendMockTurn("Rewind this request", "Rewind this response").userEntryId;
    if (!target) throw new Error("Mock runtime did not create a rewind target");

    const { ws } = await connectWithHello();
    trackEvents(ws);
    await registerV2(ws, "cmd-register-v2-rewind");
    await waitUntil(() => eventBuffers.get(ws)?.some((event) => event.type === "sessionProjectionSnapshot" && event.sessionId === session.id) === true);
    eventBuffers.get(ws)?.splice(0);

    ws.send(JSON.stringify({
      id: "cmd-rewind-v2",
      protocolVersion: PROTOCOL_VERSION,
      type: "rewindSession",
      sessionId: session.id,
      entryId: target,
    }));

    await expect(waitForMatchingEvent(ws, (event) => event.type === "sessionProjectionTransaction" && event.sessionId === session.id)).resolves.toMatchObject({
      type: "sessionProjectionTransaction",
      sessionId: session.id,
    });
    await expect(waitForEvent(ws, "sessionRewound")).resolves.toMatchObject({
      sessionId: session.id,
      editorText: "Rewind this request",
    });
    await expect(waitForEvent(ws, "ack")).resolves.toMatchObject({ commandId: "cmd-rewind-v2" });
    await sleep(50);
    expect(eventBuffers.get(ws)?.filter((event) => ["sessionUpdated", "sessionMetaUpdated", "sessionSnapshot"].includes(event.type))).toEqual([]);
    ws.close();
  });

  it("rewinds to an answer, reports that it can be undone, and undoes it over the wire", async () => {
    const session = await supervisor.create(context("rewind undo wire"));
    await waitUntil(() => supervisor.get(session.id)?.status === "running");
    // Rewind compares Pi's branch with the HUD journal, so each mock turn is journaled too.
    const turns: Array<{ userEntryId: string; assistantEntryId: string }> = [];
    for (const [request, response] of [["First request", "First response"], ["Second request", "Second response"]] as const) {
      const turn = runtime.handle?.appendMockTurn(request, response);
      if (turn) turns.push(turn);
      runtime.handle?.emit({ type: "input_message", role: "user", text: request, originatedBy: "user" });
      runtime.handle?.emit({ type: "assistant_delta", delta: response });
      runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed", finalAnswer: response });
      await waitUntil(() => (supervisor.get(session.id)?.messages ?? []).some((message) => message.kind === "agent_text" && message.text === response));
    }
    const first = turns[0];
    if (!first) throw new Error("Mock runtime did not create rewind targets");

    const { ws } = await connectWithHello();
    trackEvents(ws);
    ws.send(JSON.stringify({ id: "cmd-list", protocolVersion: PROTOCOL_VERSION, type: "listRewindTargets", sessionId: session.id }));
    const listed = await waitForEvent(ws, "rewindTargetsSnapshot") as { targets: Array<{ entryId: string; role: string; selectable?: boolean }> };
    expect(listed.targets.at(-1)).toMatchObject({ role: "assistant", selectable: false });
    expect(listed.targets.slice(0, -1).every((target) => target.selectable === true)).toBe(true);
    expect(listed.targets.some((target) => target.entryId === first.assistantEntryId)).toBe(true);

    ws.send(JSON.stringify({ id: "cmd-rewind-answer", protocolVersion: PROTOCOL_VERSION, type: "rewindSession", sessionId: session.id, entryId: first.assistantEntryId }));
    await expect(waitForEvent(ws, "sessionRewound")).resolves.toMatchObject({ sessionId: session.id, removedMessageCount: 1, undoAvailable: true });
    expect(eventBuffers.get(ws)?.some((event) => event.type === "sessionRewound" && "editorText" in event)).toBe(false);

    ws.send(JSON.stringify({ id: "cmd-undo", protocolVersion: PROTOCOL_VERSION, type: "undoRewind", sessionId: session.id }));
    await expect(waitForEvent(ws, "sessionRewindUndone")).resolves.toMatchObject({ sessionId: session.id });
    await expect(waitForMatchingEvent(ws, (event) => event.type === "ack" && event.commandId === "cmd-undo")).resolves.toBeDefined();

    ws.send(JSON.stringify({ id: "cmd-undo-again", protocolVersion: PROTOCOL_VERSION, type: "undoRewind", sessionId: session.id }));
    await expect(waitForMatchingEvent(ws, (event) => event.type === "error" && event.commandId === "cmd-undo-again")).resolves.toBeDefined();
    ws.close();
  });

  it("delivers empty /new collection replacements as projection mutations", async () => {
    const session = await supervisor.create(context("session replacement v2 projection"));

    const { ws } = await connectWithHello();
    trackEvents(ws);
    await registerV2(ws, "cmd-register-v2-session-replacement");
    await waitUntil(() => eventBuffers.get(ws)?.some((event) => event.type === "sessionProjectionSnapshot" && event.sessionId === session.id) === true);
    eventBuffers.get(ws)?.splice(0);

    await (supervisor as unknown as {
      applyRuntimeEvent(sessionId: string, event: { type: "session_replaced"; reason: "new"; cwd: string; sessionFilePath: string }): Promise<void>;
    }).applyRuntimeEvent(session.id, {
      type: "session_replaced",
      reason: "new",
      cwd: "/tmp/new-project",
      sessionFilePath: "/tmp/new-session.jsonl",
    });

    const transaction = await waitForEvent(ws, "sessionProjectionTransaction");
    expect(transaction).toMatchObject({
      sessionId: session.id,
      mutations: expect.arrayContaining([
        { type: "logsSet", logs: [] },
        { type: "toolsSet", tools: [] },
        { type: "artifactsSet", artifacts: [] },
      ]),
    });
    ws.close();
  });

  it("delivers sessionResourcesReloaded to unsubscribed and subscribed sockets", async () => {
    const v1 = await connectWithHello();

    const v2 = await connectWithHello();
    await registerV2(v2.ws, "cmd-register-resources-v2");

    const v1Reloaded = waitForEvent(v1.ws, "sessionResourcesReloaded");
    const v2Reloaded = waitForEvent(v2.ws, "sessionResourcesReloaded");
    supervisor.emit("resourcesReloaded", "session-resources");

    await expect(v1Reloaded).resolves.toMatchObject({ type: "sessionResourcesReloaded", sessionId: "session-resources" });
    await expect(v2Reloaded).resolves.toMatchObject({ type: "sessionResourcesReloaded", sessionId: "session-resources" });
    v1.ws.close();
    v2.ws.close();
  });

  it("delivers terminalSessionSyncOutcome to desktop sockets whether or not they subscribed to the v2 projection", async () => {
    const v1 = await connectWithHello();
    await registerDesktopApp(v1.ws, "cmd-register-terminal-outcome-v1");

    const v2 = await connectWithHello();
    await registerDesktopApp(v2.ws, "cmd-register-terminal-outcome-v2", { projection: true });

    const v1Outcome = waitForEvent(v1.ws, "terminalSessionSyncOutcome");
    const v2Outcome = waitForEvent(v2.ws, "terminalSessionSyncOutcome");
    supervisor.emit("terminalSessionSyncOutcome", "session-terminal", {
      baselineFound: true,
      importedMessageCount: 3,
      activeLastMessageId: "message-active",
      baselinePiMessageId: "message-baseline",
    });

    const expectedOutcome = {
      type: "terminalSessionSyncOutcome",
      sessionId: "session-terminal",
      baselineFound: true,
      importedMessageCount: 3,
      activeLastMessageId: "message-active",
      baselinePiMessageId: "message-baseline",
    };
    await expect(v1Outcome).resolves.toMatchObject(expectedOutcome);
    await expect(v2Outcome).resolves.toMatchObject(expectedOutcome);
    v1.ws.close();
    v2.ws.close();
  });

  it("withholds a desktop-only broadcast from a CLI-style socket that never registered, without withholding its own reply", async () => {
    const cli = await connectWithHello();
    trackEvents(cli.ws);

    supervisor.emit("pointerOverlayRequested", pointerOverlayRequest("pointer-core-gate"));
    // The reply is unicast and sent after the broadcast, so receiving it proves
    // the overlay event was dropped rather than merely delayed.
    cli.ws.send(JSON.stringify({ id: "cmd-cli-list-after-overlay", protocolVersion: PROTOCOL_VERSION, type: "listMainMessages" }));

    await expect(waitForEvent(cli.ws, "ack")).resolves.toMatchObject({ commandId: "cmd-cli-list-after-overlay" });
    expect(eventBuffers.get(cli.ws)?.filter((event) => event.type === "mainMessagesSnapshot")).toHaveLength(1);
    expect(eventBuffers.get(cli.ws)?.filter((event) => event.type === "pointerOverlayRequested")).toEqual([]);
    cli.ws.close();
  });

  it("delivers desktop-only broadcasts to a socket registered with the capabilities Picky.app sends", async () => {
    const app = await connectWithHello();
    await registerDesktopApp(app.ws, "cmd-register-overlay-app");

    const overlay = waitForEvent(app.ws, "pointerOverlayRequested");
    const narration = waitForEvent(app.ws, "mainNarrationChunk");
    supervisor.emit("pointerOverlayRequested", pointerOverlayRequest("pointer-desktop-gate"));
    supervisor.emit("mainNarrationChunk", { contextId: "context-narration-gate", text: "안녕", replyKind: "main" });

    await expect(overlay).resolves.toMatchObject({ type: "pointerOverlayRequested", request: { id: "pointer-desktop-gate" } });
    await expect(narration).resolves.toMatchObject({ type: "mainNarrationChunk", contextId: "context-narration-gate" });
    app.ws.close();
  });

  it("honors an explicit core profile over the desktop capabilities the same socket registered", async () => {
    const declaredCore = await connectWithHello();
    await registerDesktopApp(declaredCore.ws, "cmd-register-declared-core", { profile: "core" });
    const app = await connectWithHello();
    await registerDesktopApp(app.ws, "cmd-register-declared-core-peer");

    const delivered = waitForEvent(app.ws, "pointerOverlayRequested");
    supervisor.emit("pointerOverlayRequested", pointerOverlayRequest("pointer-declared-core"));
    declaredCore.ws.send(JSON.stringify({ id: "cmd-declared-core-list", protocolVersion: PROTOCOL_VERSION, type: "listMainMessages" }));

    await expect(delivered).resolves.toMatchObject({ request: { id: "pointer-declared-core" } });
    await expect(waitForEvent(declaredCore.ws, "ack")).resolves.toMatchObject({ commandId: "cmd-declared-core-list" });
    expect(eventBuffers.get(declaredCore.ws)?.filter((event) => event.type === "pointerOverlayRequested")).toEqual([]);
    declaredCore.ws.close();
    app.ws.close();
  });

  it("keeps quickReply on every connected socket because the CLI waits for it", async () => {
    const cli = await connectWithHello();
    const app = await connectWithHello();
    await registerDesktopApp(app.ws, "cmd-register-quick-reply-app");

    const cliReply = waitForEvent(cli.ws, "quickReply");
    const appReply = waitForEvent(app.ws, "quickReply");
    supervisor.emit("quickReply", "context-quick-reply-gate", "답장", { replyKind: "main" });

    await expect(cliReply).resolves.toMatchObject({ type: "quickReply", contextId: "context-quick-reply-gate", text: "답장" });
    await expect(appReply).resolves.toMatchObject({ type: "quickReply", contextId: "context-quick-reply-gate" });
    cli.ws.close();
    app.ws.close();
  });

  it("delivers non-blocking editor text requests as standalone events without replaying interactive UI", async () => {
    const v1 = await connectWithHello();

    const v2 = await connectWithHello();
    await registerV2(v2.ws, "cmd-register-editor-text-v2");

    const editorTextRequest = {
      id: "editor-text-1",
      sessionId: "session-editor",
      method: "set_editor_text",
      text: "Review these changes",
      createdAt: "2026-08-26T00:00:00.000Z",
    } satisfies PickyExtensionUiRequest;
    const v1EditorText = waitForEvent(v1.ws, "extensionUiRequest");
    const v2EditorText = waitForEvent(v2.ws, "extensionUiRequest");
    supervisor.emit("extensionUiRequest", editorTextRequest);

    await expect(v1EditorText).resolves.toMatchObject({ type: "extensionUiRequest", request: editorTextRequest });
    await expect(v2EditorText).resolves.toMatchObject({ type: "extensionUiRequest", request: editorTextRequest });

    const interactiveRequest = {
      id: "interactive-ui-1",
      sessionId: "session-editor",
      method: "askUserQuestion",
      title: "Continue?",
      createdAt: "2026-08-26T00:00:01.000Z",
    } satisfies PickyExtensionUiRequest;
    const unexpectedV1Interactive = nextEventWithin(v1.ws, 50);
    const unexpectedV2Interactive = nextEventWithin(v2.ws, 50);
    supervisor.emit("extensionUiRequest", interactiveRequest);

    await expect(unexpectedV1Interactive).resolves.toBeUndefined();
    await expect(unexpectedV2Interactive).resolves.toBeUndefined();
    v1.ws.close();
    v2.ws.close();
  });

  it("fails protocol mismatches before any projection is selected or emitted", async () => {
    await supervisor.create(context("version mismatch"));
    const { ws } = await connectWithHello();
    trackEvents(ws);

    ws.send(JSON.stringify({
      id: "cmd-old-protocol",
      protocolVersion: "2026-08-22",
      type: "registerAppCapabilities",
      capabilities: ["sessionProjectionV2"],
    }));

    await expect(waitForEvent(ws, "error")).resolves.toMatchObject({
      commandId: "cmd-old-protocol",
      message: "Protocol version mismatch: client=2026-08-22, server=" + PROTOCOL_VERSION,
    });
    expect(eventBuffers.get(ws)?.filter((event) => event.type === "sessionProjectionSnapshot" || event.type === "sessionProjectionTransaction")).toEqual([]);
    ws.close();
  });

  it("rejects recovery snapshots from sockets that never subscribed to session projection", async () => {
    const session = await supervisor.create(context("unsubscribed recovery rejected"));
    const { ws } = await connectWithHello();

    ws.send(JSON.stringify({
      id: "recovery-v1",
      protocolVersion: PROTOCOL_VERSION,
      type: "getSessionProjectionSnapshot",
      requestId: "recovery-v1",
      sessionId: session.id,
    }));
    await expect(waitForEvent(ws, "error")).resolves.toMatchObject({
      commandId: "recovery-v1",
      message: "Session projection recovery requires a sessionProjectionV2 subscriber socket",
    });
    ws.close();
  });

  it("returns a bounded projection recovery snapshot only to its requesting socket", async () => {
    const requester = await connectWithHello();
    await registerV2(requester.ws, "cmd-register-recovery-requester");
    const observer = await connectWithHello();
    const session = await supervisor.create(context("projection recovery"));
    const oversizedSession = {
      ...session,
      messages: [{
        id: "oversized-projection-message",
        kind: "agent_text" as const,
        createdAt: "2026-08-24T00:00:00.000Z",
        text: "m".repeat(9 * 1024 * 1024),
      }],
    };
    await (supervisor as unknown as {
      upsert(session: PickyAgentSession, options: { emitSession: boolean }): Promise<void>;
    }).upsert(oversizedSession, { emitSession: false });

    const observerFrames: string[] = [];
    observer.ws.on("message", (data) => observerFrames.push(data.toString()));
    requester.ws.send(JSON.stringify({
      id: "recovery-001",
      protocolVersion: PROTOCOL_VERSION,
      type: "getSessionProjectionSnapshot",
      requestId: "recovery-001",
      sessionId: session.id,
    }));

    const recovery = await waitForMatchingEvent(requester.ws, (event) => event.type === "sessionProjectionSnapshot" && event.requestId === "recovery-001");
    await waitForEvent(requester.ws, "ack");
    expect(recovery).toMatchObject({
      requestId: "recovery-001",
      sessionId: session.id,
      complete: false,
      omittedFields: ["subagentRuns", "tools", "messages"],
      projection: { id: session.id, messages: [], messageJournalAvailable: false },
    });
    if (recovery.type === "sessionProjectionSnapshot") {
      expect(recovery.revision).toBeGreaterThanOrEqual(1);
      expect(recovery.projection.revision).toBe(recovery.revision);
    }
    expect(Buffer.byteLength(JSON.stringify(recovery), "utf8")).toBeLessThan(8 * 1024 * 1024);
    expect(observerFrames.map((frame) => JSON.parse(frame) as EventEnvelope).filter((event) => event.type === "sessionProjectionSnapshot")).toEqual([]);
    requester.ws.close();
    observer.ws.close();
  });

  it("rejects recovery for a missing projection session", async () => {
    const { ws } = await connectWithHello();
    await registerV2(ws, "cmd-register-missing-recovery");
    ws.send(JSON.stringify({
      id: "recovery-missing",
      protocolVersion: PROTOCOL_VERSION,
      type: "getSessionProjectionSnapshot",
      requestId: "recovery-missing",
      sessionId: "missing-session",
    }));

    await expect(waitForEvent(ws, "error")).resolves.toMatchObject({
      commandId: "recovery-missing",
      message: "Unknown session: missing-session",
    });
    ws.close();
  });

  it("releases an oversized recovery gate so the same session can retry", async () => {
    const { ws } = await connectWithHello();
    await registerV2(ws, "cmd-register-retry-recovery");
    const session = await supervisor.create(context("retry projection recovery"));
    vi.spyOn(supervisor, "withSessionProjectionBarrier").mockImplementationOnce(async (_, work) => {
      await work({
        session: { ...session, id: "s".repeat(9 * 1024 * 1024) },
        epoch: "test-epoch",
      });
    });

    ws.send(JSON.stringify({
      id: "recovery-failed",
      protocolVersion: PROTOCOL_VERSION,
      type: "getSessionProjectionSnapshot",
      requestId: "recovery-failed",
      sessionId: session.id,
    }));
    await expect(waitForEvent(ws, "error")).resolves.toMatchObject({
      commandId: "recovery-failed",
      message: `Projection recovery snapshot exceeds the app frame budget: ${session.id}`,
    });

    ws.send(JSON.stringify({
      id: "recovery-retry",
      protocolVersion: PROTOCOL_VERSION,
      type: "getSessionProjectionSnapshot",
      requestId: "recovery-retry",
      sessionId: session.id,
    }));
    await expect(waitForMatchingEvent(ws, (event) => event.type === "sessionProjectionSnapshot" && event.requestId === "recovery-retry")).resolves.toMatchObject({
      sessionId: session.id,
      requestId: "recovery-retry",
    });
    ws.close();
  });

  it("runs recovery snapshot publication through the supervisor projection barrier", async () => {
    const { ws } = await connectWithHello();
    await registerV2(ws, "cmd-register-projection-barrier");
    const session = await supervisor.create(context("projection barrier"));
    const barrier = vi.spyOn(supervisor, "withSessionProjectionBarrier");

    ws.send(JSON.stringify({
      id: "recovery-barrier",
      protocolVersion: PROTOCOL_VERSION,
      type: "getSessionProjectionSnapshot",
      requestId: "recovery-barrier",
      sessionId: session.id,
    }));

    await waitForMatchingEvent(ws, (event) => event.type === "sessionProjectionSnapshot" && event.requestId === "recovery-barrier");
    expect(barrier).toHaveBeenCalledWith(session.id, expect.any(Function));
    ws.close();
  });

  it("rejects a duplicate recovery request for the same socket and session while the first is in flight", async () => {
    const { ws } = await connectWithHello();
    await registerV2(ws, "cmd-register-duplicate-recovery");
    trackEvents(ws);
    const session = await supervisor.create(context("duplicate projection recovery"));
    let entered!: () => void;
    const enteredBarrier = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const releaseBarrier = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(supervisor, "withSessionProjectionBarrier").mockImplementationOnce(async (_, work) => {
      entered();
      await releaseBarrier;
      await work({ session: supervisor.get(session.id)!, epoch: "test-epoch" });
    });

    ws.send(JSON.stringify({
      id: "recovery-first",
      protocolVersion: PROTOCOL_VERSION,
      type: "getSessionProjectionSnapshot",
      requestId: "recovery-first",
      sessionId: session.id,
    }));
    await enteredBarrier;
    ws.send(JSON.stringify({
      id: "recovery-duplicate",
      protocolVersion: PROTOCOL_VERSION,
      type: "getSessionProjectionSnapshot",
      requestId: "recovery-duplicate",
      sessionId: session.id,
    }));

    await expect(waitForEvent(ws, "error")).resolves.toMatchObject({
      commandId: "recovery-duplicate",
      message: `Projection recovery already pending for session: ${session.id}`,
    });
    release();
    await expect(waitForMatchingEvent(ws, (event) => event.type === "sessionProjectionSnapshot" && event.requestId === "recovery-first")).resolves.toMatchObject({ requestId: "recovery-first" });
    ws.close();
  });

  it("returns persisted tool detail only to the requester without runtime or projection effects", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-server-detail-"));
    const path = join(dir, "session.jsonl");
    await writeFile(path, [
      { type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "tool", name: "read", arguments: { path: "file" } }] } },
      { type: "message", message: { role: "toolResult", toolCallId: "tool", toolName: "read", content: [{ type: "text", text: "x".repeat(600) + "PRIVATE-DETAIL" }], isError: false } },
    ].map((entry) => JSON.stringify(entry) + "\n").join(""));
    await store.save(PickyAgentSessionSchema.parse({ id: "detail", title: "Detail", status: "completed", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", piSessionFilePath: path, tools: [{ toolCallId: "tool", name: "read", status: "succeeded" }] }));
    const requester = await connectWithHello(); const observer = await connectWithHello();
    await registerV2(observer.ws, "observer-v2");
    const create = vi.spyOn(runtime, "create"); const save = vi.spyOn(store, "save");
    const before = await readFile(path, "utf8");
    requester.ws.send(JSON.stringify({ id: "detail-request", protocolVersion: PROTOCOL_VERSION, type: "getToolHistoryDetail", sessionId: "detail", toolCallId: "tool", expectedSessionFile: path, part: "result" }));
    await expect(nextEvent(requester.ws)).resolves.toMatchObject({ type: "toolHistoryDetailResult", requestId: "detail-request", sessionId: "detail", toolCallId: "tool", expectedSessionFile: path, part: "result", status: "ready", text: expect.stringContaining("PRIVATE-DETAIL") });
    await expect(nextEventWithin(observer.ws, 50)).resolves.toBeUndefined();
    expect(create).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled(); expect(await readFile(path, "utf8")).toBe(before);
    requester.ws.close(); observer.ws.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("returns correlated session runtime options only to the requesting client", async () => {
    const requester = await connectWithHello();
    const observer = await connectWithHello();
    const options = vi.spyOn(supervisor.runtimeControls, "listOptions").mockResolvedValue({
      models: [{ provider: "openai-codex", modelId: "gpt-5.5", displayName: "GPT-5.5", pattern: "openai-codex/gpt-5.5" }],
      thinkingLevels: ["low", "high"],
      currentModel: { provider: "openai-codex", modelId: "gpt-5.5" },
    });

    requester.ws.send(JSON.stringify({
      id: "cmd-runtime-options",
      protocolVersion: PROTOCOL_VERSION,
      type: "listSessionRuntimeOptions",
      sessionId: "pickle-runtime-options",
    }));

    await expect(waitForEvent(requester.ws, "sessionRuntimeOptionsSnapshot")).resolves.toMatchObject({
      sessionId: "pickle-runtime-options",
      requestId: "cmd-runtime-options",
      currentModel: { provider: "openai-codex", modelId: "gpt-5.5" },
      thinkingLevels: ["low", "high"],
    });
    expect(options).toHaveBeenCalledWith("pickle-runtime-options");
    await expect(nextEventWithin(observer.ws, 50)).resolves.toBeUndefined();
    requester.ws.close();
    observer.ws.close();
  });

  it("returns a stable error code for a stale global model scope revision", async () => {
    const requester = await connectWithHello();
    vi.spyOn(supervisor, "setGlobalModelScope").mockRejectedValue(new PiModelScopeConflictError());

    requester.ws.send(JSON.stringify({
      id: "cmd-global-model-scope-stale",
      protocolVersion: PROTOCOL_VERSION,
      type: "setGlobalModelScope",
      mode: "exact",
      patterns: ["openai-codex/gpt-5.5"],
      expectedRevision: "stale-revision",
    }));

    await expect(waitForEvent(requester.ws, "error")).resolves.toMatchObject({
      commandId: "cmd-global-model-scope-stale",
      code: PI_MODEL_SCOPE_CONFLICT_CODE,
    });
    requester.ws.close();
  });

  it("answers a query for a replaced autocomplete generation with its own code, so the composer can fetch the new one", async () => {
    const requester = await connectWithHello();
    vi.spyOn(supervisor, "queryAutocomplete")
      .mockRejectedValue(new StaleAutocompleteGenerationError("session-autocomplete", 4, 2));

    requester.ws.send(JSON.stringify({
      id: "cmd-autocomplete-stale",
      protocolVersion: PROTOCOL_VERSION,
      type: "autocompleteQuery",
      sessionId: "session-autocomplete",
      generation: 2,
      lines: ["/"],
      cursorLine: 0,
      cursorCol: 1,
      draftRevision: 1,
      draftFingerprint: "draft-1",
    }));

    await expect(waitForEvent(requester.ws, "error")).resolves.toMatchObject({
      commandId: "cmd-autocomplete-stale",
      code: "stale_autocomplete_generation",
    });
    requester.ws.close();
  });

  it("routes autocomplete capabilities, query, and apply responses only to the requesting client", async () => {
    const requester = await connectWithHello();
    const observer = await connectWithHello();
    const capabilities = vi.spyOn(supervisor, "getAutocompleteCapabilities")
      .mockResolvedValue({ generation: 7, triggerCharacters: [">"] });
    const query = vi.spyOn(supervisor, "queryAutocomplete")
      .mockResolvedValue({ generation: 7, prefix: ">w", items: [{ value: ">worker", label: "Worker" }] });
    const apply = vi.spyOn(supervisor, "applyAutocomplete")
      .mockResolvedValue({ generation: 7, lines: [">worker "], cursorLine: 0, cursorCol: 8 });

    requester.ws.send(JSON.stringify({
      id: "cmd-autocomplete-capabilities",
      protocolVersion: PROTOCOL_VERSION,
      type: "getAutocompleteCapabilities",
      sessionId: "session-autocomplete",
    }));
    await expect(waitForEvent(requester.ws, "autocompleteCapabilitiesSnapshot")).resolves.toMatchObject({
      type: "autocompleteCapabilitiesSnapshot",
      requestId: "cmd-autocomplete-capabilities",
      generation: 7,
      triggerCharacters: [">"],
    });

    requester.ws.send(JSON.stringify({
      id: "cmd-autocomplete-query",
      protocolVersion: PROTOCOL_VERSION,
      type: "autocompleteQuery",
      sessionId: "session-autocomplete",
      generation: 7,
      lines: [">w"],
      cursorLine: 0,
      cursorCol: 2,
      draftRevision: 3,
      draftFingerprint: "draft-3",
    }));
    await expect(waitForEvent(requester.ws, "autocompleteSuggestionsSnapshot")).resolves.toMatchObject({
      type: "autocompleteSuggestionsSnapshot",
      requestId: "cmd-autocomplete-query",
      draftRevision: 3,
      draftFingerprint: "draft-3",
      prefix: ">w",
      items: [{ value: ">worker", label: "Worker" }],
    });

    requester.ws.send(JSON.stringify({
      id: "cmd-autocomplete-apply",
      protocolVersion: PROTOCOL_VERSION,
      type: "autocompleteApply",
      sessionId: "session-autocomplete",
      generation: 7,
      lines: [">w"],
      cursorLine: 0,
      cursorCol: 2,
      draftRevision: 3,
      draftFingerprint: "draft-3",
      item: { value: ">worker", label: "Worker" },
      prefix: ">w",
    }));
    await expect(waitForEvent(requester.ws, "autocompleteCompletionApplied")).resolves.toMatchObject({
      type: "autocompleteCompletionApplied",
      requestId: "cmd-autocomplete-apply",
      lines: [">worker "],
      cursorLine: 0,
      cursorCol: 8,
    });

    expect(capabilities).toHaveBeenCalledWith("session-autocomplete");
    expect(query).toHaveBeenCalledWith("session-autocomplete", expect.objectContaining({ generation: 7, cursorCol: 2 }));
    expect(apply).toHaveBeenCalledWith("session-autocomplete", expect.objectContaining({ prefix: ">w" }));
    await expect(nextEventWithin(observer.ws, 50)).resolves.toBeUndefined();
    requester.ws.close();
    observer.ws.close();
  });

  const modelOptions = (patterns: string[]) => patterns.map((pattern) => {
    const [provider, modelId] = pattern.split("/") as [string, string];
    return { provider, modelId, pattern, displayName: pattern };
  });
  const usableAfterSignIn = (bundle: ModelBundleSettings) => modelOptions(modelBundlePatterns(bundle));

  it.each([
    { name: "a new user's first account sets its model bundle", providerId: "anthropic", before: [], after: usableAfterSignIn(MODEL_BUNDLES.claudeSubscription), history: false, expected: MODEL_BUNDLES.claudeSubscription },
    { name: "a ChatGPT first account sets the OpenAI bundle", providerId: "openai-codex", before: [], after: usableAfterSignIn(MODEL_BUNDLES.openAISubscription), history: false, expected: MODEL_BUNDLES.openAISubscription },
    { name: "a user who could already work keeps automatic", providerId: "anthropic", before: modelOptions(["openai/gpt-5.5"]), after: usableAfterSignIn(MODEL_BUNDLES.claudeSubscription), history: false, expected: undefined },
    { name: "a user signing back in after signing out keeps automatic", providerId: "anthropic", before: [], after: usableAfterSignIn(MODEL_BUNDLES.claudeSubscription), history: true, expected: undefined },
    { name: "a bundle whose models the account cannot use is not written", providerId: "anthropic", before: [], after: modelOptions(["anthropic/claude-haiku-5-5"]), history: false, expected: undefined },
  ])("$name", async ({ providerId, before, after, history, expected }) => {
    await server.stop();
    const dir = await mkdtemp(join(tmpdir(), "picky-first-account-"));
    try {
      const coreSettings = new CoreSettingsStore(join(dir, "core-settings.json"), defaultCoreSettings(dir));
      const piOAuth: PiOAuthHandling = {
        status: vi.fn(async () => ({ configured: false })),
        login: vi.fn(async () => ({ configured: true, source: "stored" })),
        logout: vi.fn(async () => ({ configured: false })),
        answerPrompt: vi.fn(),
        cancel: vi.fn(() => true),
        cancelOwnedBy: vi.fn(() => 1),
        switchAccount: vi.fn(async () => ({ configured: true })),
        renameAccount: vi.fn(async () => ({ configured: true })),
      };
      vi.spyOn(supervisor, "listMainAgentModels").mockResolvedValueOnce(before).mockResolvedValue(after);
      vi.spyOn(supervisor, "listMainMessages").mockReturnValue(history ? [{ id: "m1", role: "user", text: "hi", createdAt: new Date(0).toISOString() }] as never : []);
      vi.spyOn(supervisor, "reloadPiAuthentication").mockResolvedValue(1);
      const setMainAgentModel = vi.spyOn(supervisor, "setMainAgentModel").mockResolvedValue();
      server = new AgentdServer({ port: 0, token: "test-token", supervisor, piOAuth, coreSettings });
      port = await server.start();
      const client = await connectWithHello();

      client.ws.send(JSON.stringify({ id: "cmd-first-login", protocolVersion: PROTOCOL_VERSION, type: "signInPiOAuth", providerId }));
      await expect(waitForEvent(client.ws, "piOAuthStatus")).resolves.toMatchObject({ requestId: "cmd-first-login", configured: true });

      const stored = coreSettings.snapshot().settings;
      if (expected) {
        expect(stored).toMatchObject(expected);
        expect(setMainAgentModel).toHaveBeenCalledWith(expected["mainAgent.model"]);
      } else {
        expect(stored).toMatchObject({ "mainAgent.model": "", "pickleAgent.model": "", "mainAgent.taskModelPresets": {} });
        expect(setMainAgentModel).not.toHaveBeenCalled();
      }
      client.ws.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps OAuth interactions owned by the requesting websocket and reloads active runtimes", async () => {
    await server.stop();
    const piOAuth: PiOAuthHandling = {
      status: vi.fn(async () => ({ configured: false })),
      login: vi.fn(async (request) => {
        request.onPrompt("prompt-1", {
          type: "select",
          message: "Choose login method",
          options: [{ id: "browser", label: "Browser" }],
        });
        request.onNotify({ type: "auth_url", url: "https://example.com/oauth" });
        return { configured: true, source: "stored" };
      }),
      logout: vi.fn(async () => ({ configured: true, source: "environment", label: "API key" })),
      answerPrompt: vi.fn(),
      cancel: vi.fn(() => true),
      cancelOwnedBy: vi.fn(() => 1),
      switchAccount: vi.fn(async () => ({ configured: true, source: "stored", accounts: [{ id: "acct-b", label: "b@example.com", active: true }] })),
      renameAccount: vi.fn(async () => ({ configured: true })),
    };
    const reloadAuthentication = vi.spyOn(supervisor, "reloadPiAuthentication").mockResolvedValue(2);
    server = new AgentdServer({ port: 0, token: "test-token", supervisor, piOAuth });
    port = await server.start();

    const requester = await connectWithHello();
    const observer = await connectWithHello();
    const oauthEvents: EventEnvelope[] = [];
    requester.ws.on("message", (data) => oauthEvents.push(JSON.parse(data.toString()) as EventEnvelope));
    requester.ws.send(JSON.stringify({
      id: "cmd-oauth-login",
      protocolVersion: PROTOCOL_VERSION,
      type: "signInPiOAuth",
      providerId: "anthropic",
    }));

    await waitUntil(() => oauthEvents.filter((event) => "requestId" in event && event.requestId === "cmd-oauth-login").length === 3);
    expect(oauthEvents.find((event) => event.type === "piOAuthPromptRequested")).toMatchObject({
      type: "piOAuthPromptRequested",
      requestId: "cmd-oauth-login",
      promptId: "prompt-1",
      promptType: "select",
      options: [{ id: "browser", label: "Browser" }],
    });
    expect(oauthEvents.find((event) => event.type === "piOAuthUrlRequested")).toMatchObject({
      type: "piOAuthUrlRequested",
      requestId: "cmd-oauth-login",
      url: "https://example.com/oauth",
    });
    expect(oauthEvents.find((event) => event.type === "piOAuthStatus")).toMatchObject({
      type: "piOAuthStatus",
      requestId: "cmd-oauth-login",
      providerId: "anthropic",
      configured: true,
      source: "stored",
    });
    await expect(nextEventWithin(observer.ws, 50)).resolves.toBeUndefined();

    requester.ws.send(JSON.stringify({
      id: "cmd-oauth-logout",
      protocolVersion: PROTOCOL_VERSION,
      type: "signOutPiOAuth",
      providerId: "anthropic",
    }));
    await expect(waitForEvent(requester.ws, "piOAuthStatus")).resolves.toMatchObject({
      requestId: "cmd-oauth-logout",
      providerId: "anthropic",
      configured: true,
      source: "environment",
      label: "API key",
    });
    expect(piOAuth.logout).toHaveBeenCalledWith("anthropic", undefined);

    requester.ws.send(JSON.stringify({
      id: "cmd-oauth-switch",
      protocolVersion: PROTOCOL_VERSION,
      type: "switchPiOAuthAccount",
      providerId: "anthropic",
      accountId: "acct-b",
    }));
    await expect(waitForEvent(requester.ws, "piOAuthStatus")).resolves.toMatchObject({
      requestId: "cmd-oauth-switch",
      providerId: "anthropic",
      configured: true,
      accounts: [{ id: "acct-b", label: "b@example.com", active: true }],
    });
    expect(piOAuth.switchAccount).toHaveBeenCalledWith("anthropic", "acct-b");

    requester.ws.send(JSON.stringify({
      id: "cmd-oauth-answer",
      protocolVersion: PROTOCOL_VERSION,
      type: "answerPiOAuthPrompt",
      requestId: "cmd-oauth-login",
      promptId: "prompt-1",
      value: "browser",
    }));
    await waitUntil(() => vi.mocked(piOAuth.answerPrompt).mock.calls.length === 1);
    expect(piOAuth.answerPrompt).toHaveBeenCalledWith(expect.objectContaining({
      requestId: "cmd-oauth-login",
      promptId: "prompt-1",
      value: "browser",
    }));

    requester.ws.send(JSON.stringify({
      id: "cmd-auth-reload",
      protocolVersion: PROTOCOL_VERSION,
      type: "reloadPiAuthentication",
    }));
    await expect(nextEvent(requester.ws)).resolves.toMatchObject({
      type: "piAuthenticationReloaded",
      requestId: "cmd-auth-reload",
      reloadedHandleCount: 2,
    });
    expect(reloadAuthentication).toHaveBeenCalledOnce();

    requester.ws.close();
    await once(requester.ws, "close");
    await waitUntil(() => vi.mocked(piOAuth.cancelOwnedBy).mock.calls.length === 1);
    expect(piOAuth.cancelOwnedBy).toHaveBeenCalledOnce();
    observer.ws.close();
  });

  it("rejects provider sign-in on a daemon without the primary OAuth coordinator and keeps other commands working", async () => {
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-oauth-child", protocolVersion: PROTOCOL_VERSION, type: "getPiOAuthStatus", providerId: "anthropic" }));
    await expect(waitForEvent(ws, "error")).resolves.toMatchObject({
      commandId: "cmd-oauth-child",
      message: "Pi OAuth is available only on the primary daemon",
    });

    // The primary-only check belongs to the OAuth commands alone; it must not
    // run while the command registry is being assembled for every command.
    ws.send(JSON.stringify({ id: "cmd-oauth-child-abort", protocolVersion: PROTOCOL_VERSION, type: "abortMainAgent" }));
    await expect(waitForEvent(ws, "ack")).resolves.toMatchObject({ commandId: "cmd-oauth-child-abort" });
    ws.close();
  });

  it("unicasts an ack after a successfully handled command", async () => {
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-abort-main", protocolVersion: PROTOCOL_VERSION, type: "abortMainAgent" }));
    const ack = await waitForEvent(ws, "ack");
    expect(ack).toMatchObject({ type: "ack", commandId: "cmd-abort-main" });
    ws.close();
  });

  it("acks after the handler's own events so command responses arrive first", async () => {
    const { ws } = await connectWithHello();
    const types: string[] = [];
    ws.on("message", (data) => types.push((JSON.parse(data.toString()) as EventEnvelope).type));
    ws.send(JSON.stringify({ id: "cmd-list", protocolVersion: PROTOCOL_VERSION, type: "listMainMessages" }));
    await waitUntil(() => types.includes("ack"));
    expect(types.indexOf("mainMessagesSnapshot")).toBeGreaterThanOrEqual(0);
    expect(types.indexOf("mainMessagesSnapshot")).toBeLessThan(types.indexOf("ack"));
    ws.close();
  });

  it("emits error without ack when a command is rejected", async () => {
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-bad", protocolVersion: PROTOCOL_VERSION, type: "submit" }));
    const rejection = await nextEvent(ws);
    expect(rejection.type).toBe("error");
    expect(await nextEventWithin(ws, 150)).toBeUndefined();
    ws.close();
  });

  it("returns error for malformed JSON and keeps serving commands", async () => {
    const { ws } = await connectWithHello();
    ws.send("not json");
    expect((await nextEvent(ws)).type).toBe("error");
    ws.send(JSON.stringify({ id: "cmd-list", protocolVersion: PROTOCOL_VERSION, type: "listMainMessages" }));
    const snapshot = await nextEvent(ws);
    expect(snapshot.type).toBe("mainMessagesSnapshot");
    if (snapshot.type === "mainMessagesSnapshot") expect(snapshot.messages).toEqual([]);
    ws.close();
  });

  it("broadcasts an empty Picky message snapshot after resetting Picky", async () => {
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-reset-main", protocolVersion: PROTOCOL_VERSION, type: "resetMainAgent" }));
    const snapshot = await nextEvent(ws);
    expect(snapshot.type).toBe("mainMessagesSnapshot");
    if (snapshot.type === "mainMessagesSnapshot") expect(snapshot.messages).toEqual([]);
    ws.close();
  });

  it("resends a pending main extension UI request to a newly connected client", async () => {
    const pendingRequest = {
      id: "main-ui-pending",
      sessionId: "picky-main",
      method: "askUserQuestion",
      title: "Continue?",
      questions: [],
      createdAt: "2026-05-01T00:00:00.000Z",
    } satisfies PickyExtensionUiRequest;
    vi.spyOn(supervisor, "mainPendingExtensionUi").mockReturnValue(pendingRequest);

    const received: EventEnvelope[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}?token=test-token`);
    ws.on("message", (data) => received.push(JSON.parse(data.toString()) as EventEnvelope));
    await once(ws, "open");
    await waitUntil(() => received.some((event) => event.type === "mainExtensionUiRequested"));

    expect(received).toContainEqual(expect.objectContaining({
      type: "mainExtensionUiRequested",
      request: expect.objectContaining({ id: "main-ui-pending", method: "askUserQuestion" }),
    }));
    ws.close();
  });

  it("broadcasts main activity and routes main extension UI answers", async () => {
    const { ws } = await connectWithHello();
    const answerMainExtensionUi = vi.spyOn(supervisor, "answerMainExtensionUi").mockResolvedValue();

    supervisor.emit("mainActivity", { kind: "tool", toolCallId: "tool-main-1", toolName: "read", status: "running" });
    await expect(nextEvent(ws)).resolves.toMatchObject({
      type: "mainActivityUpdated",
      activity: { kind: "tool", toolName: "read", status: "running" },
    });

    ws.send(JSON.stringify({
      id: "cmd-main-ui-answer",
      protocolVersion: PROTOCOL_VERSION,
      type: "answerMainExtensionUi",
      requestId: "main-ui-1",
      value: { choice: "continue" },
    }));
    await waitUntil(() => answerMainExtensionUi.mock.calls.length === 1);
    expect(answerMainExtensionUi).toHaveBeenCalledWith("main-ui-1", { choice: "continue" });
    ws.close();
  });

  it("replays active main activity after reconnect but not after it clears", async () => {
    await server.stop();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-server-main-activity-reconnect-"));
    const mainRuntime = new TrackingMainRuntime();
    supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(dir), { mainRuntime });
    await supervisor.load();
    server = new AgentdServer({ port: 0, token: "test-token", supervisor });
    port = await server.start();

    await supervisor.route(context("inspect the active task"));
    mainRuntime.handle?.emit({ type: "tool", toolCallId: "tool-main-reconnect", name: "read", status: "running" });
    await waitUntil(() => supervisor.mainActiveActivity()?.toolCallId === "tool-main-reconnect");

    const connectRecordingEvents = async (): Promise<{ ws: WebSocket; events: EventEnvelope[] }> => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}?token=test-token`);
      const events: EventEnvelope[] = [];
      ws.on("message", (data) => events.push(JSON.parse(data.toString()) as EventEnvelope));
      await once(ws, "open");
      await waitUntil(() => events.some((event) => event.type === "hello"));
      return { ws, events };
    };

    const first = await connectRecordingEvents();
    await waitUntil(() => first.events.some((event) => event.type === "mainActivityUpdated" && event.activity?.toolCallId === "tool-main-reconnect"));
    first.ws.close();
    await once(first.ws, "close");

    const reconnected = await connectRecordingEvents();
    await waitUntil(() => reconnected.events.some((event) => event.type === "mainActivityUpdated" && event.activity?.toolCallId === "tool-main-reconnect"));

    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.mainActiveActivity() === undefined);
    await waitUntil(() => reconnected.events.some((event) => event.type === "mainActivityUpdated" && event.activity === undefined));
    reconnected.ws.close();
    await once(reconnected.ws, "close");

    const afterClear = await connectRecordingEvents();
    await sleep(25);
    expect(afterClear.events.filter((event) => event.type === "mainActivityUpdated")).toEqual([]);
    afterClear.ws.close();
  });

  it("includes the reloadPlugins command id on pluginsReloaded broadcasts", async () => {    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-reload-plugins", protocolVersion: PROTOCOL_VERSION, type: "reloadPlugins" }));
    const reloaded = await waitForEvent(ws, "pluginsReloaded");
    expect(reloaded).toMatchObject({ type: "pluginsReloaded", requestId: "cmd-reload-plugins" });
    ws.close();
  });

  it("wires the bundled npm command into the default package manager without persisting it", () => {
    const configuredSettings = SettingsManager.inMemory();
    const execPath = "/Applications/Picky.app/Contents/Resources/agentd-runtime/bin/node";
    const bundledNpmCli = "/Applications/Picky.app/Contents/Resources/agentd-runtime/lib/node_modules/npm/bin/npm-cli.js";
    const createPackageManager = vi.fn(({ settingsManager }) => {
      expect(settingsManager.getNpmCommand()).toEqual([
        execPath,
        "/Applications/Picky.app/Contents/Resources/agentd/application/npm-command-runner.js",
        "--timeout-ms",
        "90000",
        "--command-json",
        JSON.stringify([execPath, bundledNpmCli]),
        "--",
        "npm",
      ]);
      return {
        installAndPersist: async () => {},
        removeAndPersist: async () => false,
        checkAvailableUpdates: async () => [],
        update: async () => {},
        setProgressCallback: () => {},
      };
    });

    createDefaultPackageManager(
      { cwd: "/tmp/project", agentDir: "/tmp/picky-agent" },
      {
        createSettingsManager: () => configuredSettings,
        createPackageManager,
        execPath,
        fileExists: (path) => path === bundledNpmCli,
        npmCommandRunnerPath: "/Applications/Picky.app/Contents/Resources/agentd/application/npm-command-runner.js",
        npmCommandTimeoutMs: 90_000,
      },
    );

    expect(createPackageManager).toHaveBeenCalledOnce();
    expect(configuredSettings.getNpmCommand()).toBeUndefined();
  });

  it("routes setupPackage to Cron lifecycle reconciliation without mutating package settings", async () => {
    const installAndPersist = vi.fn();
    const reconcile = vi.fn(async () => ({ ok: true }));
    await server.stop();
    server = new AgentdServer({
      port: 0,
      token: "test-token",
      supervisor,
      getAgentDir: () => "/tmp/picky-agent",
      createPackageManager: () => ({
        installAndPersist,
        removeAndPersist: vi.fn(),
        checkAvailableUpdates: vi.fn(async () => []),
        update: vi.fn(),
        setProgressCallback: vi.fn(),
      }),
      createCronLifecycle: () => ({ reconcile, isLaunchAgentConfigured: async () => true, moveToBundledPi: async () => ({ status: "notNeeded" as const }) }),
    });
    port = await server.start();

    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({
      id: "cmd-package-setup",
      protocolVersion: PROTOCOL_VERSION,
      type: "setupPackage",
      source: "npm:@ryan_nookpi/pi-extension-cron",
    }));

    await expect(waitForEvent(ws, "packageOperationCompleted")).resolves.toMatchObject({
      requestId: "cmd-package-setup",
      operation: "setup",
      ok: true,
      packageChanged: false,
    });
    expect(installAndPersist).not.toHaveBeenCalled();
    expect(reconcile).toHaveBeenCalledWith({
      source: "npm:@ryan_nookpi/pi-extension-cron",
      agentDir: "/tmp/picky-agent",
      desiredState: "installed",
    });
    ws.close();
  });

  it("runs package installs through an injected manager and relays progress to the requester", async () => {
    let progressCallback: ((event: { type: "start"; action: "install"; source: string; message: string }) => void) | undefined;
    let resolveInstall: (() => void) | undefined;
    const installAndPersist = vi.fn(async (source: string) => {
      progressCallback?.({ type: "start", action: "install", source, message: `Installing ${source}...` });
      await new Promise<void>((resolve) => { resolveInstall = resolve; });
    });
    const flush = vi.fn(async () => {});

    await server.stop();
    server = new AgentdServer({
      port: 0,
      token: "test-token",
      supervisor,
      getAgentDir: () => "/tmp/picky-agent",
      createPackageManager: () => ({
        installAndPersist,
        removeAndPersist: vi.fn(),
        checkAvailableUpdates: vi.fn(async () => []),
        update: vi.fn(async () => {}),
        setProgressCallback: (callback) => { progressCallback = callback as typeof progressCallback; },
        flush,
      }),
    });
    port = await server.start();

    const { ws } = await connectWithHello();
    const received: EventEnvelope[] = [];
    ws.on("message", (data) => received.push(JSON.parse(data.toString()) as EventEnvelope));
    ws.send(JSON.stringify({ id: "cmd-package-install", protocolVersion: PROTOCOL_VERSION, type: "installPackage", source: "npm:@example/plugin" }));

    await waitUntil(() => received.some((event) => event.type === "packageOperationProgress"));
    expect(received.find((event) => event.type === "packageOperationProgress")).toMatchObject({
      type: "packageOperationProgress",
      requestId: "cmd-package-install",
      operation: "install",
      source: "npm:@example/plugin",
      message: "Installing npm:@example/plugin...",
    });
    resolveInstall?.();
    await waitUntil(() => received.some((event) => event.type === "packageOperationCompleted"));
    expect(received.find((event) => event.type === "packageOperationCompleted")).toMatchObject({
      type: "packageOperationCompleted",
      requestId: "cmd-package-install",
      operation: "install",
      source: "npm:@example/plugin",
      ok: true,
    });
    expect(installAndPersist).toHaveBeenCalledWith("npm:@example/plugin");
    expect(flush).toHaveBeenCalledOnce();
    ws.close();
  });

  it("returns package installation failures as completion events without crashing the daemon", async () => {
    await server.stop();
    server = new AgentdServer({
      port: 0,
      token: "test-token",
      supervisor,
      createPackageManager: () => ({
        installAndPersist: vi.fn(async () => { throw new Error("npm was not found"); }),
        removeAndPersist: vi.fn(),
        checkAvailableUpdates: vi.fn(async () => []),
        update: vi.fn(async () => {}),
        setProgressCallback: vi.fn(),
      }),
    });
    port = await server.start();

    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-package-failure", protocolVersion: PROTOCOL_VERSION, type: "installPackage", source: "npm:@example/plugin" }));
    await expect(waitForEvent(ws, "packageOperationCompleted")).resolves.toMatchObject({
      type: "packageOperationCompleted",
      requestId: "cmd-package-failure",
      operation: "install",
      source: "npm:@example/plugin",
      ok: false,
      errorMessage: "npm was not found",
    });
    ws.close();
  });

  it("returns available package update sources from an injected manager", async () => {
    const checkAvailableUpdates = vi.fn(async () => [{ source: "npm:@example/plugin" }]);

    await server.stop();
    server = new AgentdServer({
      port: 0,
      token: "test-token",
      supervisor,
      createPackageManager: () => ({
        installAndPersist: vi.fn(),
        removeAndPersist: vi.fn(),
        checkAvailableUpdates,
        update: vi.fn(),
        setProgressCallback: vi.fn(),
      }),
    });
    port = await server.start();

    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-package-updates", protocolVersion: PROTOCOL_VERSION, type: "checkPackageUpdates" }));

    await expect(waitForEvent(ws, "packageUpdatesAvailable")).resolves.toMatchObject({
      type: "packageUpdatesAvailable",
      commandId: "cmd-package-updates",
      sources: ["npm:@example/plugin"],
    });
    expect(checkAvailableUpdates).toHaveBeenCalledOnce();
    ws.close();
  });

  it("returns an empty update list when the package update check fails", async () => {
    await server.stop();
    server = new AgentdServer({
      port: 0,
      token: "test-token",
      supervisor,
      createPackageManager: () => ({
        installAndPersist: vi.fn(),
        removeAndPersist: vi.fn(),
        checkAvailableUpdates: vi.fn(async () => { throw new Error("npm registry unavailable"); }),
        update: vi.fn(),
        setProgressCallback: vi.fn(),
      }),
    });
    port = await server.start();

    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-package-updates-failure", protocolVersion: PROTOCOL_VERSION, type: "checkPackageUpdates" }));

    await expect(waitForEvent(ws, "packageUpdatesAvailable")).resolves.toMatchObject({
      commandId: "cmd-package-updates-failure",
      sources: [],
      failed: true,
    });
    ws.close();
  });

  it("serializes update checks and explicit package updates", async () => {
    const lifecycle: string[] = [];
    let releaseCheck: (() => void) | undefined;
    const checkAvailableUpdates = vi.fn(async () => {
      lifecycle.push("check:start");
      await new Promise<void>((resolve) => { releaseCheck = resolve; });
      lifecycle.push("check:end");
      return [{ source: "npm:@example/plugin" }];
    });
    const update = vi.fn(async (source: string) => { lifecycle.push(`update:${source}`); });

    await server.stop();
    server = new AgentdServer({
      port: 0,
      token: "test-token",
      supervisor,
      getAgentDir: () => "/tmp/picky-agent",
      createPackageManager: () => ({
        installAndPersist: vi.fn(),
        removeAndPersist: vi.fn(),
        checkAvailableUpdates,
        update,
        setProgressCallback: vi.fn(),
      }),
    });
    port = await server.start();

    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-package-check-serialized", protocolVersion: PROTOCOL_VERSION, type: "checkPackageUpdates" }));
    await waitUntil(() => releaseCheck !== undefined);
    ws.send(JSON.stringify({ id: "cmd-package-update-serialized", protocolVersion: PROTOCOL_VERSION, type: "updatePackage", source: "npm:@example/plugin" }));
    await sleep(20);
    expect(lifecycle).toEqual(["check:start"]);

    releaseCheck?.();
    await expect(waitForEvent(ws, "packageOperationCompleted")).resolves.toMatchObject({
      requestId: "cmd-package-update-serialized",
      operation: "update",
      source: "npm:@example/plugin",
      ok: true,
    });
    expect(lifecycle).toEqual(["check:start", "check:end", "update:npm:@example/plugin"]);
    ws.close();
  });

  it("returns explicit package update failures as completion events", async () => {
    await server.stop();
    server = new AgentdServer({
      port: 0,
      token: "test-token",
      supervisor,
      createPackageManager: () => ({
        installAndPersist: vi.fn(),
        removeAndPersist: vi.fn(),
        checkAvailableUpdates: vi.fn(async () => []),
        update: vi.fn(async () => { throw new Error("npm was not found"); }),
        setProgressCallback: vi.fn(),
      }),
    });
    port = await server.start();

    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-package-update-failure", protocolVersion: PROTOCOL_VERSION, type: "updatePackage", source: "npm:@example/plugin" }));

    await expect(waitForEvent(ws, "packageOperationCompleted")).resolves.toMatchObject({
      requestId: "cmd-package-update-failure",
      operation: "update",
      source: "npm:@example/plugin",
      ok: false,
      errorMessage: "npm was not found",
    });
    ws.close();
  });

  it("times out the requester but keeps the queue serialized until the underlying mutation exits", async () => {
    const lifecycle: string[] = [];
    let releaseFirstInstall: (() => void) | undefined;
    const installAndPersist = vi.fn(async (source: string) => {
      lifecycle.push(`start:${source}`);
      if (source === "npm:@example/stuck") {
        await new Promise<void>((resolve) => { releaseFirstInstall = resolve; });
      }
      lifecycle.push(`end:${source}`);
    });
    const flush = vi.fn(async () => {});

    await server.stop();
    server = new AgentdServer({
      port: 0,
      token: "test-token",
      supervisor,
      getAgentDir: () => "/tmp/picky-agent",
      packageOperationTimeoutMs: 20,
      createPackageManager: () => ({
        installAndPersist,
        removeAndPersist: vi.fn(),
        checkAvailableUpdates: vi.fn(async () => []),
        update: vi.fn(async () => {}),
        setProgressCallback: vi.fn(),
        flush,
      }),
    });
    port = await server.start();

    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-package-stuck", protocolVersion: PROTOCOL_VERSION, type: "installPackage", source: "npm:@example/stuck" }));
    await expect(waitForEvent(ws, "packageOperationCompleted")).resolves.toMatchObject({
      requestId: "cmd-package-stuck",
      ok: false,
      errorMessage: "Package operation timed out after 20ms",
    });

    ws.send(JSON.stringify({ id: "cmd-package-after-timeout", protocolVersion: PROTOCOL_VERSION, type: "installPackage", source: "npm:@example/next" }));
    await sleep(20);
    expect(lifecycle).toEqual(["start:npm:@example/stuck"]);
    expect(flush).not.toHaveBeenCalled();

    releaseFirstInstall?.();
    await expect(waitForEvent(ws, "packageOperationCompleted")).resolves.toMatchObject({
      requestId: "cmd-package-after-timeout",
      ok: true,
    });
    expect(lifecycle).toEqual([
      "start:npm:@example/stuck",
      "end:npm:@example/stuck",
      "start:npm:@example/next",
      "end:npm:@example/next",
    ]);
    expect(flush).toHaveBeenCalledOnce();
    ws.close();
  });

  it("cancels a timed-out package mutation before releasing the queue", async () => {
    const lifecycle: string[] = [];
    let releaseFirstInstall: (() => void) | undefined;
    const cancel = vi.fn(async () => {
      lifecycle.push("cancel:first");
      releaseFirstInstall?.();
    });

    await server.stop();
    server = new AgentdServer({
      port: 0,
      token: "test-token",
      supervisor,
      getAgentDir: () => "/tmp/picky-agent",
      packageOperationTimeoutMs: 20,
      createPackageManager: () => ({
        installAndPersist: async (source) => {
          lifecycle.push(`start:${source}`);
          if (source === "npm:@example/stuck") {
            await new Promise<void>((resolve) => { releaseFirstInstall = resolve; });
          }
          lifecycle.push(`end:${source}`);
        },
        removeAndPersist: vi.fn(),
        checkAvailableUpdates: vi.fn(async () => []),
        update: vi.fn(async () => {}),
        setProgressCallback: vi.fn(),
        cancel,
      }),
    });
    port = await server.start();

    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-package-cancel", protocolVersion: PROTOCOL_VERSION, type: "installPackage", source: "npm:@example/stuck" }));
    await expect(waitForEvent(ws, "packageOperationCompleted")).resolves.toMatchObject({
      requestId: "cmd-package-cancel",
      ok: false,
      errorMessage: "Package operation timed out after 20ms",
    });

    ws.send(JSON.stringify({ id: "cmd-package-after-cancel", protocolVersion: PROTOCOL_VERSION, type: "installPackage", source: "npm:@example/next" }));
    await expect(waitForEvent(ws, "packageOperationCompleted")).resolves.toMatchObject({
      requestId: "cmd-package-after-cancel",
      ok: true,
    });
    expect(cancel).toHaveBeenCalledOnce();
    expect(lifecycle).toEqual([
      "start:npm:@example/stuck",
      "cancel:first",
      "end:npm:@example/stuck",
      "start:npm:@example/next",
      "end:npm:@example/next",
    ]);
    ws.close();
  });

  it("cancels active package mutations and never starts queued work during shutdown", async () => {
    let releaseInstall: (() => void) | undefined;
    const startedSources: string[] = [];
    const cancel = vi.fn(async () => releaseInstall?.());
    const createPackageManager = vi.fn(() => ({
      installAndPersist: async (source: string) => {
        startedSources.push(source);
        if (source.endsWith("/active")) {
          await new Promise<void>((resolve) => { releaseInstall = resolve; });
        }
      },
      removeAndPersist: vi.fn(),
      checkAvailableUpdates: vi.fn(async () => []),
      update: vi.fn(async () => {}),
      setProgressCallback: vi.fn(),
      cancel,
    }));

    await server.stop();
    server = new AgentdServer({
      port: 0,
      token: "test-token",
      supervisor,
      getAgentDir: () => "/tmp/picky-agent",
      createPackageManager,
    });
    port = await server.start();

    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-package-shutdown-active", protocolVersion: PROTOCOL_VERSION, type: "installPackage", source: "git:example.invalid/active" }));
    await waitUntil(() => startedSources.length === 1);
    ws.send(JSON.stringify({ id: "cmd-package-shutdown-queued", protocolVersion: PROTOCOL_VERSION, type: "installPackage", source: "git:example.invalid/queued" }));
    await sleep(20);

    await server.stop();

    expect(cancel).toHaveBeenCalledOnce();
    expect(createPackageManager).toHaveBeenCalledOnce();
    expect(startedSources).toEqual(["git:example.invalid/active"]);
    ws.close();
  });

  it("returns a package failure when settings persistence reports an error", async () => {
    const settingsManager = SettingsManager.inMemory();
    vi.spyOn(settingsManager, "drainErrors").mockReturnValue([{
      scope: "global",
      error: new Error("settings are read-only"),
    }]);

    await server.stop();
    server = new AgentdServer({
      port: 0,
      token: "test-token",
      supervisor,
      createPackageManager: () => createDefaultPackageManager(
        { cwd: "/tmp/project", agentDir: "/tmp/picky-agent" },
        {
          createSettingsManager: () => settingsManager,
          createPackageManager: () => ({
            installAndPersist: async () => {},
            removeAndPersist: async () => false,
            checkAvailableUpdates: async () => [],
            update: async () => {},
            setProgressCallback: () => {},
          }),
        },
      ),
    });
    port = await server.start();

    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-package-persistence-failure", protocolVersion: PROTOCOL_VERSION, type: "installPackage", source: "npm:@example/plugin" }));
    await expect(waitForEvent(ws, "packageOperationCompleted")).resolves.toMatchObject({
      type: "packageOperationCompleted",
      requestId: "cmd-package-persistence-failure",
      operation: "install",
      source: "npm:@example/plugin",
      ok: false,
      errorMessage: "Failed to persist global settings: settings are read-only",
    });
    ws.close();
  });

  it("serializes concurrent package operations for the same agent directory", async () => {
    const lifecycle: string[] = [];
    let releaseFirstInstall: (() => void) | undefined;
    const installAndPersist = vi.fn(async (source: string) => {
      lifecycle.push(`start:${source}`);
      if (source === "npm:@example/first") {
        await new Promise<void>((resolve) => { releaseFirstInstall = resolve; });
      }
      lifecycle.push(`end:${source}`);
    });

    await server.stop();
    server = new AgentdServer({
      port: 0,
      token: "test-token",
      supervisor,
      getAgentDir: () => "/tmp/picky-agent",
      createPackageManager: () => ({
        installAndPersist,
        removeAndPersist: vi.fn(),
        checkAvailableUpdates: vi.fn(async () => []),
        update: vi.fn(async () => {}),
        setProgressCallback: vi.fn(),
      }),
    });
    port = await server.start();

    const { ws } = await connectWithHello();
    const received: EventEnvelope[] = [];
    ws.on("message", (data) => received.push(JSON.parse(data.toString()) as EventEnvelope));
    ws.send(JSON.stringify({ id: "cmd-package-first", protocolVersion: PROTOCOL_VERSION, type: "installPackage", source: "npm:@example/first" }));
    await waitUntil(() => releaseFirstInstall !== undefined);
    ws.send(JSON.stringify({ id: "cmd-package-second", protocolVersion: PROTOCOL_VERSION, type: "installPackage", source: "npm:@example/second" }));

    await sleep(20);
    expect(lifecycle).toEqual(["start:npm:@example/first"]);
    releaseFirstInstall?.();
    await waitUntil(() => received.filter((event) => event.type === "packageOperationCompleted").length === 2);

    expect(lifecycle).toEqual([
      "start:npm:@example/first",
      "end:npm:@example/first",
      "start:npm:@example/second",
      "end:npm:@example/second",
    ]);
    expect(received.filter((event) => event.type === "packageOperationCompleted")).toEqual(expect.arrayContaining([
      expect.objectContaining({ requestId: "cmd-package-first", ok: true }),
      expect.objectContaining({ requestId: "cmd-package-second", ok: true }),
    ]));
    ws.close();
  });

  it.each([undefined, false, true])("broadcasts mainTurnSettled with its contextId and final marker %s", async (isFinal) => {
    const { ws } = await connectWithHello();
    const pendingSettled = waitForEvent(ws, "mainTurnSettled");

    supervisor.emit("mainTurnSettled", "context-overlay-only-001", isFinal);

    await expect(pendingSettled).resolves.toMatchObject({
      type: "mainTurnSettled",
      contextId: "context-overlay-only-001",
      ...(isFinal === undefined ? {} : { isFinal }),
    });
    ws.close();
  });

  it("broadcasts progressive visual narration segment events in supervisor order", async () => {
    const { ws } = await connectWithHello();
    await registerDesktopApp(ws, "cmd-register-visual-narration");
    const identity = {
      contextId: "context-visual",
      contextGeneration: 1,
      turnToken: "main-turn-1",
      segmentId: "segment-1",
      ordinal: 0,
    };
    const visual = {
      kind: "point" as const,
      request: {
        id: "pointer-visual",
        contextId: "context-visual",
        contextGeneration: 1,
        x: 10,
        y: 20,
        screenBounds: { x: 0, y: 0, width: 100, height: 100 },
        screenshotSize: { width: 100, height: 100 },
      },
    };

    const prepared = waitForEvent(ws, "mainVisualNarrationSegmentPrepared");
    supervisor.emit("mainVisualNarrationSegmentPrepared", { identity, visual });
    await expect(prepared).resolves.toMatchObject({ type: "mainVisualNarrationSegmentPrepared", identity, visual });

    const sentence = waitForEvent(ws, "mainVisualNarrationSegmentSentence");
    supervisor.emit("mainVisualNarrationSegmentSentence", { identity, index: 0, text: "첫 문장.", replyKind: "main" });
    await expect(sentence).resolves.toMatchObject({ type: "mainVisualNarrationSegmentSentence", identity, index: 0, text: "첫 문장." });

    const committed = waitForEvent(ws, "mainVisualNarrationSegmentCommitted");
    supervisor.emit("mainVisualNarrationSegmentCommitted", { identity, text: "첫 문장.", sentenceCount: 1, replyKind: "main" });
    await expect(committed).resolves.toMatchObject({ type: "mainVisualNarrationSegmentCommitted", identity, sentenceCount: 1 });
    ws.close();
  });

  it("passes optional steer context through to the supervisor", async () => {
    const session = await supervisor.create(context("initial"));
    const steer = vi.spyOn(supervisor, "steer");
    const steerContext: PickyContextPacket = {
      ...context("visual steer"),
      id: "context-visual-steer",
      screenshots: [{ id: "shot-1", label: "Main", path: "/tmp/shot.png" }],
    };
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-steer", protocolVersion: PROTOCOL_VERSION, type: "steer", sessionId: session.id, text: "inspect this", context: steerContext, visualDslEnabled: true }));

    await waitUntil(() => steer.mock.calls.length > 0);

    expect(steer).toHaveBeenCalledWith(
      session.id,
      "inspect this",
      expect.objectContaining({ id: "context-visual-steer", screenshots: [expect.objectContaining({ path: "/tmp/shot.png" })] }),
      true,
    );
    ws.close();
  });

  it("sends the creations it receives to the Host, and keeps a pin on its own supervisor", async () => {
    const host = await withCreationHost();
    const createEmptyPickleSession = vi.spyOn(supervisor, "createEmptyPickleSession");
    const createPickleFromHandoff = vi.spyOn(supervisor, "createPickleFromHandoff");
    const pinPickleSession = vi.spyOn(supervisor, "pinPickleSession");
    const { ws } = await connectWithHello();
    trackEvents(ws);

    ws.send(JSON.stringify({ id: "cmd-empty-pickle", protocolVersion: PROTOCOL_VERSION, type: "createEmptyPickleSession", context: context("manual pickle"), notifyMainOnCompletion: true, notifyMacOSOnCompletion: true }));
    await waitUntil(() => createEmptyPickleSession.mock.calls.length === 1);
    ws.send(JSON.stringify({ id: "cmd-handoff-pickle", protocolVersion: PROTOCOL_VERSION, type: "createPickleFromHandoff", context: context("handoff pickle"), title: "Handoff", instructions: "Do it", cwd: "/tmp/product", notifyMainOnCompletion: true, notifyMacOSOnCompletion: true }));
    await waitUntil(() => createPickleFromHandoff.mock.calls.length === 1);
    ws.send(JSON.stringify({ id: "cmd-pin-pickle", protocolVersion: PROTOCOL_VERSION, type: "pinPickleSession", context: context("pin pickle") }));
    await waitUntil(() => pinPickleSession.mock.calls.length === 1);

    // The three commands settle independently, so pick the reply by command id instead of arrival order.
    await waitUntil(() => eventBuffers.get(ws)?.some((event) => event.type === "pickleSessionUpdated" && (event as { commandId?: string }).commandId === "cmd-handoff-pickle") === true);
    const handoffReply = eventBuffers.get(ws)?.find((event) => event.type === "pickleSessionUpdated" && (event as { commandId?: string }).commandId === "cmd-handoff-pickle");
    expect(handoffReply).toMatchObject({ commandId: "cmd-handoff-pickle", session: { title: "Handoff" } });

    // The Host got both creations with the client's own notification choices; the stand-in made them on the supervisor.
    expect(host.requests).toMatchObject([
      { context: { id: "context-manual pickle" }, empty: true, notifyMainOnCompletion: true, notifyMacOSOnCompletion: true },
      { context: { id: "context-handoff pickle" }, title: "Handoff", instructions: "Do it", cwd: "/tmp/product", notifyMainOnCompletion: true, notifyMacOSOnCompletion: true },
    ]);
    expect(createEmptyPickleSession).toHaveBeenCalledWith(expect.objectContaining({ id: "context-manual pickle" }), true, true);
    expect(createPickleFromHandoff).toHaveBeenCalledWith(expect.objectContaining({ id: "context-handoff pickle" }), { title: "Handoff", instructions: "Do it", cwd: "/tmp/product", notifyMainOnCompletion: true, notifyMacOSOnCompletion: true });
    expect(pinPickleSession).toHaveBeenCalledWith(expect.objectContaining({ id: "context-pin pickle" }), undefined);
    ws.close();
  });

  it("builds a duplicate under the child's own session id from the named source, and refuses a copy named for another session or sent to the primary", async () => {
    const duplicatePickleSession = vi.spyOn(supervisor, "duplicatePickleSession").mockResolvedValue(makeSession({ id: "session-copy" }));
    const { ws: primaryWs } = await connectWithHello();
    trackEvents(primaryWs);
    primaryWs.send(JSON.stringify({ id: "cmd-primary", protocolVersion: PROTOCOL_VERSION, type: "duplicatePickleSession", sessionId: "session-copy", sourceSessionId: "session-source" }));
    await waitUntil(() => eventBuffers.get(primaryWs)?.some((event) => (event as { commandId?: string }).commandId === "cmd-primary") === true);
    expect(eventBuffers.get(primaryWs)?.find((event) => (event as { commandId?: string }).commandId === "cmd-primary")).toMatchObject({ type: "error", message: expect.stringContaining("client-chosen") });
    primaryWs.close();

    await server.stop();
    server = new AgentdServer({ port: 0, token: "test-token", supervisor, instance: { pid: 4242, mode: "child", sessionId: "session-copy" } });
    port = await server.start();
    const { ws } = await connectWithHello();
    trackEvents(ws);
    ws.send(JSON.stringify({ id: "cmd-other", protocolVersion: PROTOCOL_VERSION, type: "duplicatePickleSession", sessionId: "session-other", sourceSessionId: "session-source" }));
    await waitUntil(() => eventBuffers.get(ws)?.some((event) => (event as { commandId?: string }).commandId === "cmd-other") === true);
    expect(eventBuffers.get(ws)?.find((event) => (event as { commandId?: string }).commandId === "cmd-other")).toMatchObject({ type: "error", message: expect.stringContaining("session-copy") });
    expect(duplicatePickleSession).not.toHaveBeenCalled();

    ws.send(JSON.stringify({ id: "cmd-own", protocolVersion: PROTOCOL_VERSION, type: "duplicatePickleSession", sessionId: "session-copy", sourceSessionId: "session-source" }));
    await waitUntil(() => duplicatePickleSession.mock.calls.length === 1);
    expect(duplicatePickleSession).toHaveBeenCalledWith("session-source");
    ws.close();
  });

  it("lets a child create its own named empty Pickle, and rejects a name that is not the session it hosts", async () => {
    await server.stop();
    server = new AgentdServer({ port: 0, token: "test-token", supervisor, instance: { pid: 4242, mode: "child", sessionId: "session-child" } });
    port = await server.start();
    const createEmptyPickleSession = vi.spyOn(supervisor, "createEmptyPickleSession").mockResolvedValue(makeSession({ id: "session-child" }));
    const { ws } = await connectWithHello();
    trackEvents(ws);

    ws.send(JSON.stringify({ id: "cmd-other", protocolVersion: PROTOCOL_VERSION, type: "createEmptyPickleSession", sessionId: "session-other", context: context("manual pickle") }));
    await waitUntil(() => eventBuffers.get(ws)?.some((event) => (event as { commandId?: string }).commandId === "cmd-other") === true);
    expect(eventBuffers.get(ws)?.find((event) => (event as { commandId?: string }).commandId === "cmd-other")).toMatchObject({ type: "error", message: expect.stringContaining("session-child") });
    expect(createEmptyPickleSession).not.toHaveBeenCalled();

    ws.send(JSON.stringify({ id: "cmd-own", protocolVersion: PROTOCOL_VERSION, type: "createEmptyPickleSession", sessionId: "session-child", context: context("manual pickle") }));
    ws.send(JSON.stringify({ id: "cmd-unnamed", protocolVersion: PROTOCOL_VERSION, type: "createEmptyPickleSession", context: context("manual pickle") }));
    await waitUntil(() => createEmptyPickleSession.mock.calls.length === 2);
    ws.close();
  });

  it("rejects a session id on createEmptyPickleSession at the primary, which creates Pickles under ids it generates", async () => {
    const createEmptyPickleSession = vi.spyOn(supervisor, "createEmptyPickleSession");
    const { ws } = await connectWithHello();
    trackEvents(ws);
    ws.send(JSON.stringify({ id: "cmd-named", protocolVersion: PROTOCOL_VERSION, type: "createEmptyPickleSession", sessionId: "session-chosen", context: context("manual pickle") }));
    await waitUntil(() => eventBuffers.get(ws)?.some((event) => (event as { commandId?: string }).commandId === "cmd-named") === true);
    expect(eventBuffers.get(ws)?.find((event) => (event as { commandId?: string }).commandId === "cmd-named")).toMatchObject({ type: "error", message: expect.stringContaining("client-chosen") });
    expect(createEmptyPickleSession).not.toHaveBeenCalled();
    ws.close();
  });

  it("lets a child create its own named handoff Pickle, and rejects a name that is not the session it hosts", async () => {
    await server.stop();
    server = new AgentdServer({ port: 0, token: "test-token", supervisor, instance: { pid: 4242, mode: "child", sessionId: "session-child" } });
    port = await server.start();
    const createPickleFromHandoff = vi.spyOn(supervisor, "createPickleFromHandoff").mockResolvedValue(makeSession({ id: "session-child" }));
    const { ws } = await connectWithHello();
    trackEvents(ws);
    const handoff = { protocolVersion: PROTOCOL_VERSION, type: "createPickleFromHandoff", context: context("handoff pickle"), title: "Handoff", instructions: "Continue" };

    ws.send(JSON.stringify({ id: "cmd-other", ...handoff, sessionId: "session-other" }));
    await waitUntil(() => eventBuffers.get(ws)?.some((event) => (event as { commandId?: string }).commandId === "cmd-other") === true);
    expect(eventBuffers.get(ws)?.find((event) => (event as { commandId?: string }).commandId === "cmd-other")).toMatchObject({ type: "error", message: expect.stringContaining("session-child") });
    expect(createPickleFromHandoff).not.toHaveBeenCalled();

    ws.send(JSON.stringify({ id: "cmd-own", ...handoff, sessionId: "session-child" }));
    ws.send(JSON.stringify({ id: "cmd-unnamed", ...handoff }));
    await waitUntil(() => createPickleFromHandoff.mock.calls.length === 2);
    ws.close();
  });

  it("rejects a session id on createPickleFromHandoff at the primary, which creates Pickles under ids it generates", async () => {
    const createPickleFromHandoff = vi.spyOn(supervisor, "createPickleFromHandoff");
    const { ws } = await connectWithHello();
    trackEvents(ws);
    ws.send(JSON.stringify({ id: "cmd-named", protocolVersion: PROTOCOL_VERSION, type: "createPickleFromHandoff", sessionId: "session-chosen", context: context("handoff pickle"), title: "Handoff", instructions: "Continue" }));
    await waitUntil(() => eventBuffers.get(ws)?.some((event) => (event as { commandId?: string }).commandId === "cmd-named") === true);
    expect(eventBuffers.get(ws)?.find((event) => (event as { commandId?: string }).commandId === "cmd-named")).toMatchObject({ type: "error", message: expect.stringContaining("client-chosen") });
    expect(createPickleFromHandoff).not.toHaveBeenCalled();
    ws.close();
  });

  it("routes external push-to-talk control through a capable app client and acks the CLI", async () => {
    const ignored = await connectWithHello();
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-ptt", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pushToTalkControl"] }));
    await waitForRegisteredCapability("pushToTalkControl");

    const cli = await connectWithHello();
    cli.ws.send(JSON.stringify({ id: "cmd-ptt-press", protocolVersion: PROTOCOL_VERSION, type: "controlPushToTalkFromExternal", action: "press" }));

    const request = await nextEvent(app.ws);
    expect(request).toMatchObject({ type: "pushToTalkControlRequested", action: "press" });
    if (request.type !== "pushToTalkControlRequested") throw new Error("expected ptt request");
    await expect(nextEventWithin(ignored.ws, 50)).resolves.toBeUndefined();

    app.ws.send(JSON.stringify({ id: "cmd-complete-ptt", protocolVersion: PROTOCOL_VERSION, type: "completePushToTalkControlRequest", requestId: request.requestId }));

    const ack = await nextEvent(cli.ws);
    expect(ack).toMatchObject({ type: "pushToTalkControlAck", commandId: "cmd-ptt-press", action: "press" });
    ignored.ws.close();
    app.ws.close();
    cli.ws.close();
  });

  it("rejects external push-to-talk control when no capable app is connected", async () => {
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-ptt-release", protocolVersion: PROTOCOL_VERSION, type: "controlPushToTalkFromExternal", action: "release" }));
    const error = await nextEvent(ws);
    expect(error).toMatchObject({ type: "error", commandId: "cmd-ptt-release" });
    if (error.type === "error") expect(error.message).toContain("push-to-talk control unavailable");
    ws.close();
  });

  it("tells a client that asks what the main agent is doing: its name, whether it works, and the question it waits on", async () => {
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-main-status", protocolVersion: PROTOCOL_VERSION, type: "getMainAgentStatus" }));
    await expect(waitForEvent(ws, "mainAgentStatus")).resolves.toMatchObject({ commandId: "cmd-main-status", name: supervisor.mainAgentDisplayName(), working: false, tasks: [], decisions: [] });

    vi.spyOn(supervisor, "mainActiveActivity").mockReturnValue({ kind: "thinking" });
    vi.spyOn(supervisor, "mainPendingExtensionUi").mockReturnValue({ id: "main-ui-1", sessionId: "picky-main", method: "askUserQuestion", title: "Which branch?", createdAt: "2026-11-26T00:00:00.000Z" });
    ws.send(JSON.stringify({ id: "cmd-main-status-busy", protocolVersion: PROTOCOL_VERSION, type: "getMainAgentStatus" }));
    const busy = await waitForEvent(ws, "mainAgentStatus");
    expect(busy).toMatchObject({ commandId: "cmd-main-status-busy", working: true, pendingQuestion: { requestId: "main-ui-1", method: "askUserQuestion", title: "Which branch?", askedAt: "2026-11-26T00:00:00.000Z" } });
    ws.close();
  });

  it("carries an app control request to the app that holds appControl and returns its answer", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-app-control", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["appControl"] }));
    await waitForRegisteredCapability("appControl");
    const abortMainAgent = vi.spyOn(supervisor, "abortMainAgent");
    const cli = await connectWithHello();

    cli.ws.send(JSON.stringify({ id: "cmd-open", protocolVersion: PROTOCOL_VERSION, type: "runAppControl", action: "open", target: "picky://pickle/session-1" }));
    const request = await waitForEvent(app.ws, "appControlRequested");
    expect(request).toMatchObject({ action: "open", target: "picky://pickle/session-1" });
    if (request.type !== "appControlRequested") throw new Error("expected an app control request");
    app.ws.send(JSON.stringify({ id: "cmd-complete-open", protocolVersion: PROTOCOL_VERSION, type: "completeAppControl", requestId: request.requestId }));
    await expect(waitForEvent(cli.ws, "appControlResult")).resolves.toMatchObject({ commandId: "cmd-open", action: "open", handledBy: "app" });

    // The app's refusal reaches the CLI with the app's code.
    cli.ws.send(JSON.stringify({ id: "cmd-open-gone", protocolVersion: PROTOCOL_VERSION, type: "runAppControl", action: "open", target: "picky://pickle/gone" }));
    const refused = await waitForEvent(app.ws, "appControlRequested");
    if (refused.type !== "appControlRequested") throw new Error("expected an app control request");
    app.ws.send(JSON.stringify({ id: "cmd-complete-gone", protocolVersion: PROTOCOL_VERSION, type: "completeAppControl", requestId: refused.requestId, errorCode: "APP_CONTROL_TARGET_NOT_FOUND", errorMessage: "No Pickle with that id" }));
    await expect(waitForEvent(cli.ws, "error")).resolves.toMatchObject({ commandId: "cmd-open-gone", code: "APP_CONTROL_TARGET_NOT_FOUND", message: "No Pickle with that id" });

    // With the app there, stopping is the app's: it settles its speech and sends the abort itself.
    cli.ws.send(JSON.stringify({ id: "cmd-stop", protocolVersion: PROTOCOL_VERSION, type: "runAppControl", action: "stopMain" }));
    const stop = await waitForEvent(app.ws, "appControlRequested");
    if (stop.type !== "appControlRequested") throw new Error("expected an app control request");
    expect(stop).toMatchObject({ action: "stopMain" });
    expect("target" in stop).toBe(false);
    app.ws.send(JSON.stringify({ id: "cmd-complete-stop", protocolVersion: PROTOCOL_VERSION, type: "completeAppControl", requestId: stop.requestId }));
    await expect(waitForEvent(cli.ws, "appControlResult")).resolves.toMatchObject({ commandId: "cmd-stop", handledBy: "app" });
    expect(abortMainAgent).not.toHaveBeenCalled();
    app.ws.close();
    cli.ws.close();
  });

  it("stops and resets the main agent itself when no desktop app is connected, and refuses to open a window", async () => {
    const abortMainAgent = vi.spyOn(supervisor, "abortMainAgent");
    const { ws } = await connectWithHello();

    ws.send(JSON.stringify({ id: "cmd-stop-alone", protocolVersion: PROTOCOL_VERSION, type: "runAppControl", action: "stopMain" }));
    await expect(waitForEvent(ws, "appControlResult")).resolves.toMatchObject({ commandId: "cmd-stop-alone", action: "stopMain", handledBy: "daemon" });
    expect(abortMainAgent).toHaveBeenCalledTimes(1);

    // A new conversation without the app is the daemon's reset, announced to every client like `resetMainAgent`.
    ws.send(JSON.stringify({ id: "cmd-new-alone", protocolVersion: PROTOCOL_VERSION, type: "runAppControl", action: "newMainConversation" }));
    await expect(waitForEvent(ws, "mainMessagesSnapshot")).resolves.toMatchObject({ messages: [] });
    await expect(waitForEvent(ws, "appControlResult")).resolves.toMatchObject({ commandId: "cmd-new-alone", action: "newMainConversation", handledBy: "daemon" });

    ws.send(JSON.stringify({ id: "cmd-open-alone", protocolVersion: PROTOCOL_VERSION, type: "runAppControl", action: "open", target: "picky://hub/meetings" }));
    await expect(waitForEvent(ws, "error")).resolves.toMatchObject({ commandId: "cmd-open-alone", code: "APP_CONTROL_UNAVAILABLE" });

    // A request that does not fit its action is refused before anything is asked or stopped.
    ws.send(JSON.stringify({ id: "cmd-open-nothing", protocolVersion: PROTOCOL_VERSION, type: "runAppControl", action: "open" }));
    await expect(waitForEvent(ws, "error")).resolves.toMatchObject({ commandId: "cmd-open-nothing", code: "APP_CONTROL_TARGET_REQUIRED" });
    ws.send(JSON.stringify({ id: "cmd-stop-target", protocolVersion: PROTOCOL_VERSION, type: "runAppControl", action: "stopMain", target: "picky://hub" }));
    await expect(waitForEvent(ws, "error")).resolves.toMatchObject({ commandId: "cmd-stop-target", code: "APP_CONTROL_TARGET_UNEXPECTED" });
    expect(abortMainAgent).toHaveBeenCalledTimes(1);
    ws.close();
  });

  it("falls back to the daemon's own stop when the app leaves before it answers", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-app-control", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["appControl"] }));
    await waitForRegisteredCapability("appControl");
    const abortMainAgent = vi.spyOn(supervisor, "abortMainAgent");
    const cli = await connectWithHello();

    cli.ws.send(JSON.stringify({ id: "cmd-stop-leaving", protocolVersion: PROTOCOL_VERSION, type: "runAppControl", action: "stopMain" }));
    await waitForEvent(app.ws, "appControlRequested");
    app.ws.close();

    await expect(waitForEvent(cli.ws, "appControlResult")).resolves.toMatchObject({ commandId: "cmd-stop-leaving", handledBy: "daemon" });
    expect(abortMainAgent).toHaveBeenCalledTimes(1);
    cli.ws.close();
  });

  it("fails a request the app does not answer in time, without stopping the main agent itself", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-app-control", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["appControl"] }));
    await waitForRegisteredCapability("appControl");
    const abortMainAgent = vi.spyOn(supervisor, "abortMainAgent");
    const cli = await connectWithHello();
    // The error can arrive while the clock is advanced, before the wait below starts listening.
    trackEvents(cli.ws);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    try {
      cli.ws.send(JSON.stringify({ id: "cmd-stop-slow", protocolVersion: PROTOCOL_VERSION, type: "runAppControl", action: "stopMain" }));
      await waitForEvent(app.ws, "appControlRequested");
      await vi.advanceTimersByTimeAsync(20_000);
    } finally {
      vi.useRealTimers();
    }
    await expect(waitForEvent(cli.ws, "error")).resolves.toMatchObject({ commandId: "cmd-stop-slow", code: "APP_CONTROL_TIMEOUT" });
    expect(abortMainAgent).not.toHaveBeenCalled();
    app.ws.close();
    cli.ws.close();
  });

  it("neither stops nor resets the main agent itself for a request pending when the daemon stops", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-app-control", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["appControl"] }));
    await waitForRegisteredCapability("appControl");
    const abortMainAgent = vi.spyOn(supervisor, "abortMainAgent");
    const resetMainAgent = vi.spyOn(supervisor, "resetMainAgent");
    const cli = await connectWithHello();

    cli.ws.send(JSON.stringify({ id: "cmd-stop-closing", protocolVersion: PROTOCOL_VERSION, type: "runAppControl", action: "stopMain" }));
    cli.ws.send(JSON.stringify({ id: "cmd-new-closing", protocolVersion: PROTOCOL_VERSION, type: "runAppControl", action: "newMainConversation" }));
    await waitForEvent(app.ws, "appControlRequested");
    await waitForEvent(app.ws, "appControlRequested");
    await server.stop();
    await sleep(50);
    expect(abortMainAgent).not.toHaveBeenCalled();
    expect(resetMainAgent).not.toHaveBeenCalled();

    server = new AgentdServer({ port: 0, token: "test-token", supervisor });
    port = await server.start();
  });

  it("round-trips list, get, and set settings commands through the settings-capable app", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({
      id: "cmd-register-settings",
      protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities",
      capabilities: ["settingsControl"],
    }));
    await waitForRegisteredCapability("settingsControl");
    const cli = await connectWithHello();

    for (const command of [
      { id: "cmd-settings-list", type: "listPickySettings" },
      { id: "cmd-settings-get", type: "getPickySettings", key: "cursor.visible" },
      { id: "cmd-settings-set", type: "setPickySettings", key: "hud.dockVisible", value: true, toggle: false, displayId: "display-1", caller: "mainAgent" },
    ]) {
      cli.ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, ...command }));
      const request = await waitForEvent(app.ws, "pickySettingsRequested");
      expect(request).toMatchObject({
        type: "pickySettingsRequested",
        action: command.type === "listPickySettings" ? "list" : command.type === "getPickySettings" ? "get" : "set",
      });
      if (command.type === "setPickySettings") {
        expect(request).toMatchObject({ key: "hud.dockVisible", value: true, displayId: "display-1", caller: "mainAgent" });
      }
      if (request.type !== "pickySettingsRequested") throw new Error("expected settings request");
      app.ws.send(JSON.stringify({
        id: `complete-${command.id}`,
        protocolVersion: PROTOCOL_VERSION,
        type: "completePickySettingsRequest",
        requestId: request.requestId,
        result: command.type === "listPickySettings"
          ? { entries: [{ key: "cursor.visible", currentValue: true }] }
          : command.type === "getPickySettings"
            ? { key: "cursor.visible", value: true }
            : { key: "hud.dockVisible", value: true, persisted: true, applied: true, restartRequired: false, revision: 1 },
      }));
      const ack = await waitForEvent(cli.ws, "pickySettingsAck");
      expect(ack).toMatchObject({ type: "pickySettingsAck", commandId: command.id });
    }
    app.ws.close();
    cli.ws.close();
  });

  it("hands a CLI feedback report to the feedback-capable app and returns the app's job id", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-feedback", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["feedback"] }));
    await waitForRegisteredCapability("feedback");
    const cli = await connectWithHello();

    cli.ws.send(JSON.stringify({
      protocolVersion: PROTOCOL_VERSION,
      id: "cmd-feedback",
      type: "submitFeedback",
      caller: "mainAgent",
      category: "bug",
      message: "Dock froze after the Pickle finished",
      diagnostics: "logsOnly",
      attachmentPaths: ["/tmp/dock.png"],
    }));
    const request = await waitForEvent(app.ws, "feedbackSubmissionRequested");
    expect(request).toMatchObject({ category: "bug", message: "Dock froze after the Pickle finished", diagnostics: "logsOnly", attachmentPaths: ["/tmp/dock.png"], caller: "mainAgent" });
    if (request.type !== "feedbackSubmissionRequested") throw new Error("expected feedback request");
    app.ws.send(JSON.stringify({ id: "cmd-complete-feedback", protocolVersion: PROTOCOL_VERSION, type: "completeFeedbackSubmission", requestId: request.requestId, feedbackId: "job-1" }));
    await expect(waitForEvent(cli.ws, "feedbackSubmissionAck")).resolves.toMatchObject({ commandId: "cmd-feedback", feedbackId: "job-1" });

    // The app's refusal reaches the CLI with its code.
    cli.ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "cmd-feedback-2", type: "submitFeedback", category: "idea", message: "Pin Pickles", diagnostics: "off" }));
    const second = await waitForEvent(app.ws, "feedbackSubmissionRequested");
    if (second.type !== "feedbackSubmissionRequested") throw new Error("expected feedback request");
    expect(second.attachmentPaths).toEqual([]);
    app.ws.send(JSON.stringify({ id: "cmd-complete-feedback-2", protocolVersion: PROTOCOL_VERSION, type: "completeFeedbackSubmission", requestId: second.requestId, errorCode: "FEEDBACK_NOT_CONFIGURED", errorMessage: "Feedback is not set up" }));
    await expect(waitForEvent(cli.ws, "error")).resolves.toMatchObject({ commandId: "cmd-feedback-2", code: "FEEDBACK_NOT_CONFIGURED" });
    app.ws.close();
    cli.ws.close();
  });

  it("refuses a CLI feedback report when no feedback-capable app is connected", async () => {
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "cmd-feedback-alone", type: "submitFeedback", category: "bug", message: "x", diagnostics: "off" }));
    await expect(waitForEvent(ws, "error")).resolves.toMatchObject({ commandId: "cmd-feedback-alone", code: "APP_FEEDBACK_UNAVAILABLE" });
    ws.close();
  });

  it("runs a device control request through the app that holds the deviceControl capability", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-device", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["deviceControl"] }));
    await waitForRegisteredCapability("deviceControl");
    const cli = await connectWithHello();

    cli.ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "cmd-device-status", type: "getDeviceControlStatus" }));
    await expect(waitForEvent(cli.ws, "deviceControlStatus")).resolves.toMatchObject({ commandId: "cmd-device-status", appConnected: true });

    cli.ws.send(JSON.stringify({
      protocolVersion: PROTOCOL_VERSION,
      id: "cmd-device-run",
      type: "runDeviceControl",
      request: { steps: [{ op: "snapshot", app: "com.apple.TextEdit" }], caller: { surface: "tool", origin: "desktop", label: "forged" } },
    }));
    const request = await waitForEvent(app.ws, "deviceControlRequested");
    if (request.type !== "deviceControlRequested") throw new Error("expected device control request");
    expect(request.request).toEqual({
      version: 1,
      caller: { surface: "cli", origin: "external" },
      steps: [{ op: "snapshot", app: "com.apple.TextEdit" }],
      limits: { maxDurationMs: 60_000 },
    });

    const result = { status: "completed", steps: [{ index: 0, op: "snapshot", dispatched: false, effect: "observed", retrySafe: true, elapsedMs: 3, snapshot: "w1:s00000001:1 window" }] };
    app.ws.send(JSON.stringify({ id: "cmd-device-complete", protocolVersion: PROTOCOL_VERSION, type: "completeDeviceControl", requestId: request.requestId, result }));
    await expect(waitForEvent(cli.ws, "deviceControlResult")).resolves.toMatchObject({ commandId: "cmd-device-run", result });
    app.ws.close();
    cli.ws.close();
  });

  it("lets a main agent run that came from the phone reach the app, stamped as a remote caller", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-device-remote", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["deviceControl"] }));
    await waitForRegisteredCapability("deviceControl");
    // The coordinator's own tracking of a phone turn is covered with the real supervisor in main-task-completion-delivery.test.ts.
    vi.spyOn(supervisor, "isMainTurnRemote").mockReturnValue(true);
    const main = createPickyCliCallerBinding("picky");
    main.bindPiSession("pi-main-remote");
    const cli = await connectWithHello();

    try {
      cli.ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "cmd-run-remote", type: "runDeviceControl", request: { steps: [{ op: "snapshot", app: "com.apple.TextEdit" }] }, callerContext: main.current() }));
      const request = await waitForEvent(app.ws, "deviceControlRequested");
      if (request.type !== "deviceControlRequested") throw new Error("expected device control request");
      expect(request.request.caller).toMatchObject({ surface: "cli", origin: "remote", sessionId: "picky" });

      const result = { status: "completed", steps: [{ index: 0, op: "snapshot", dispatched: false, effect: "observed", retrySafe: true, elapsedMs: 3 }] };
      app.ws.send(JSON.stringify({ id: "cmd-remote-complete", protocolVersion: PROTOCOL_VERSION, type: "completeDeviceControl", requestId: request.requestId, result }));
      await expect(waitForEvent(cli.ws, "deviceControlResult")).resolves.toMatchObject({ commandId: "cmd-run-remote", result });
    } finally {
      main.dispose();
      app.ws.close();
      cli.ws.close();
    }
  });

  it("says in the main agent's identity whether its current turn came from the phone, and says nothing for a Mac turn", async () => {
    const main = createPickyCliCallerBinding("picky");
    main.bindPiSession("pi-main-identity");
    const cli = await connectWithHello();
    try {
      const identityOf = async (id: string) => {
        cli.ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id, type: "whoami", callerContext: main.current() }));
        const event = await waitForEvent(cli.ws, "cliIdentity");
        if (event.type !== "cliIdentity") throw new Error("expected cliIdentity");
        return event.identity;
      };
      const remote = vi.spyOn(supervisor, "isMainTurnRemote");

      remote.mockReturnValue(false);
      expect(await identityOf("cmd-whoami-mac")).not.toHaveProperty("remote");

      remote.mockReturnValue(true);
      expect(await identityOf("cmd-whoami-phone")).toMatchObject({ kind: "picky", id: "picky", remote: true });
    } finally {
      main.dispose();
      cli.ws.close();
    }
  });

  it("posts the app's main question to every client, answers the asking command with the answer from another client, and settles it", async () => {
    const app = await connectWithHello();
    const phone = await connectWithHello();
    const request = { id: "app-q-1", sessionId: "picky", method: "askUserQuestion", title: "Allow Picky to operate Notes?", questions: [], createdAt: "2026-05-01T00:00:00.000Z" };

    app.ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "cmd-ask-main", type: "askMainQuestion", request }));
    await expect(waitForEvent(phone.ws, "mainExtensionUiRequested")).resolves.toMatchObject({ request: { id: "app-q-1", method: "askUserQuestion" } });

    const answer = { answers: [{ choice: "allow" }] };
    phone.ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "cmd-phone-answer", type: "answerMainExtensionUi", requestId: "app-q-1", value: answer }));

    await expect(waitForEvent(app.ws, "mainQuestionAnswered")).resolves.toMatchObject({ commandId: "cmd-ask-main", requestId: "app-q-1", value: answer });
    await expect(waitForEvent(phone.ws, "mainExtensionUiCancelled")).resolves.toMatchObject({ requestId: "app-q-1" });
    expect(supervisor.mainPendingExtensionUi()).toBeUndefined();
    app.ws.close();
    phone.ws.close();
  });

  it("answers a second main question with cancelled at once, and withdraws the first when its socket closes", async () => {
    const first = await connectWithHello();
    const second = await connectWithHello();
    const ask = (id: string) => ({ id, sessionId: "picky", method: "askUserQuestion", questions: [], createdAt: "2026-05-01T00:00:00.000Z" });

    first.ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "cmd-ask-first", type: "askMainQuestion", request: ask("app-q-first") }));
    await waitForEvent(second.ws, "mainExtensionUiRequested");
    second.ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "cmd-ask-second", type: "askMainQuestion", request: ask("app-q-second") }));
    await expect(waitForEvent(second.ws, "mainQuestionAnswered")).resolves.toMatchObject({ commandId: "cmd-ask-second", value: { cancelled: true } });
    expect(supervisor.mainPendingExtensionUi()).toMatchObject({ id: "app-q-first" });

    first.ws.close();
    await expect(waitForEvent(second.ws, "mainExtensionUiCancelled")).resolves.toMatchObject({ requestId: "app-q-first" });
    expect(supervisor.mainPendingExtensionUi()).toBeUndefined();
    second.ws.close();
  });

  it("withdraws a main question on request and tells the asking command it was cancelled", async () => {
    const { ws } = await connectWithHello();
    const request = { id: "app-q-w", sessionId: "picky", method: "askUserQuestion", questions: [], createdAt: "2026-05-01T00:00:00.000Z" };

    ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "cmd-ask-w", type: "askMainQuestion", request }));
    await waitForEvent(ws, "mainExtensionUiRequested");
    ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "cmd-withdraw-w", type: "withdrawMainQuestion", requestId: "app-q-w" }));

    await expect(waitForEvent(ws, "mainQuestionAnswered")).resolves.toMatchObject({ commandId: "cmd-ask-w", requestId: "app-q-w", value: { cancelled: true } });
    expect(supervisor.mainPendingExtensionUi()).toBeUndefined();
    ws.close();
  });

  it("stops a device run the main agent started when its turn ends early, and leaves another session's run alone", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-device-main", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["deviceControl"] }));
    await waitForRegisteredCapability("deviceControl");
    const main = createPickyCliCallerBinding("picky");
    const pickle = createPickyCliCallerBinding("pickle-keep");
    main.bindPiSession("pi-main");
    pickle.bindPiSession("pi-pickle");
    const cli = await connectWithHello();
    const run = (id: string, callerContext: unknown) => cli.ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id, type: "runDeviceControl", request: { steps: [{ op: "snapshot", app: "com.apple.TextEdit" }] }, callerContext }));

    try {
      run("cmd-run-main", main.current());
      run("cmd-run-pickle", pickle.current());
      const requested = [await waitForEvent(app.ws, "deviceControlRequested"), await waitForEvent(app.ws, "deviceControlRequested")];
      expect(requested).toHaveLength(2);

      // Not a cancel command: a turn that newer input interrupts, or a reset, ends the same way.
      supervisor.emit("mainTurnInterrupted");

      const mainRequest = requested.find((event) => event.type === "deviceControlRequested" && event.request.caller.sessionId === "picky");
      await expect(waitForEvent(cli.ws, "deviceControlResult")).resolves.toMatchObject({ commandId: "cmd-run-main", result: { status: "stopped", steps: [{ next: "cancelled" }] } });
      await expect(waitForEvent(app.ws, "deviceControlCancelled")).resolves.toMatchObject({ requestId: mainRequest?.type === "deviceControlRequested" ? mainRequest.requestId : "" });
      // The Pickle's run is still waiting for the app until its own turn ends.
      await sleep(100);
      expect(eventBuffers.get(cli.ws)?.some((event) => event.type === "deviceControlResult")).toBe(false);

      supervisor.emit("sessionTurnInterrupted", "pickle-keep");
      await expect(waitForEvent(cli.ws, "deviceControlResult")).resolves.toMatchObject({ commandId: "cmd-run-pickle", result: { status: "stopped", steps: [{ next: "cancelled" }] } });
    } finally {
      main.dispose();
      pickle.dispose();
      app.ws.close();
      cli.ws.close();
    }
  });

  it("tells the app when a session that operated an app ends its turn, so the window stops waiting for its next step", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-device-turn", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["deviceControl"] }));
    await waitForRegisteredCapability("deviceControl");
    const pickle = createPickyCliCallerBinding("pickle-turn");
    pickle.bindPiSession("pi-pickle-turn");
    const cli = await connectWithHello();

    try {
      cli.ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "cmd-run-turn", type: "runDeviceControl", request: { steps: [{ op: "snapshot", app: "com.apple.TextEdit" }] }, callerContext: pickle.current() }));
      const request = await waitForEvent(app.ws, "deviceControlRequested");
      if (request.type !== "deviceControlRequested") throw new Error("expected device control request");
      app.ws.send(JSON.stringify({ id: "cmd-device-turn-done", protocolVersion: PROTOCOL_VERSION, type: "completeDeviceControl", requestId: request.requestId, result: { status: "completed", steps: [] } }));
      await waitForEvent(cli.ws, "deviceControlResult");

      // The main agent ran nothing this turn, so its end says nothing to the app.
      supervisor.emit("mainTurnEnded");
      supervisor.emit("sessionTurnEnded", "pickle-turn");

      // The first notice is the Pickle's: the main turn's end, emitted before it, sent nothing.
      await expect(waitForEvent(app.ws, "deviceControlTurnEnded")).resolves.toMatchObject({ sessionId: "pickle-turn" });
      supervisor.emit("sessionTurnEnded", "pickle-turn");
      await sleep(100);
      expect(eventBuffers.get(app.ws)?.some((event) => event.type === "deviceControlTurnEnded")).toBe(false);
    } finally {
      pickle.dispose();
      app.ws.close();
      cli.ws.close();
    }
  });

  it("tells the app to stop a device control run when the client that started it disconnects", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-device-2", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["deviceControl"] }));
    await waitForRegisteredCapability("deviceControl");
    const cli = await connectWithHello();

    cli.ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "cmd-device-run-gone", type: "runDeviceControl", request: { steps: [{ op: "snapshot", app: "com.apple.TextEdit" }] } }));
    const request = await waitForEvent(app.ws, "deviceControlRequested");
    if (request.type !== "deviceControlRequested") throw new Error("expected device control request");
    cli.ws.close();

    await expect(waitForEvent(app.ws, "deviceControlCancelled")).resolves.toMatchObject({ requestId: request.requestId });
    // The app's late answer is dropped without an error frame.
    app.ws.send(JSON.stringify({ id: "cmd-device-late", protocolVersion: PROTOCOL_VERSION, type: "completeDeviceControl", requestId: request.requestId, result: { status: "stopped", steps: [] } }));
    const reply = await waitForMatchingEvent(app.ws, (event) => (event.type === "ack" || event.type === "error") && event.commandId === "cmd-device-late");
    expect(reply).toMatchObject({ type: "ack", commandId: "cmd-device-late" });
    expect(eventBuffers.get(app.ws)?.some((event) => event.type === "error")).toBe(false);
    app.ws.close();
  });

  it("answers a device control run with a refused result when no app is connected", async () => {
    const { ws } = await connectWithHello();

    ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "cmd-device-none", type: "getDeviceControlStatus" }));
    await expect(waitForEvent(ws, "deviceControlStatus")).resolves.toMatchObject({ appConnected: false });
    ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "cmd-device-run-none", type: "runDeviceControl", request: { steps: [{ op: "confirm", label: "Go" }] } }));
    await expect(waitForEvent(ws, "deviceControlResult")).resolves.toMatchObject({
      commandId: "cmd-device-run-none",
      result: { status: "refused", steps: [{ next: "app_unavailable" }] },
    });
    ws.close();
  });

  it("refuses a device control run whose steps break the contract before it reaches any app", async () => {
    const { ws } = await connectWithHello();

    ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "cmd-device-bad", type: "runDeviceControl", request: { steps: [{ op: "click", target: { ref: "e4" } }] } }));

    await expect(waitForEvent(ws, "error")).resolves.toMatchObject({ commandId: "cmd-device-bad" });
    ws.close();
  });

  it("rejects settings commands when no settings-capable app is connected", async () => {
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-settings-unavailable", protocolVersion: PROTOCOL_VERSION, type: "listPickySettings" }));
    await expect(waitForEvent(ws, "error")).resolves.toMatchObject({
      commandId: "cmd-settings-unavailable",
      code: "APP_SETTINGS_CONTROL_UNAVAILABLE",
    });
    ws.close();
  });

  it("preserves an app settings error code for the requesting CLI socket", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({
      id: "cmd-register-settings-error",
      protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities",
      capabilities: ["settingsControl"],
    }));
    await waitForRegisteredCapability("settingsControl");
    const cli = await connectWithHello();
    cli.ws.send(JSON.stringify({ id: "cmd-settings-disallowed", protocolVersion: PROTOCOL_VERSION, type: "setPickySettings", key: "cursor.visible", value: true, caller: "mainAgent" }));
    const request = await waitForEvent(app.ws, "pickySettingsRequested");
    if (request.type !== "pickySettingsRequested") throw new Error("expected settings request");
    app.ws.send(JSON.stringify({
      id: "cmd-complete-settings-disallowed",
      protocolVersion: PROTOCOL_VERSION,
      type: "completePickySettingsRequest",
      requestId: request.requestId,
      errorCode: "SETTINGS_KEY_NOT_ALLOWED_FOR_MAIN_AGENT",
      errorMessage: "This setting is not allowed for the Picky main agent",
    }));
    await expect(waitForEvent(cli.ws, "error")).resolves.toMatchObject({
      commandId: "cmd-settings-disallowed",
      code: "SETTINGS_KEY_NOT_ALLOWED_FOR_MAIN_AGENT",
      message: "This setting is not allowed for the Picky main agent",
    });
    app.ws.close();
    cli.ws.close();
  });

  it("times out a settings request when the recipient app does not complete it", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({
      id: "cmd-register-settings-timeout",
      protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities",
      capabilities: ["settingsControl"],
    }));
    await waitForRegisteredCapability("settingsControl");
    const serverForTest = server as unknown as { settingsControl: { request: (request: { action: "list" }, timeoutMs: number) => Promise<unknown> } };
    const pending = serverForTest.settingsControl.request({ action: "list" }, 20);
    const outcome = pending.then(
      () => ({ ok: true }),
      (error: unknown) => error,
    );
    await waitForEvent(app.ws, "pickySettingsRequested");
    await expect(outcome).resolves.toMatchObject({ code: "APP_SETTINGS_CONTROL_TIMEOUT" });
    app.ws.close();
  });

  it("ignores a settings completion from a socket other than the request recipient", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({
      id: "cmd-register-settings-recipient",
      protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities",
      capabilities: ["settingsControl"],
    }));
    await waitForRegisteredCapability("settingsControl");
    const impostor = await connectWithHello();
    const cli = await connectWithHello();
    cli.ws.send(JSON.stringify({ id: "cmd-settings-provenance", protocolVersion: PROTOCOL_VERSION, type: "getPickySettings", key: "cursor.visible" }));
    const request = await waitForEvent(app.ws, "pickySettingsRequested");
    if (request.type !== "pickySettingsRequested") throw new Error("expected settings request");
    impostor.ws.send(JSON.stringify({
      id: "cmd-settings-impostor-complete",
      protocolVersion: PROTOCOL_VERSION,
      type: "completePickySettingsRequest",
      requestId: request.requestId,
      result: { key: "cursor.visible", value: false },
    }));
    await expect(nextEventWithin(cli.ws, 50)).resolves.toBeUndefined();
    app.ws.send(JSON.stringify({
      id: "cmd-settings-recipient-complete",
      protocolVersion: PROTOCOL_VERSION,
      type: "completePickySettingsRequest",
      requestId: request.requestId,
      result: { key: "cursor.visible", value: true },
    }));
    await expect(waitForEvent(cli.ws, "pickySettingsAck")).resolves.toMatchObject({
      commandId: "cmd-settings-provenance",
      result: { key: "cursor.visible", value: true },
    });
    app.ws.close();
    impostor.ws.close();
    cli.ws.close();
  });

  it("rejects a pending settings request when its recipient app disconnects", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({
      id: "cmd-register-settings-disconnect",
      protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities",
      capabilities: ["settingsControl"],
    }));
    await waitForRegisteredCapability("settingsControl");
    const serverForTest = server as unknown as { settingsControl: { request: (request: { action: "list" }) => Promise<unknown> } };
    const pending = serverForTest.settingsControl.request({ action: "list" });
    const outcome = pending.then(
      () => ({ ok: true }),
      (error: unknown) => error,
    );
    await waitForEvent(app.ws, "pickySettingsRequested");
    app.ws.close();
    await expect(outcome).resolves.toMatchObject({ code: "APP_SETTINGS_CONTROL_UNAVAILABLE" });
  });

  it("closes the main-agent CLI route to Pickle creation and never asks anyone to create one", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({
      id: "cmd-register-main-cli-handoff",
      protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities",
      capabilities: ["externalEntry"],
    }));
    await waitForRegisteredCapability("externalEntry");
    trackEvents(app.ws);
    const host = await withCreationHost();
    vi.spyOn(supervisor, "currentMainContext").mockReturnValue(context("delegate from main context"));

    const cli = await connectWithHello();
    cli.ws.send(JSON.stringify({
      id: "cmd-main-cli-create",
      protocolVersion: PROTOCOL_VERSION,
      type: "createPickleFromMain",
      caller: "mainAgent",
      title: "Audit",
      instructions: "Inspect the release",
      group: "Release",
    }));

    const ack = await waitForEvent(cli.ws, "externalEntryAck");
    expect(ack).toMatchObject({ commandId: "cmd-main-cli-create", kind: "createPickle", errorMessage: expect.stringContaining("pickle_delegation") });
    expect(ack).not.toHaveProperty("sessionId");
    await sleep(50);
    expect(eventBuffers.get(app.ws)?.some((event) => event.type === "externalEntryAccepted")).toBe(false);
    expect(host.requests).toEqual([]);
    app.ws.close();
    cli.ws.close();
  });

  it("asks the Host for a blank Pickle without a title or instructions, and resolves with what the Host reports", async () => {
    const host = await withCreationHost({ answer: async () => ({ sessionId: "session-empty", title: "Untitled", cwd: "/tmp/product" }) });

    const created = await server.requestPickleCreation({ context: context("empty"), empty: true, cwd: "/tmp/product" });

    expect(created).toEqual({ sessionId: "session-empty", title: "Untitled", cwd: "/tmp/product" });
    expect(host.requests).toMatchObject([{ empty: true, cwd: "/tmp/product", notifyMainOnCompletion: false, notifyMacOSOnCompletion: false }]);
    expect(host.requests[0]).not.toHaveProperty("title");
    expect(host.requests[0]).not.toHaveProperty("instructions");
  });

  it("asks the Host to place a Pickle in the dock group it names, the same way for the CLI and the main agent", async () => {
    const host = await withCreationHost({ answer: async () => ({ sessionId: "session-grouped", title: "Audit", cwd: "/tmp/product" }) });

    await server.requestPickleCreation({ context: context("grouped"), title: "Audit", instructions: "Inspect the release", cwd: "/tmp/product", group: "Release" });
    await server.requestPickleCreation({ context: context("plain"), title: "Plain", instructions: "No group", cwd: "/tmp/product" });

    expect(host.requests).toMatchObject([{ title: "Audit", group: "Release" }, { title: "Plain" }]);
    expect(host.requests[1]).not.toHaveProperty("group");
  });

  const COMPLETION = { sessionId: "child-pickle", prompt: "done", completionId: "child-pickle:3", title: "Child", status: "completed" as const, notifyMainOnCompletion: true, notifyMacOSOnCompletion: false };

  async function connectCompletionHolder(id: string): Promise<Awaited<ReturnType<typeof connectWithHello>>> {
    const holder = await connectWithHello();
    trackEvents(holder.ws); // a request waiting for a holder is sent the moment this socket registers
    holder.ws.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleCompletion"], profile: "core" }));
    await waitForRegisteredCapability("pickleCompletion");
    return holder;
  }

  it("hands a finished Pickle's completion to the holder of pickleCompletion and resolves once it answers", async () => {
    const { ws } = await connectCompletionHolder("cmd-register-completion");
    const pending = server.requestPickleCompletion(COMPLETION);
    const request = await waitForEvent(ws, "pickleCompletionRequested");
    if (request.type !== "pickleCompletionRequested") throw new Error("expected a completion request");
    expect(request).toMatchObject({ sessionId: "child-pickle", completionId: "child-pickle:3", notifyMainOnCompletion: true, notifyMacOSOnCompletion: false });

    ws.send(JSON.stringify({ id: "cmd-complete", protocolVersion: PROTOCOL_VERSION, type: "completePickleCompletion", requestId: request.requestId }));

    await expect(pending).resolves.toBeUndefined();
    ws.close();
  });

  it("fails the completion with the holder's reason when the Host could not deliver it", async () => {
    const { ws } = await connectCompletionHolder("cmd-register-completion-refused");
    const pending = server.requestPickleCompletion(COMPLETION);
    const request = await waitForEvent(ws, "pickleCompletionRequested");
    if (request.type !== "pickleCompletionRequested") throw new Error("expected a completion request");

    ws.send(JSON.stringify({ id: "cmd-refuse", protocolVersion: PROTOCOL_VERSION, type: "completePickleCompletion", requestId: request.requestId, errorMessage: "Main runtime is not configured for Pickle completion delivery" }));

    await expect(pending).rejects.toThrow("Main runtime is not configured for Pickle completion delivery");
    ws.close();
  });

  async function connectInboxHolder(id: string): Promise<Awaited<ReturnType<typeof connectWithHello>>> {
    const holder = await connectWithHello();
    trackEvents(holder.ws);
    holder.ws.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["inboxRequests"], profile: "core" }));
    await waitForRegisteredCapability("inboxRequests");
    return holder;
  }

  it("sends an agent's mailbox request to the holder of inboxRequests and resolves with the mailbox's result", async () => {
    const { ws } = await connectInboxHolder("cmd-register-inbox");
    const pending = server.inboxRequests.request("child-pickle", { op: "list", state: "new" });
    const request = await waitForEvent(ws, "inboxRequested");
    if (request.type !== "inboxRequested") throw new Error("expected an inbox request");
    expect(request).toMatchObject({ sessionId: "child-pickle", operation: { op: "list", state: "new" } });

    ws.send(JSON.stringify({ id: "cmd-inbox-answer", protocolVersion: PROTOCOL_VERSION, type: "completeInboxRequest", requestId: request.requestId, result: { items: [] } }));

    await expect(pending).resolves.toEqual({ items: [] });
    ws.close();
  });

  it("fails an agent's mailbox request with the mailbox's code when the Host refuses it", async () => {
    const { ws } = await connectInboxHolder("cmd-register-inbox-refused");
    const pending = server.inboxRequests.request("child-pickle", { op: "post", title: "sixth" });
    const request = await waitForEvent(ws, "inboxRequested");
    if (request.type !== "inboxRequested") throw new Error("expected an inbox request");

    ws.send(JSON.stringify({ id: "cmd-inbox-refuse", protocolVersion: PROTOCOL_VERSION, type: "completeInboxRequest", requestId: request.requestId, errorCode: "inboxRateLimited", errorMessage: "This source already posted 5 items in the last hour." }));

    await expect(pending).rejects.toMatchObject({ code: "inboxRateLimited", message: "This source already posted 5 items in the last hour." });
    ws.close();
  });

  it("sends an agent's Vault request to the holder of vaultRequests, and fails it with the Vault's code when refused", async () => {
    const { ws } = await connectWithHello();
    trackEvents(ws);
    ws.send(JSON.stringify({ id: "cmd-register-vault", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["vaultRequests"], profile: "core" }));
    await waitForRegisteredCapability("vaultRequests");

    const listed = server.vaultRequests.request("child-pickle", { op: "list" });
    const request = await waitForEvent(ws, "vaultRequested");
    if (request.type !== "vaultRequested") throw new Error("expected a Vault request");
    expect(request).toMatchObject({ sessionId: "child-pickle", operation: { op: "list" } });
    ws.send(JSON.stringify({ id: "cmd-vault-answer", protocolVersion: PROTOCOL_VERSION, type: "completeVaultRequest", requestId: request.requestId, result: { items: [] } }));
    await expect(listed).resolves.toEqual({ items: [] });

    const refused = server.vaultRequests.request("child-pickle", { op: "resolve", ticketId: "ticket-1", decision: "once" });
    const second = await waitForEvent(ws, "vaultRequested");
    if (second.type !== "vaultRequested") throw new Error("expected a Vault request");
    ws.send(JSON.stringify({ id: "cmd-vault-refuse", protocolVersion: PROTOCOL_VERSION, type: "completeVaultRequest", requestId: second.requestId, errorCode: "vaultApprovalExpired", errorMessage: "That approval is no longer open." }));
    await expect(refused).rejects.toMatchObject({ code: "vaultApprovalExpired", message: "That approval is no longer open." });
    ws.close();
  });

  it("sends a Pickle's pull request request to the holder of githubRequests, and fails it with the Host's code when refused", async () => {
    const { ws } = await connectWithHello();
    trackEvents(ws);
    ws.send(JSON.stringify({ id: "cmd-register-github", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["githubRequests"], profile: "core" }));
    await waitForRegisteredCapability("githubRequests");

    const followed = server.githubRequests.request("child-pickle", { op: "follow", repo: "o/r", number: 7 });
    const request = await waitForEvent(ws, "githubRequested");
    if (request.type !== "githubRequested") throw new Error("expected a GitHub request");
    expect(request).toMatchObject({ sessionId: "child-pickle", operation: { op: "follow", repo: "o/r", number: 7 } });
    ws.send(JSON.stringify({ id: "cmd-github-answer", protocolVersion: PROTOCOL_VERSION, type: "completeGithubRequest", requestId: request.requestId, result: { repo: "o/r", number: 7, alreadyFollowing: false } }));
    await expect(followed).resolves.toEqual({ repo: "o/r", number: 7, alreadyFollowing: false });

    const refused = server.githubRequests.request("child-pickle", { op: "follow", repo: "o/r", number: 8 });
    const second = await waitForEvent(ws, "githubRequested");
    if (second.type !== "githubRequested") throw new Error("expected a GitHub request");
    ws.send(JSON.stringify({ id: "cmd-github-refuse", protocolVersion: PROTOCOL_VERSION, type: "completeGithubRequest", requestId: second.requestId, errorCode: "githubFollowedElsewhere", errorMessage: "Another Pickle follows o/r#8." }));
    await expect(refused).rejects.toMatchObject({ code: "githubFollowedElsewhere", message: "Another Pickle follows o/r#8." });
    ws.close();
  });

  it("holds a completion that arrives before the Host's link is connected, and sends it once the link registers", async () => {
    const pending = server.requestPickleCompletion(COMPLETION, 5_000);
    await sleep(50);

    const { ws } = await connectCompletionHolder("cmd-register-late-completion");
    const request = await waitForEvent(ws, "pickleCompletionRequested");
    if (request.type !== "pickleCompletionRequested") throw new Error("expected a completion request");
    ws.send(JSON.stringify({ id: "cmd-complete-late", protocolVersion: PROTOCOL_VERSION, type: "completePickleCompletion", requestId: request.requestId }));

    await expect(pending).resolves.toBeUndefined();
    ws.close();
  });

  it("gives up with a clear reason when the Host's link never connects within the bound", async () => {
    await expect(server.requestPickleCompletion(COMPLETION, 100)).rejects.toThrow("The Host that routes Pickle completions is not connected");
  });

  it("sends the request again to the next holder when the Host's link drops with it in flight, so a Host that reconnects loses nothing", async () => {
    const first = await connectCompletionHolder("cmd-register-completion-first");
    const pending = server.requestPickleCompletion(COMPLETION, 5_000);
    await waitForEvent(first.ws, "pickleCompletionRequested");
    first.ws.close();
    await sleep(20);

    const second = await connectCompletionHolder("cmd-register-completion-second");
    const request = await waitForEvent(second.ws, "pickleCompletionRequested");
    if (request.type !== "pickleCompletionRequested") throw new Error("expected a completion request");
    expect(request).toMatchObject({ completionId: "child-pickle:3" });
    second.ws.send(JSON.stringify({ id: "cmd-complete-again", protocolVersion: PROTOCOL_VERSION, type: "completePickleCompletion", requestId: request.requestId }));

    await expect(pending).resolves.toBeUndefined();
    second.ws.close();
  });

  it("survives a protocol error on the holder's socket and fails the pending completion at its bound instead of crashing", async () => {
    const holder = await connectCompletionHolder("cmd-register-bad-frame");
    const pending = server.requestPickleCompletion(COMPLETION, 300);
    const rejection = pending.then(() => { throw new Error("expected the completion to fail"); }, (error: Error) => error);
    await waitForEvent(holder.ws, "pickleCompletionRequested");
    const holderClosed = once(holder.ws, "close");
    // An unmasked client frame is a protocol violation; ws reports it through the
    // same socket "error" path as an oversized reply frame.
    (holder.ws as unknown as { _socket: Socket })._socket.write(Buffer.from([0x81, 0x00]));

    await holderClosed;
    await expect(rejection).resolves.toMatchObject({ message: "The Host that routes Pickle completions is not connected" });
    const next = await connectWithHello();
    expect(next.hello).toMatchObject({ type: "hello" });
    next.ws.close();
  });

  it("keeps a pending completion alive when another client disconnects, and refuses an answer from a socket that was not asked", async () => {
    const holder = await connectCompletionHolder("cmd-register-completion-primary");
    const other = await connectWithHello();

    const pending = server.requestPickleCompletion(COMPLETION);
    const request = await waitForEvent(holder.ws, "pickleCompletionRequested");
    if (request.type !== "pickleCompletionRequested") throw new Error("expected a completion request");
    other.ws.send(JSON.stringify({ id: "cmd-impostor", protocolVersion: PROTOCOL_VERSION, type: "completePickleCompletion", requestId: request.requestId }));
    await expect(waitForEvent(other.ws, "error")).resolves.toMatchObject({ commandId: "cmd-impostor", message: expect.stringContaining("Unknown Pickle completion request") });
    other.ws.close();
    await sleep(50);
    holder.ws.send(JSON.stringify({ id: "cmd-complete-primary", protocolVersion: PROTOCOL_VERSION, type: "completePickleCompletion", requestId: request.requestId }));

    await expect(pending).resolves.toBeUndefined();
    holder.ws.close();
  });

  it("answers main-agent CLI list, steer, archive, and delete from the daemon, despite retired disabled settings", async () => {
    await supervisor.setDisabledBuiltinTools(["picky_pickle_sessions", "picky_steer_pickle", "picky_archive_pickle"]);
    const cli = await connectWithHello();
    const created = await supervisor.createEmptyPickleSession(context("cli list"));

    cli.ws.send(JSON.stringify({ id: "cmd-cli-list", protocolVersion: PROTOCOL_VERSION, type: "listPickles", caller: "mainAgent" }));
    await expect(waitForEvent(cli.ws, "pickleSessionsSnapshot")).resolves.toMatchObject({ commandId: "cmd-cli-list", sessions: [expect.objectContaining({ id: created.id, messages: [], messageJournalAvailable: false })] });

    cli.ws.send(JSON.stringify({ id: "cmd-cli-steer", protocolVersion: PROTOCOL_VERSION, type: "controlPickle", caller: "mainAgent", pickleAction: "steer", sessionId: created.id, text: "focus" }));
    await expect(waitForEvent(cli.ws, "pickleSessionUpdated")).resolves.toMatchObject({ commandId: "cmd-cli-steer", session: { id: created.id } });

    cli.ws.send(JSON.stringify({ id: "cmd-cli-archive", protocolVersion: PROTOCOL_VERSION, type: "setPickleArchived", caller: "mainAgent", sessionId: created.id, archived: true }));
    await expect(waitForEvent(cli.ws, "pickleSessionUpdated")).resolves.toMatchObject({ commandId: "cmd-cli-archive", session: { id: created.id, archived: true } });

    cli.ws.send(JSON.stringify({ id: "cmd-cli-delete", protocolVersion: PROTOCOL_VERSION, type: "deletePickle", caller: "mainAgent", sessionId: created.id }));
    await waitUntil(() => supervisor.get(created.id) === undefined);

    cli.ws.close();
  });

  it("changes a Pickle's completion notifications in the daemon that holds it, and rejects a change that names no channel", async () => {
    const cli = await connectWithHello();
    const created = await supervisor.createEmptyPickleSession(context("notify"));

    cli.ws.send(JSON.stringify({ id: "cmd-cli-notify-empty", protocolVersion: PROTOCOL_VERSION, type: "setPickleNotifications", sessionId: created.id }));
    await expect(waitForEvent(cli.ws, "error")).resolves.toMatchObject({ commandId: "cmd-cli-notify-empty", message: expect.stringContaining("requires notifyMainOnCompletion or notifyMacOSOnCompletion") });

    cli.ws.send(JSON.stringify({ id: "cmd-cli-notify", protocolVersion: PROTOCOL_VERSION, type: "setPickleNotifications", caller: "mainAgent", sessionId: created.id, notifyMacOSOnCompletion: true }));
    await expect(waitForEvent(cli.ws, "pickleSessionUpdated")).resolves.toMatchObject({ commandId: "cmd-cli-notify", session: { id: created.id, notifyMainOnCompletion: false, notifyMacOSOnCompletion: true } });

    cli.ws.send(JSON.stringify({ id: "cmd-cli-notify-unknown", protocolVersion: PROTOCOL_VERSION, type: "setPickleNotifications", sessionId: "pickle-missing", notifyMainOnCompletion: true }));
    await expect(waitForEvent(cli.ws, "error")).resolves.toMatchObject({ commandId: "cmd-cli-notify-unknown", message: "Picky does not have a Pickle for session pickle-missing yet." });
    cli.ws.close();
  });

  it("answers main-agent CLI abort from the daemon despite a retired disabled setting", async () => {
    await supervisor.setDisabledBuiltinTools(["picky_abort_pickle"]);
    const cli = await connectWithHello();
    const created = await supervisor.createEmptyPickleSession(context("abort"));

    cli.ws.send(JSON.stringify({
      id: "cmd-main-cli-abort",
      protocolVersion: PROTOCOL_VERSION,
      type: "controlPickle",
      pickleAction: "abort",
      caller: "mainAgent",
      sessionId: created.id,
    }));

    await expect(waitForEvent(cli.ws, "pickleSessionUpdated")).resolves.toMatchObject({ commandId: "cmd-main-cli-abort", session: { id: created.id } });
    cli.ws.close();
  });

  it("clears a session queue through the supervisor", async () => {
    const session = await supervisor.create(context("initial"));
    const clearQueue = vi.spyOn(supervisor, "clearQueue");
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-clear", protocolVersion: PROTOCOL_VERSION, type: "clearQueue", sessionId: session.id, kind: "all" }));

    await waitUntil(() => clearQueue.mock.calls.length > 0);

    expect(clearQueue).toHaveBeenCalledWith(session.id, "all");
    ws.close();
  });

  it("keeps Edge TTS routes absent when the primary service is not injected", async () => {
    const response = await fetch(`http://127.0.0.1:${port}/v1/edge-tts/voices`, {
      headers: { Authorization: "Bearer test-token" },
    });
    expect(response.status).toBe(404);
  });

  it("serves authenticated primary Edge TTS voices and MP3 while rejecting invalid requests", async () => {
    const edgeServer = new AgentdServer({
      port: 0,
      token: "edge-token",
      supervisor,
      edgeTTS: new EdgeTTSService(() => fakeEdgeClient()),
    });
    const edgePort = await edgeServer.start();
    const baseURL = `http://127.0.0.1:${edgePort}/v1/edge-tts`;
    try {
      const unauthorized = await fetch(`${baseURL}/voices`);
      expect(unauthorized.status).toBe(401);

      const voices = await fetch(`${baseURL}/voices`, { headers: { Authorization: "Bearer edge-token" } });
      expect(voices.status).toBe(200);
      await expect(voices.json()).resolves.toMatchObject({ voices: [{ shortName: "ko-KR-SunHiNeural" }] });

      const speech = await fetch(`${baseURL}/speech`, {
        method: "POST",
        headers: { Authorization: "Bearer edge-token", "Content-Type": "application/json" },
        body: JSON.stringify({ input: "안녕하세요", voice: "ko-KR-SunHiNeural" }),
      });
      expect(speech.status).toBe(200);
      expect(speech.headers.get("content-type")).toContain("audio/mpeg");
      expect(Buffer.from(await speech.arrayBuffer())).toEqual(Buffer.from("test-mp3"));

      const invalid = await fetch(`${baseURL}/speech`, {
        method: "POST",
        headers: { Authorization: "Bearer edge-token", "Content-Type": "application/json" },
        body: JSON.stringify({ input: "", voice: "ko-KR-SunHiNeural" }),
      });
      expect(invalid.status).toBe(400);

      const oversized = await fetch(`${baseURL}/speech`, {
        method: "POST",
        headers: { Authorization: "Bearer edge-token", "Content-Type": "application/json" },
        body: JSON.stringify({ input: "a".repeat(70_000), voice: "ko-KR-SunHiNeural" }),
      });
      expect(oversized.status).toBe(413);

      const warm = await fetch(`${baseURL}/warm`, {
        method: "POST",
        headers: { Authorization: "Bearer edge-token", "Content-Type": "application/json" },
        body: JSON.stringify({ voice: "ko-KR-SunHiNeural" }),
      });
      expect(warm.status).toBe(204);

      const unauthorizedWarm = await fetch(`${baseURL}/warm`, {
        method: "POST",
        body: JSON.stringify({ voice: "ko-KR-SunHiNeural" }),
      });
      expect(unauthorizedWarm.status).toBe(401);

      const invalidWarm = await fetch(`${baseURL}/warm`, {
        method: "POST",
        headers: { Authorization: "Bearer edge-token", "Content-Type": "application/json" },
        body: JSON.stringify({ voice: "<invalid>" }),
      });
      expect(invalidWarm.status).toBe(400);
    } finally {
      await edgeServer.stop();
    }
  });

  it("sanitizes unpaired surrogate strings before JSON serialization", () => {
    const sanitized = sanitizeForJson({
      brokenHigh: "tool output: \uD83C",
      brokenLow: "tool output: \uDF3A",
      validPair: "tool output: \uD83C\uDF3A",
      nested: [{ preview: "bash: \uD83C" }],
    });

    expect(sanitized.brokenHigh).toBe("tool output: �");
    expect(sanitized.brokenLow).toBe("tool output: �");
    expect(sanitized.validPair).toBe("tool output: 🌺");
    expect(sanitized.nested[0].preview).toBe("bash: �");
    expect(JSON.stringify(sanitized)).not.toContain("\\ud83c");
    expect(JSON.stringify(sanitized)).not.toContain("\\udf3a");
  });

  it("submitMainFromExternal with captureContext=false routes via supervisor without involving the app", async () => {
    const route = vi.spyOn(supervisor, "route");
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({
      id: "cmd-cli-submit",
      protocolVersion: PROTOCOL_VERSION,
      type: "submitMainFromExternal",
      text: "hello from cli",
      captureContext: false,
      cwd: tmpdir(),
    }));
    const ack = await waitForEvent(ws, "externalEntryAck");
    expect(ack).toMatchObject({ commandId: "cmd-cli-submit", kind: "submitMain" });
    expect(ack).not.toHaveProperty("errorMessage");
    expect(route).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "cli",
        transcript: "hello from cli",
        cwd: tmpdir(),
      }),
    );
    ws.close();
  });

  it("answers awaitPickleSessionTerminal for a CLI-created Pickle without any projection frames", async () => {
    const { ws } = await connectWithHello();
    trackEvents(ws);

    ws.send(JSON.stringify({
      id: "cmd-cli-submit-wait-projection",
      protocolVersion: PROTOCOL_VERSION,
      type: "submitMainFromExternal",
      text: "create a Pickle and wait",
      captureContext: false,
    }));

    const ack = await waitForEvent(ws, "externalEntryAck");
    expect(ack).toMatchObject({ commandId: "cmd-cli-submit-wait-projection", kind: "submitMain" });
    if (ack.type !== "externalEntryAck" || !ack.sessionId) throw new Error("Expected an ack carrying the created session id");
    const sessionId = ack.sessionId;

    ws.send(JSON.stringify({ id: "cmd-cli-await-terminal", protocolVersion: PROTOCOL_VERSION, type: "awaitPickleSessionTerminal", sessionId }));
    await waitForMatchingEvent(ws, (event) => event.type === "ack" && event.commandId === "cmd-cli-await-terminal");
    await expect(nextEventWithin(ws, 50)).resolves.toBeUndefined();

    await (supervisor as unknown as {
      patch(sessionId: string, patch: Partial<PickyAgentSession>): Promise<void>;
    }).patch(sessionId, { status: "completed" });
    await expect(waitForEvent(ws, "pickleSessionUpdated")).resolves.toMatchObject({
      commandId: "cmd-cli-await-terminal",
      session: { id: sessionId, status: "completed" },
    });
    expect(eventBuffers.get(ws)?.filter((event) => isProjectionFrame(event))).toEqual([]);
    ws.close();
  });

  it("createPickleFromExternal with captureContext=false has the Host create the Pickle and acks with its sessionId", async () => {
    const host = await withCreationHost();
    const runtimeCreate = vi.spyOn(runtime, "create");
    const create = vi.spyOn(supervisor, "createPickleFromHandoff");
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({
      id: "cmd-cli-pickle",
      protocolVersion: PROTOCOL_VERSION,
      type: "createPickleFromExternal",
      title: "CLI pickle",
      instructions: "do the thing",
      captureContext: false,
      cwd: tmpdir(),
    }));
    const ack = await waitForEvent(ws, "externalEntryAck");
    expect(ack).toMatchObject({ commandId: "cmd-cli-pickle", kind: "createPickle" });
    if (ack.type === "externalEntryAck") expect(ack.sessionId).toBeDefined();
    expect(host.requests).toMatchObject([{ context: { source: "cli", cwd: tmpdir() }, title: "CLI pickle", instructions: "do the thing", cwd: tmpdir(), notifyMainOnCompletion: false, notifyMacOSOnCompletion: false }]);
    expect(host.requests[0]?.empty).toBeUndefined();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ source: "cli", cwd: tmpdir() }),
      expect.objectContaining({ title: "CLI pickle", instructions: "do the thing", cwd: tmpdir(), notifyMainOnCompletion: false, notifyMacOSOnCompletion: false }),
    );
    expect(runtimeCreate).toHaveBeenCalledWith(expect.anything(), { cwd: tmpdir(), sessionId: expect.any(String), sessionName: "CLI pickle" });
    ws.close();
  });

  it("createPickleFromExternal with empty asks the Host for a blank Pickle: nothing is sent to it, and its placeholders are dropped", async () => {
    const host = await withCreationHost();
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({
      id: "cmd-cli-empty",
      protocolVersion: PROTOCOL_VERSION,
      type: "createPickleFromExternal",
      title: "Untitled Pickle",
      instructions: "(empty pickle session)",
      empty: true,
      captureContext: false,
      cwd: tmpdir(),
      group: "Research",
      notifyMacOSOnCompletion: true,
    }));
    const ack = await waitForEvent(ws, "externalEntryAck");
    expect(ack).toMatchObject({ commandId: "cmd-cli-empty", kind: "createPickle" });
    if (ack.type === "externalEntryAck") expect(ack.sessionId).toBeDefined();
    expect(host.requests).toMatchObject([{ empty: true, cwd: tmpdir(), group: "Research", notifyMainOnCompletion: false, notifyMacOSOnCompletion: true }]);
    expect(host.requests[0]?.title).toBeUndefined();
    expect(host.requests[0]?.instructions).toBeUndefined();
    ws.close();
  });

  it.each([
    { label: "missing folder", cwd: "/nonexistent/picky-missing-cwd", message: "Working directory does not exist or is not a folder: /nonexistent/picky-missing-cwd" },
    { label: "relative path", cwd: "relative/dir", message: "Working directory must be an absolute path: relative/dir" },
  ])("createPickleFromExternal rejects a $label cwd without creating a Pickle", async ({ cwd, message }) => {
    const runtimeCreate = vi.spyOn(runtime, "create");
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({
      id: "cmd-cli-bad-cwd",
      protocolVersion: PROTOCOL_VERSION,
      type: "createPickleFromExternal",
      title: "CLI pickle",
      instructions: "do the thing",
      captureContext: true,
      cwd,
    }));
    const ack = await waitForEvent(ws, "externalEntryAck");
    expect(ack).toMatchObject({ commandId: "cmd-cli-bad-cwd", kind: "createPickle", errorMessage: message });
    expect(ack).not.toHaveProperty("sessionId");
    expect(runtimeCreate).not.toHaveBeenCalled();
    expect(supervisor.list()).toEqual([]);
    expect(await store.loadAll()).toEqual([]);
    ws.close();
  });

  it("submitMainFromExternal rejects a missing cwd before routing", async () => {
    const route = vi.spyOn(supervisor, "route");
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({
      id: "cmd-cli-submit-bad-cwd",
      protocolVersion: PROTOCOL_VERSION,
      type: "submitMainFromExternal",
      text: "hello",
      captureContext: false,
      cwd: "/nonexistent/picky-missing-cwd",
    }));
    const ack = await waitForEvent(ws, "externalEntryAck");
    expect(ack).toMatchObject({ commandId: "cmd-cli-submit-bad-cwd", errorMessage: expect.stringContaining("does not exist") });
    expect(route).not.toHaveBeenCalled();
    ws.close();
  });

  it("asks the Host with the new-Pickle notification defaults as they are at that request, every time", async () => {
    const host = await withCreationHost();
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "register-defaults", protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities", capabilities: ["settingsControl"] }));
    await waitForRegisteredCapability("settingsControl");
    const cli = await connectWithHello();
    const cases = [
      { main: true, macOS: false },
      { main: false, macOS: true },
      { main: "not a boolean", macOS: 42 },
    ];
    for (const [index, scenario] of cases.entries()) {
      cli.ws.send(JSON.stringify({ id: `create-${index}`, protocolVersion: PROTOCOL_VERSION,
        type: "createPickleFromExternal", title: `Configured ${index}`, instructions: "do the thing", captureContext: false }));
      const values: Record<string, unknown> = {
        "notifications.newPicklesNotifyMainOnCompletion": scenario.main,
        "notifications.newPicklesNotifyMacOSOnCompletion": scenario.macOS,
      };
      for (let requestIndex = 0; requestIndex < 2; requestIndex++) {
        const request = await waitForEvent(app.ws, "pickySettingsRequested");
        if (request.type !== "pickySettingsRequested") throw new Error("expected settings request");
        app.ws.send(JSON.stringify({ id: `reply-${index}-${requestIndex}`, protocolVersion: PROTOCOL_VERSION,
          type: "completePickySettingsRequest", requestId: request.requestId,
          result: { key: request.key, value: values[request.key!] } }));
      }
      const ack = await waitForEvent(cli.ws, "externalEntryAck");
      expect(ack).toMatchObject({ commandId: `create-${index}`, kind: "createPickle", sessionId: expect.any(String) });
      if (ack.type !== "externalEntryAck") throw new Error("expected external ack");
      // A value that is not a boolean is not a choice: the Pickle is created with the notification off.
      expect(host.requests[index]).toMatchObject({ title: `Configured ${index}`, notifyMainOnCompletion: scenario.main === true, notifyMacOSOnCompletion: scenario.macOS === true });
      expect((await store.loadAll()).find((session) => session.id === ack.sessionId)).toMatchObject({
        id: ack.sessionId, title: `Configured ${index}`, notifyMainOnCompletion: scenario.main === true, notifyMacOSOnCompletion: scenario.macOS === true,
      });
    }
    app.ws.close();
    cli.ws.close();
  });

  it("creates a CLI Pickle with the notification channel the caller chose, and the default only for the other one", async () => {
    const host = await withCreationHost();
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "register-choice", protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities", capabilities: ["settingsControl"] }));
    await waitForRegisteredCapability("settingsControl");
    const cli = await connectWithHello();
    cli.ws.send(JSON.stringify({ id: "create-chosen", protocolVersion: PROTOCOL_VERSION, type: "createPickleFromExternal",
      title: "Chosen", instructions: "do the thing", captureContext: false, notifyMainOnCompletion: false }));
    const request = await waitForEvent(app.ws, "pickySettingsRequested");
    if (request.type !== "pickySettingsRequested") throw new Error("expected settings request");
    expect(request.key).toBe("notifications.newPicklesNotifyMacOSOnCompletion");
    app.ws.send(JSON.stringify({ id: "reply-chosen", protocolVersion: PROTOCOL_VERSION,
      type: "completePickySettingsRequest", requestId: request.requestId, result: { key: request.key, value: true } }));

    const ack = await waitForEvent(cli.ws, "externalEntryAck");
    if (ack.type !== "externalEntryAck") throw new Error("expected external ack");
    expect(host.requests[0]).toMatchObject({ title: "Chosen", notifyMainOnCompletion: false, notifyMacOSOnCompletion: true });
    expect((await store.loadAll()).find((session) => session.id === ack.sessionId)).toMatchObject({
      title: "Chosen", notifyMainOnCompletion: false, notifyMacOSOnCompletion: true,
    });
    app.ws.close();
    cli.ws.close();
  });

  it("holds a creation that arrives before the Host has connected, and delivers it once the Host registers", async () => {
    const { ws } = await connectWithHello();
    trackEvents(ws);
    ws.send(JSON.stringify({ id: "cmd-early", protocolVersion: PROTOCOL_VERSION, type: "createPickleFromExternal", title: "Early", instructions: "go", captureContext: false }));
    await sleep(100);

    const host = await withCreationHost();

    const ack = await waitForEvent(ws, "externalEntryAck");
    expect(ack).toMatchObject({ commandId: "cmd-early", kind: "createPickle", sessionId: expect.any(String) });
    expect(host.requests).toMatchObject([{ title: "Early" }]);
    ws.close();
  });

  it("fails a creation at once when the Host that was asked disconnects before it answers", async () => {
    const host = await withCreationHost({ answer: () => new Promise(() => {}) });
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-lost", protocolVersion: PROTOCOL_VERSION, type: "createPickleFromExternal", title: "Lost", instructions: "go", captureContext: false }));
    await waitUntil(() => host.requests.length === 1);

    await host.close();

    const failure = await waitForEvent(ws, "externalEntryAck");
    expect(failure).toMatchObject({ commandId: "cmd-lost", kind: "createPickle", errorMessage: PICKLE_CREATION_UNAVAILABLE });
    ws.close();
  });

  it("accepts the answer to a creation only from the socket that was asked", async () => {
    const asked = await withCreationHost({ answer: () => new Promise(() => {}) });
    const { ws } = await connectWithHello();
    trackEvents(ws);
    ws.send(JSON.stringify({ id: "cmd-guarded", protocolVersion: PROTOCOL_VERSION, type: "createPickleFromExternal", title: "Guarded", instructions: "go", captureContext: false }));
    await waitUntil(() => asked.requests.length === 1);
    ws.send(JSON.stringify({ id: "cmd-forged", protocolVersion: PROTOCOL_VERSION, type: "completePickleCreation", requestId: asked.requests[0]!.requestId, createdSessionId: "session-forged" }));

    const rejection = await waitForMatchingEvent(ws, (event) => event.type === "error" && event.commandId === "cmd-forged");
    expect(rejection).toMatchObject({ type: "error", message: expect.stringContaining("Unknown Pickle creation request") });
    ws.close();
  });

  it("submitMainFromExternal with captureContext=true goes ahead with the CLI's neutral context when no app is registered", async () => {
    // With no app there is no screen to describe (the app is quit while a background Host runs); failing would stop every `picky submit`.
    const route = vi.spyOn(supervisor, "route");
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({
      id: "cmd-cli-submit-no-app",
      protocolVersion: PROTOCOL_VERSION,
      type: "submitMainFromExternal",
      text: "need context",
      captureContext: true,
    }));
    const ack = await waitForEvent(ws, "externalEntryAck");
    expect(ack).toMatchObject({ commandId: "cmd-cli-submit-no-app", kind: "submitMain" });
    expect(ack).not.toHaveProperty("errorMessage");
    expect(route).toHaveBeenCalledWith(expect.objectContaining({ source: "cli", transcript: "need context", screenshots: [] }));
    ws.close();
  });

  it("createPickleFromExternal with captureContext=true round-trips context through the registered app", async () => {
    const host = await withCreationHost();
    const create = vi.spyOn(supervisor, "createPickleFromHandoff");
    const { ws: appWs } = await connectWithHello();
    appWs.send(JSON.stringify({
      id: "cmd-register",
      protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities",
      capabilities: ["externalEntry", "settingsControl"],
    }));
    await waitForRegisteredCapability("externalEntry");

    const { ws: cliWs } = await connectWithHello();
    cliWs.send(JSON.stringify({
      id: "cmd-cli-pickle-bridge",
      protocolVersion: PROTOCOL_VERSION,
      type: "createPickleFromExternal",
      title: "Bridge pickle",
      instructions: "do the bridged thing",
      captureContext: true,
      group: "Research",
    }));

    const requested = await waitForEvent(appWs, "externalEntryRequested");
    expect(requested).toMatchObject({ kind: "createPickle", title: "Bridge pickle", instructions: "do the bridged thing" });
    const requestId = requested.type === "externalEntryRequested" ? requested.requestId : "";
    const capturedContext: PickyContextPacket = {
      ...context("captured by app"),
      id: "context-cli-bridge",
      source: "cli",
      cwd: "/tmp/captured",
    };
    trackEvents(cliWs);
    appWs.send(JSON.stringify({
      id: "cmd-complete-external",
      protocolVersion: PROTOCOL_VERSION,
      type: "completeExternalEntryRequest",
      requestId,
      context: capturedContext,
    }));

    const mainSettingsRequest = await waitForEvent(appWs, "pickySettingsRequested");
    expect(mainSettingsRequest).toMatchObject({ action: "get", key: "notifications.newPicklesNotifyMainOnCompletion" });
    if (mainSettingsRequest.type !== "pickySettingsRequested") throw new Error("expected Main settings request");
    appWs.send(JSON.stringify({
      id: "cmd-complete-bridged-pickle-main-setting",
      protocolVersion: PROTOCOL_VERSION,
      type: "completePickySettingsRequest",
      requestId: mainSettingsRequest.requestId,
      result: { key: "notifications.newPicklesNotifyMainOnCompletion", value: true },
    }));
    const macOSSettingsRequest = await waitForEvent(appWs, "pickySettingsRequested");
    expect(macOSSettingsRequest).toMatchObject({ action: "get", key: "notifications.newPicklesNotifyMacOSOnCompletion" });
    if (macOSSettingsRequest.type !== "pickySettingsRequested") throw new Error("expected macOS settings request");
    appWs.send(JSON.stringify({
      id: "cmd-complete-bridged-pickle-macos-setting",
      protocolVersion: PROTOCOL_VERSION,
      type: "completePickySettingsRequest",
      requestId: macOSSettingsRequest.requestId,
      result: { key: "notifications.newPicklesNotifyMacOSOnCompletion", value: true },
    }));

    const accepted = await waitForEvent(appWs, "externalEntryAccepted");
    expect(accepted).toMatchObject({ commandId: "cmd-cli-pickle-bridge", kind: "createPickle", contextId: "context-cli-bridge" });
    expect(accepted).not.toHaveProperty("group");
    if (accepted.type === "externalEntryAccepted") expect(accepted.sessionId).toBeDefined();

    const ack = await waitForEvent(cliWs, "externalEntryAck");
    expect(ack).toMatchObject({ commandId: "cmd-cli-pickle-bridge", kind: "createPickle" });
    if (ack.type === "externalEntryAck") expect(ack.sessionId).toBeDefined();
    // The Host is asked with the context the app captured and the defaults the app answered.
    expect(host.requests).toMatchObject([{ context: { id: "context-cli-bridge", source: "cli", cwd: "/tmp/captured" }, title: "Bridge pickle", instructions: "do the bridged thing", cwd: "/tmp/captured", group: "Research", notifyMainOnCompletion: true, notifyMacOSOnCompletion: true }]);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ id: "context-cli-bridge", source: "cli", cwd: "/tmp/captured" }),
      expect.objectContaining({ title: "Bridge pickle", instructions: "do the bridged thing", notifyMainOnCompletion: true, notifyMacOSOnCompletion: true }),
    );
    appWs.close();
    cliWs.close();
  });

  it("answers listDockGroups with no groups when no Host keeps a dock, and refuses to change one", async () => {
    const { ws: cliWs } = await connectWithHello();
    cliWs.send(JSON.stringify({ id: "cmd-list-groups", protocolVersion: PROTOCOL_VERSION, type: "listDockGroups" }));
    await expect(waitForEvent(cliWs, "dockGroupsSnapshot")).resolves.toMatchObject({ type: "dockGroupsSnapshot", groups: [] });

    cliWs.send(JSON.stringify({ id: "cmd-manage-groups", protocolVersion: PROTOCOL_VERSION, type: "manageDockGroups", groupAction: "create", name: "Research" }));
    await expect(waitForEvent(cliWs, "error")).resolves.toMatchObject({ commandId: "cmd-manage-groups", message: expect.stringContaining("through the Host") });
    cliWs.close();
  });

  // MARK: - external entry serialisation (Q3)

  it("processes two captureContext=false CLI submits serially even when sent back-to-back", async () => {
    // Q3 policy: only one external CLI submission is processed at a time. Spy on
    // supervisor.route so we can see the exact order it was invoked, and assert
    // the acks arrive in the same FIFO order.
    const callOrder: string[] = [];
    const route = vi.spyOn(supervisor, "route").mockImplementation(async (context) => {
      callOrder.push(context.transcript ?? "<no-transcript>");
      // Force the first call to take noticeably longer than the second so a parallel
      // implementation would interleave and the ack order would diverge from the
      // submission order.
      const isFirst = context.transcript === "first cli";
      await sleep(isFirst ? 40 : 5);
      return undefined;
    });
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-cli-1", protocolVersion: PROTOCOL_VERSION, type: "submitMainFromExternal", text: "first cli", captureContext: false }));
    ws.send(JSON.stringify({ id: "cmd-cli-2", protocolVersion: PROTOCOL_VERSION, type: "submitMainFromExternal", text: "second cli", captureContext: false }));

    const firstAck = await waitForEvent(ws, "externalEntryAck");
    const secondAck = await waitForEvent(ws, "externalEntryAck");

    expect(firstAck).toMatchObject({ commandId: "cmd-cli-1", kind: "submitMain" });
    expect(secondAck).toMatchObject({ commandId: "cmd-cli-2", kind: "submitMain" });
    expect(callOrder).toEqual(["first cli", "second cli"]);
    expect(route).toHaveBeenCalledTimes(2);
    ws.close();
  });

  it("keeps the second CLI submit waiting until the first one's app-side context capture round-trip resolves", async () => {
    // Same FIFO guarantee but for the captureContext=true path — the app's context
    // capture round-trip can take hundreds of ms and is the most likely place for a
    // parallel implementation to surface as out-of-order acks.
    await withCreationHost();
    const create = vi.spyOn(supervisor, "createPickleFromHandoff");
    const { ws: appWs } = await connectWithHello();
    appWs.send(JSON.stringify({ id: "cmd-register", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["externalEntry"] }));
    await waitForRegisteredCapability("externalEntry");

    const { ws: cliWs } = await connectWithHello();
    cliWs.send(JSON.stringify({ id: "cmd-q3-1", protocolVersion: PROTOCOL_VERSION, type: "createPickleFromExternal", title: "first pickle", instructions: "first", captureContext: true }));
    cliWs.send(JSON.stringify({ id: "cmd-q3-2", protocolVersion: PROTOCOL_VERSION, type: "createPickleFromExternal", title: "second pickle", instructions: "second", captureContext: true }));

    // Only the first externalEntryRequested fires until we complete it; the second
    // entry stays queued.
    const firstRequest = await waitForEvent(appWs, "externalEntryRequested");
    expect(firstRequest).toMatchObject({ title: "first pickle" });

    // Confirm the second request has not been emitted yet by giving the chain time
    // to advance if it were going to.
    await sleep(50);
    const bufferedAppEvents = (eventBuffers.get(appWs) ?? []).map((event) => event.type);
    expect(bufferedAppEvents.filter((type) => type === "externalEntryRequested")).toHaveLength(0);

    // Complete the first capture so the chain advances to the second.
    const firstRequestId = firstRequest.type === "externalEntryRequested" ? firstRequest.requestId : "";
    appWs.send(JSON.stringify({
      id: "cmd-q3-complete-1",
      protocolVersion: PROTOCOL_VERSION,
      type: "completeExternalEntryRequest",
      requestId: firstRequestId,
      context: { ...context("first capture"), id: "context-q3-1", source: "cli" },
    }));

    const firstAck = await waitForEvent(cliWs, "externalEntryAck");
    expect(firstAck).toMatchObject({ commandId: "cmd-q3-1" });

    // Now the second entry is in flight — second externalEntryRequested fires.
    const secondRequest = await waitForEvent(appWs, "externalEntryRequested");
    expect(secondRequest).toMatchObject({ title: "second pickle" });
    const secondRequestId = secondRequest.type === "externalEntryRequested" ? secondRequest.requestId : "";
    appWs.send(JSON.stringify({
      id: "cmd-q3-complete-2",
      protocolVersion: PROTOCOL_VERSION,
      type: "completeExternalEntryRequest",
      requestId: secondRequestId,
      context: { ...context("second capture"), id: "context-q3-2", source: "cli" },
    }));

    const secondAck = await waitForEvent(cliWs, "externalEntryAck");
    expect(secondAck).toMatchObject({ commandId: "cmd-q3-2" });

    expect(create).toHaveBeenCalledTimes(2);
    expect((create.mock.calls[0]?.[1] as { title?: string }).title).toBe("first pickle");
    expect((create.mock.calls[1]?.[1] as { title?: string }).title).toBe("second pickle");
    appWs.close();
    cliWs.close();
  });

  it("continues processing the queue when a CLI submit's supervisor call throws", async () => {
    // A bug in one CLI submit must not poison the chain. Force the first route call
    // to throw; the second must still receive its ack.
    const route = vi.spyOn(supervisor, "route")
      .mockRejectedValueOnce(new Error("deliberate boom"))
      .mockResolvedValueOnce(undefined);
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-poison-1", protocolVersion: PROTOCOL_VERSION, type: "submitMainFromExternal", text: "bad", captureContext: false }));
    ws.send(JSON.stringify({ id: "cmd-poison-2", protocolVersion: PROTOCOL_VERSION, type: "submitMainFromExternal", text: "good", captureContext: false }));

    const firstAck = await waitForEvent(ws, "externalEntryAck");
    expect(firstAck).toMatchObject({ commandId: "cmd-poison-1", errorMessage: expect.stringContaining("deliberate boom") });
    const secondAck = await waitForEvent(ws, "externalEntryAck");
    expect(secondAck).toMatchObject({ commandId: "cmd-poison-2" });
    expect(secondAck).not.toHaveProperty("errorMessage");
    expect(route).toHaveBeenCalledTimes(2);
    ws.close();
  });

  it("stop() does not hang when external entries are still queued", async () => {
    // agentd is shutting down while a CLI submit is still queued: stop() returns without
    // waiting for the running entry, and the entry queued behind it is never routed.
    let releaseRoute!: () => void;
    const routeGate = new Promise<void>((resolve) => { releaseRoute = resolve; });
    const route = vi.spyOn(supervisor, "route").mockImplementation(async () => {
      await routeGate;
      return undefined;
    });
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-stop-1", protocolVersion: PROTOCOL_VERSION, type: "submitMainFromExternal", text: "slow", captureContext: false }));
    ws.send(JSON.stringify({ id: "cmd-stop-2", protocolVersion: PROTOCOL_VERSION, type: "submitMainFromExternal", text: "queued", captureContext: false }));
    await waitForMatchingEvent(ws, (event) => event.type === "ack" && event.commandId === "cmd-stop-2");
    await vi.waitFor(() => expect(route).toHaveBeenCalledTimes(1));

    // A stop() that waited for the blocked route would time the test out.
    await server.stop();

    releaseRoute();
    await (server as unknown as { externalEntryChain: Promise<void> }).externalEntryChain;
    expect(route).toHaveBeenCalledTimes(1);
    expect(route.mock.calls[0]?.[0]).toMatchObject({ transcript: "slow" });
  });

});

function fakeEdgeClient(): EdgeTTSClient {
  return {
    getVoices: async () => [{
      ShortName: "ko-KR-SunHiNeural",
      Locale: "ko-KR",
      Gender: "Female",
      FriendlyName: "SunHi",
      Name: "Microsoft Server Speech Text to Speech Voice (ko-KR, SunHiNeural)",
      SuggestedCodec: "audio-24khz-48kbitrate-mono-mp3",
      Status: "GA",
    }],
    setMetadata: async () => {},
    toStream: () => ({ audioStream: Readable.from([Buffer.from("test-mp3")]) }),
    close: () => {},
  };
}

function makeSession(overrides: Partial<PickyAgentSession> = {}): PickyAgentSession {
  return {
    id: "session-large",
    title: "Large session",
    status: "completed",
    cwd: "/tmp/project",
    createdAt: "2026-05-03T00:00:00.000Z",
    updatedAt: "2026-05-03T00:00:01.000Z",
    lastSummary: "Done",
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    ...overrides,
  };
}

function makeLargeSessionSnapshotFixtures(): PickyAgentSession[] {
  const largeMessageText = "m".repeat(1_000_000);
  return Array.from({ length: 20 }, (_, index) => makeSession({
    id: `large-session-${index}`,
    title: `Large session ${index}`,
    messages: [{
      id: `large-message-${index}`,
      kind: "agent_text",
      createdAt: "2026-08-25T00:00:01.000Z",
      text: largeMessageText,
    }],
  }));
}

function makeNormalSessionBootstrapFixtures(): PickyAgentSession[] {
  return Array.from({ length: 94 }, (_, index) => makeSession({
    id: `bootstrap-session-${index}`,
    title: `Bootstrap session ${index}`,
    messages: [{
      id: `bootstrap-message-${index}`,
      kind: "agent_text",
      createdAt: "2026-08-25T00:00:01.000Z",
      text: `Normal bootstrap message ${index}`,
    }],
  }));
}

async function connectWithHello(): Promise<{ ws: WebSocket; hello: EventEnvelope }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}?token=test-token`);
  const helloPromise = nextEvent(ws);
  await once(ws, "open");
  return { ws, hello: await helloPromise };
}

async function nextEvent(ws: WebSocket): Promise<EventEnvelope> {
  const [data] = (await once(ws, "message")) as [Buffer];
  return JSON.parse(data.toString()) as EventEnvelope;
}

async function registerV2(ws: WebSocket, id: string): Promise<void> {
  ws.send(JSON.stringify({
    id,
    protocolVersion: PROTOCOL_VERSION,
    type: "registerAppCapabilities",
    capabilities: ["sessionProjectionV2"],
  }));
  await waitForEvent(ws, "ack");
}

/** The capability set Picky.app registers today, which the daemon classifies as the desktop profile. */
const PICKY_APP_CAPABILITIES = ["externalEntry", "pushToTalkControl", "settingsControl"];

async function registerDesktopApp(
  ws: WebSocket,
  id: string,
  options: { projection?: boolean; profile?: "core" | "desktop" } = {},
): Promise<void> {
  ws.send(JSON.stringify({
    id,
    protocolVersion: PROTOCOL_VERSION,
    type: "registerAppCapabilities",
    capabilities: options.projection ? [...PICKY_APP_CAPABILITIES, "sessionProjectionV2"] : PICKY_APP_CAPABILITIES,
    ...(options.profile ? { profile: options.profile } : {}),
  }));
  await waitForEvent(ws, "ack");
}

const eventBuffers = new WeakMap<WebSocket, EventEnvelope[]>();

function trackEvents(ws: WebSocket): void {
  if (eventBuffers.has(ws)) return;
  const buffer: EventEnvelope[] = [];
  eventBuffers.set(ws, buffer);
  ws.on("message", (data) => {
    try { buffer.push(JSON.parse(data.toString()) as EventEnvelope); } catch { /* ignore */ }
  });
}

function isProjectionFrame(event: EventEnvelope): boolean {
  return ["sessionProjectionSnapshot", "sessionProjectionTransaction", "sessionProjectionBootstrapComplete"].includes(event.type);
}

async function waitForEvent(ws: WebSocket, type: EventEnvelope["type"], timeoutMs = 2_000): Promise<EventEnvelope> {
  trackEvents(ws);
  const buffer = eventBuffers.get(ws)!;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const index = buffer.findIndex((event) => event.type === type);
    if (index >= 0) {
      const [match] = buffer.splice(index, 1);
      return match!;
    }
    await sleep(20);
  }
  throw new Error(`Timed out waiting for event ${type}; buffered=${buffer.map((e) => e.type).join(",")}`);
}

async function waitForMatchingEvent(
  ws: WebSocket,
  predicate: (event: EventEnvelope) => boolean,
  timeoutMs = 2_000,
): Promise<EventEnvelope> {
  trackEvents(ws);
  const buffer = eventBuffers.get(ws)!;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const index = buffer.findIndex(predicate);
    if (index >= 0) {
      const [match] = buffer.splice(index, 1);
      return match!;
    }
    await sleep(20);
  }
  throw new Error(`Timed out waiting for matching event; buffered=${buffer.map((event) => event.type).join(",")}`);
}

async function nextEventWithin(ws: WebSocket, timeoutMs: number): Promise<EventEnvelope | undefined> {
  return await Promise.race([
    nextEvent(ws),
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), timeoutMs)),
  ]);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 1_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function waitForRegisteredCapability(capability: string): Promise<void> {
  const visibleServer = server as unknown as { firstClientWithCapability: (capability: string) => WebSocket | undefined };
  await waitUntil(() => Boolean(visibleServer.firstClientWithCapability(capability)));
}

function pointerOverlayRequest(id: string): {
  id: string;
  contextId: string;
  contextGeneration: number;
  x: number;
  y: number;
  screenBounds: { x: number; y: number; width: number; height: number };
  screenshotSize: { width: number; height: number };
} {
  return {
    id,
    contextId: `context-${id}`,
    contextGeneration: 1,
    x: 10,
    y: 20,
    screenBounds: { x: 0, y: 0, width: 100, height: 100 },
    screenshotSize: { width: 100, height: 100 },
  };
}

function context(text: string): PickyContextPacket {
  return {
    id: `context-${text}`,
    source: "text",
    capturedAt: "2026-05-01T00:00:00.000Z",
    transcript: text,
    cwd: "/tmp/project",
    screenshots: [],
    inkMarks: [],
  warnings: [],
  };
}
