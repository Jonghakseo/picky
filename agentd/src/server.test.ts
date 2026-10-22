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
import { EdgeTTSService, type EdgeTTSClient } from "./edge-tts-service.js";
import { SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";
import type { PiOAuthHandling } from "./runtime/pi-oauth-service.js";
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

    ws.send(JSON.stringify({ id: "cmd-register-no-projection", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleBridge"] }));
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
      capabilities: ["pickleBridge"],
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

  it("returns session diff responses only to the requesting client", async () => {
    const requester = await connectWithHello();
    const observer = await connectWithHello();
    vi.spyOn(supervisor, "getSessionDiff").mockResolvedValue({
      isGitRepo: true,
      files: [{ path: "source.ts", status: "modified", additions: 2, deletions: 1, diff: "@@ -1 +1 @@", truncated: false }],
      filesTruncated: false,
    });

    requester.ws.send(JSON.stringify({
      id: "cmd-session-diff",
      protocolVersion: PROTOCOL_VERSION,
      type: "getSessionDiff",
      sessionId: "session-diff",
      view: "unstaged",
      requestId: "request-session-diff",
    }));

    await expect(nextEvent(requester.ws)).resolves.toMatchObject({
      type: "sessionDiffResult",
      sessionId: "session-diff",
      view: "unstaged",
      requestId: "request-session-diff",
      isGitRepo: true,
      files: [{ path: "source.ts", additions: 2, deletions: 1 }],
    });
    await expect(nextEventWithin(observer.ws, 50)).resolves.toBeUndefined();
    requester.ws.close();
    observer.ws.close();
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
    expect(piOAuth.logout).toHaveBeenCalledWith("anthropic");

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
      createCronLifecycle: () => ({ reconcile }),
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

  it("rejects an app-owned Pickle handoff when no app client is connected", async () => {
    await expect(server.requestPickleHandoffFromApp({ context: context("app handoff"), title: "App Handoff", instructions: "Do it", cwd: "/tmp/product" })).rejects.toThrow(/handoff unavailable/);
  });

  it("requests an app-owned Pickle handoff only from a capable app client and resolves from completion command", async () => {
    const ignored = await connectWithHello();
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-register", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleHandoff", "pickleBridge"] }));
    await waitForRegisteredCapability("pickleHandoff");
    const pending = server.requestPickleHandoffFromApp({ context: context("app handoff"), title: "App Handoff", instructions: "Do it", cwd: "/tmp/product" });
    const request = await nextEvent(ws);
    expect(request.type).toBe("pickleHandoffRequested");
    if (request.type !== "pickleHandoffRequested") throw new Error("expected handoff request");
    expect(request.title).toBe("App Handoff");
    expect(request.cwd).toBe("/tmp/product");

    ws.send(JSON.stringify({ id: "cmd-complete-handoff", protocolVersion: PROTOCOL_VERSION, type: "completePickleHandoff", requestId: request.requestId, sessionId: "session-child", title: "App Handoff", cwd: "/tmp/product" }));

    await expect(pending).resolves.toEqual({ sessionId: "session-child", title: "App Handoff", cwd: "/tmp/product" });
    await expect(nextEventWithin(ignored.ws, 50)).resolves.toBeUndefined();
    ws.close();
    ignored.ws.close();
  });

  it("rejects app Pickle handoff when connected clients have not registered capability", async () => {
    const { ws } = await connectWithHello();
    await expect(server.requestPickleHandoffFromApp({ context: context("app handoff"), title: "App Handoff", instructions: "Do it", cwd: "/tmp/product" })).rejects.toThrow(/handoff unavailable/);
    ws.close();
  });

  it("resolves a pending app Pickle handoff completed after its recipient reconnects", async () => {
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-register-handoff-reconnect", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleHandoff"] }));
    await waitForRegisteredCapability("pickleHandoff");

    const pending = server.requestPickleHandoffFromApp({ context: context("app handoff"), title: "App Handoff", instructions: "Do it", cwd: "/tmp/product" }, 5_000);
    const request = await waitForEvent(ws, "pickleHandoffRequested");
    if (request.type !== "pickleHandoffRequested") throw new Error("expected handoff request");
    ws.close();
    await sleep(50);

    const { ws: reconnected } = await connectWithHello();
    reconnected.send(JSON.stringify({ id: "cmd-complete-handoff-reconnect", protocolVersion: PROTOCOL_VERSION, type: "completePickleHandoff", requestId: request.requestId, sessionId: "session-child", title: "App Handoff", cwd: "/tmp/product" }));

    await expect(pending).resolves.toEqual({ sessionId: "session-child", title: "App Handoff", cwd: "/tmp/product" });
    reconnected.close();
  });

  it("times out a pending app Pickle handoff whose recipient disconnects and never completes", async () => {
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-register-handoff-timeout", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleHandoff"] }));
    await waitForRegisteredCapability("pickleHandoff");

    const pending = server.requestPickleHandoffFromApp({ context: context("app handoff"), title: "App Handoff", instructions: "Do it", cwd: "/tmp/product" }, 200);
    await waitForEvent(ws, "pickleHandoffRequested");
    ws.close();

    await expect(pending).rejects.toThrow(/timed out/);
  });

  it("keeps a pending app Pickle handoff alive when another client disconnects", async () => {
    const { ws: appWs } = await connectWithHello();
    appWs.send(JSON.stringify({ id: "cmd-register-handoff-primary", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleHandoff"] }));
    await waitForRegisteredCapability("pickleHandoff");
    const { ws: otherWs } = await connectWithHello();

    const pending = server.requestPickleHandoffFromApp({ context: context("app handoff"), title: "App Handoff", instructions: "Do it", cwd: "/tmp/product" });
    const request = await waitForEvent(appWs, "pickleHandoffRequested");
    if (request.type !== "pickleHandoffRequested") throw new Error("expected handoff request");
    otherWs.close();
    await sleep(50);
    appWs.send(JSON.stringify({ id: "cmd-complete-handoff-primary", protocolVersion: PROTOCOL_VERSION, type: "completePickleHandoff", requestId: request.requestId, sessionId: "session-child", title: "App Handoff", cwd: "/tmp/product" }));

    await expect(pending).resolves.toEqual({ sessionId: "session-child", title: "App Handoff", cwd: "/tmp/product" });
    appWs.close();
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

  it("closes the main-agent CLI route to Pickle creation and never asks the app to create one", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({
      id: "cmd-register-main-cli-handoff",
      protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities",
      capabilities: ["pickleHandoff", "externalEntry"],
    }));
    await waitForRegisteredCapability("pickleHandoff");
    trackEvents(app.ws);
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
    expect(eventBuffers.get(app.ws)?.some((event) => event.type === "pickleHandoffRequested" || event.type === "externalEntryAccepted")).toBe(false);
    app.ws.close();
    cli.ws.close();
  });

  it("announces the dock group of a Pickle the main agent created to the app", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-main-group", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["externalEntry"] }));
    await waitForRegisteredCapability("externalEntry");

    server.announceMainPickleGroup("pickle-main-1", "context-main-1", "Release");

    const accepted = await waitForEvent(app.ws, "externalEntryAccepted");
    expect(accepted).toMatchObject({ kind: "createPickle", sessionId: "pickle-main-1", contextId: "context-main-1", group: "Release" });
    app.ws.close();
  });

  it("asks the app for a blank Pickle without sending a title or instructions", async () => {
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-register-empty-handoff", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleHandoff"] }));
    await waitForRegisteredCapability("pickleHandoff");

    const pending = server.requestPickleHandoffFromApp({ context: context("empty"), empty: true, cwd: "/tmp/product" });
    const request = await waitForEvent(ws, "pickleHandoffRequested");
    if (request.type !== "pickleHandoffRequested") throw new Error("expected handoff request");
    expect(request).toMatchObject({ empty: true, cwd: "/tmp/product" });
    expect(request).not.toHaveProperty("title");
    expect(request).not.toHaveProperty("instructions");

    ws.send(JSON.stringify({ id: "cmd-complete-empty-handoff", protocolVersion: PROTOCOL_VERSION, type: "completePickleHandoff", requestId: request.requestId, sessionId: "session-empty", cwd: "/tmp/product" }));
    await expect(pending).resolves.toMatchObject({ sessionId: "session-empty" });
    ws.close();
  });

  it("requests child-aware Pickle bridge operations from a capable app client", async () => {
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-register", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleBridge"] }));
    await waitForRegisteredCapability("pickleBridge");
    const pending = server.requestPickleBridgeFromApp({ operation: "listSessions" });
    const request = await nextEvent(ws);
    expect(request.type).toBe("pickleBridgeRequested");
    if (request.type !== "pickleBridgeRequested") throw new Error("expected bridge request");
    expect(request.operation).toBe("listSessions");

    const session = makeSession({ id: "child-pickle" });
    const groups = [{ id: "research", name: "Research", color: 6, memberSessionIds: ["child-pickle"], collapsed: false }];
    ws.send(JSON.stringify({ id: "cmd-complete-bridge", protocolVersion: PROTOCOL_VERSION, type: "completePickleBridgeRequest", requestId: request.requestId, sessions: [session], groups }));

    await expect(pending).resolves.toMatchObject({
      sessions: [expect.objectContaining({ id: "child-pickle" })],
      groups: [expect.objectContaining({ id: "research", memberSessionIds: ["child-pickle"] })],
    });
    ws.close();
  });

  it("round-trips main-agent Pickle group management through the app bridge", async () => {
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-register-group-bridge", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleBridge"] }));
    await waitForRegisteredCapability("pickleBridge");

    const pending = server.requestPickleBridgeFromApp({
      operation: "manageGroups",
      groupAction: "addMembers",
      groupId: "research",
      sessionIds: ["pickle-1", "pickle-2"],
    });
    const request = await nextEvent(ws);
    expect(request).toMatchObject({
      type: "pickleBridgeRequested",
      operation: "manageGroups",
      groupAction: "addMembers",
      groupId: "research",
      sessionIds: ["pickle-1", "pickle-2"],
    });
    if (request.type !== "pickleBridgeRequested") throw new Error("expected bridge request");

    const groups = [{ id: "research", name: "Research", color: 6, memberSessionIds: ["pickle-1", "pickle-2"], collapsed: false }];
    ws.send(JSON.stringify({
      id: "cmd-complete-group-bridge",
      protocolVersion: PROTOCOL_VERSION,
      type: "completePickleBridgeRequest",
      requestId: request.requestId,
      groups,
    }));

    await expect(pending).resolves.toEqual({ sessions: undefined, groups, session: undefined, delivered: undefined });
    ws.close();
  });

  it("routes CLI dock-group mutations despite a retired disabled setting", async () => {
    await supervisor.setDisabledBuiltinTools(["picky_manage_pickle_groups"]);
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-cli-groups", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleBridge"] }));
    await waitForRegisteredCapability("pickleBridge");
    const cli = await connectWithHello();

    cli.ws.send(JSON.stringify({
      id: "cmd-cli-group-add",
      protocolVersion: PROTOCOL_VERSION,
      type: "manageDockGroups",
      caller: "mainAgent",
      groupAction: "addMembers",
      groupId: "research",
      sessionIds: ["pickle-1", "pickle-2"],
    }));
    const request = await waitForEvent(app.ws, "pickleBridgeRequested");
    expect(request).toMatchObject({
      operation: "manageGroups",
      groupAction: "addMembers",
      groupId: "research",
      sessionIds: ["pickle-1", "pickle-2"],
    });
    if (request.type !== "pickleBridgeRequested") throw new Error("expected bridge request");
    const groups = [{ id: "research", name: "Research", color: 6, memberSessionIds: ["pickle-1", "pickle-2"], collapsed: false }];
    app.ws.send(JSON.stringify({
      id: "cmd-complete-cli-groups",
      protocolVersion: PROTOCOL_VERSION,
      type: "completePickleBridgeRequest",
      requestId: request.requestId,
      groups,
    }));

    const snapshot = await waitForEvent(cli.ws, "dockGroupsSnapshot");
    expect(snapshot).toMatchObject({ groups });
    app.ws.close();
    cli.ws.close();
  });

  it("survives a protocol error on the app socket and fails the pending CLI list instead of crashing", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-bad-frame", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleBridge"] }));
    await waitForRegisteredCapability("pickleBridge");
    const cli = await connectWithHello();

    cli.ws.send(JSON.stringify({ id: "cmd-cli-list-bad-frame", protocolVersion: PROTOCOL_VERSION, type: "listPickles", caller: "mainAgent" }));
    await waitForEvent(app.ws, "pickleBridgeRequested");
    const cliError = waitForEvent(cli.ws, "error");
    const appClosed = once(app.ws, "close");
    // An unmasked client frame is a protocol violation; ws reports it through the
    // same socket "error" path as an oversized reply frame.
    (app.ws as unknown as { _socket: Socket })._socket.write(Buffer.from([0x81, 0x00]));

    await appClosed;
    await expect(cliError).resolves.toMatchObject({ commandId: "cmd-cli-list-bad-frame", message: "Picky app handoff unavailable" });
    const next = await connectWithHello();
    expect(next.hello).toMatchObject({ type: "hello" });
    next.ws.close();
    cli.ws.close();
  });

  it("routes main-agent CLI session operations despite retired disabled settings", async () => {
    await supervisor.setDisabledBuiltinTools(["picky_pickle_sessions", "picky_steer_pickle"]);
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-cli-sessions", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleBridge"] }));
    await waitForRegisteredCapability("pickleBridge");
    const cli = await connectWithHello();
    const session = makeSession({ id: "pickle-cli" });

    cli.ws.send(JSON.stringify({ id: "cmd-cli-list", protocolVersion: PROTOCOL_VERSION, type: "listPickles", caller: "mainAgent" }));
    const listRequest = await waitForEvent(app.ws, "pickleBridgeRequested");
    expect(listRequest).toMatchObject({ operation: "listSessions" });
    if (listRequest.type !== "pickleBridgeRequested") throw new Error("expected list bridge request");
    const listSnapshot = waitForEvent(cli.ws, "pickleSessionsSnapshot");
    app.ws.send(JSON.stringify({ id: "cmd-complete-cli-list", protocolVersion: PROTOCOL_VERSION, type: "completePickleBridgeRequest", requestId: listRequest.requestId, sessions: [session] }));
    await expect(listSnapshot).resolves.toMatchObject({ commandId: "cmd-cli-list", sessions: [expect.objectContaining({ id: "pickle-cli" })] });

    cli.ws.send(JSON.stringify({ id: "cmd-cli-steer", protocolVersion: PROTOCOL_VERSION, type: "controlPickle", caller: "mainAgent", pickleAction: "steer", sessionId: "pickle-cli", text: "focus" }));
    const steerRequest = await waitForEvent(app.ws, "pickleBridgeRequested");
    expect(steerRequest).toMatchObject({ operation: "steer", sessionId: "pickle-cli", text: "focus" });
    if (steerRequest.type !== "pickleBridgeRequested") throw new Error("expected steer bridge request");
    const steerUpdate = waitForEvent(cli.ws, "pickleSessionUpdated");
    app.ws.send(JSON.stringify({ id: "cmd-complete-cli-steer", protocolVersion: PROTOCOL_VERSION, type: "completePickleBridgeRequest", requestId: steerRequest.requestId, session }));
    await expect(steerUpdate).resolves.toMatchObject({ commandId: "cmd-cli-steer", session: { id: "pickle-cli" } });

    cli.ws.send(JSON.stringify({ id: "cmd-cli-archive", protocolVersion: PROTOCOL_VERSION, type: "setPickleArchived", caller: "mainAgent", sessionId: "pickle-cli", archived: true }));
    const archiveRequest = await waitForEvent(app.ws, "pickleBridgeRequested");
    expect(archiveRequest).toMatchObject({ operation: "setArchived", sessionId: "pickle-cli", archived: true });
    if (archiveRequest.type !== "pickleBridgeRequested") throw new Error("expected archive bridge request");
    const archiveAck = waitForEvent(cli.ws, "pickleSessionUpdated");
    app.ws.send(JSON.stringify({ id: "cmd-complete-cli-archive", protocolVersion: PROTOCOL_VERSION, type: "completePickleBridgeRequest", requestId: archiveRequest.requestId, session: { ...session, archived: true }, delivered: true }));
    await expect(archiveAck).resolves.toMatchObject({ commandId: "cmd-cli-archive", session: { id: "pickle-cli", archived: true } });

    cli.ws.send(JSON.stringify({ id: "cmd-cli-delete", protocolVersion: PROTOCOL_VERSION, type: "deletePickle", caller: "mainAgent", sessionId: "pickle-cli" }));
    const deleteRequest = await waitForEvent(app.ws, "pickleBridgeRequested");
    expect(deleteRequest).toMatchObject({ operation: "delete", sessionId: "pickle-cli" });
    if (deleteRequest.type !== "pickleBridgeRequested") throw new Error("expected delete bridge request");
    const deleteSnapshot = waitForEvent(cli.ws, "pickleSessionsSnapshot");
    app.ws.send(JSON.stringify({ id: "cmd-complete-cli-delete", protocolVersion: PROTOCOL_VERSION, type: "completePickleBridgeRequest", requestId: deleteRequest.requestId, sessions: [], delivered: true }));
    await expect(deleteSnapshot).resolves.toMatchObject({ commandId: "cmd-cli-delete", sessions: [] });

    app.ws.close();
    cli.ws.close();
  });

  it("routes CLI Pickle notification changes to the app owner and rejects unconfirmed results", async () => {
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-cli-notify", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleBridge"] }));
    await waitForRegisteredCapability("pickleBridge");
    const cli = await connectWithHello();
    const session = makeSession({ id: "pickle-notify", notifyMainOnCompletion: false, notifyMacOSOnCompletion: false });

    cli.ws.send(JSON.stringify({ id: "cmd-cli-notify-empty", protocolVersion: PROTOCOL_VERSION, type: "setPickleNotifications", sessionId: "pickle-notify" }));
    await expect(waitForEvent(cli.ws, "error")).resolves.toMatchObject({ commandId: "cmd-cli-notify-empty" });

    cli.ws.send(JSON.stringify({ id: "cmd-cli-notify", protocolVersion: PROTOCOL_VERSION, type: "setPickleNotifications", caller: "mainAgent", sessionId: "pickle-notify", notifyMacOSOnCompletion: true }));
    const request = await waitForEvent(app.ws, "pickleBridgeRequested");
    expect(request).toMatchObject({ operation: "setNotifications", sessionId: "pickle-notify", notifyMacOSOnCompletion: true });
    expect(request).not.toHaveProperty("notifyMainOnCompletion");
    if (request.type !== "pickleBridgeRequested") throw new Error("expected notification bridge request");
    const update = waitForEvent(cli.ws, "pickleSessionUpdated");
    app.ws.send(JSON.stringify({ id: "cmd-complete-cli-notify", protocolVersion: PROTOCOL_VERSION, type: "completePickleBridgeRequest", requestId: request.requestId, session: { ...session, notifyMacOSOnCompletion: true }, delivered: true }));
    await expect(update).resolves.toMatchObject({ commandId: "cmd-cli-notify", session: { id: "pickle-notify", notifyMainOnCompletion: false, notifyMacOSOnCompletion: true } });

    cli.ws.send(JSON.stringify({ id: "cmd-cli-notify-stale", protocolVersion: PROTOCOL_VERSION, type: "setPickleNotifications", sessionId: "pickle-notify", notifyMainOnCompletion: true }));
    const staleRequest = await waitForEvent(app.ws, "pickleBridgeRequested");
    if (staleRequest.type !== "pickleBridgeRequested") throw new Error("expected notification bridge request");
    const rejection = waitForEvent(cli.ws, "error");
    app.ws.send(JSON.stringify({ id: "cmd-complete-cli-notify-stale", protocolVersion: PROTOCOL_VERSION, type: "completePickleBridgeRequest", requestId: staleRequest.requestId, session, delivered: true }));
    await expect(rejection).resolves.toMatchObject({ commandId: "cmd-cli-notify-stale", message: expect.stringContaining("do not match") });

    app.ws.close();
    cli.ws.close();
  });

  it("routes main-agent CLI abort despite a retired disabled setting", async () => {
    await supervisor.setDisabledBuiltinTools(["picky_abort_pickle"]);
    const app = await connectWithHello();
    app.ws.send(JSON.stringify({ id: "cmd-register-cli-abort", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleBridge"] }));
    await waitForRegisteredCapability("pickleBridge");
    const cli = await connectWithHello();
    const session = makeSession({ id: "pickle-1", status: "cancelled" });

    cli.ws.send(JSON.stringify({
      id: "cmd-main-cli-abort",
      protocolVersion: PROTOCOL_VERSION,
      type: "controlPickle",
      pickleAction: "abort",
      caller: "mainAgent",
      sessionId: "pickle-1",
    }));

    const request = await waitForEvent(app.ws, "pickleBridgeRequested");
    expect(request).toMatchObject({ operation: "abort", sessionId: "pickle-1" });
    if (request.type !== "pickleBridgeRequested") throw new Error("expected abort bridge request");
    const update = waitForEvent(cli.ws, "pickleSessionUpdated");
    app.ws.send(JSON.stringify({
      id: "cmd-complete-cli-abort",
      protocolVersion: PROTOCOL_VERSION,
      type: "completePickleBridgeRequest",
      requestId: request.requestId,
      session,
    }));
    await expect(update).resolves.toMatchObject({ session: { id: "pickle-1", status: "cancelled" } });
    app.ws.close();
    cli.ws.close();
  });

  it("rejects a pending Pickle bridge request when its recipient disconnects", async () => {
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-register-bridge-disconnect", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleBridge"] }));
    await waitForRegisteredCapability("pickleBridge");

    const pending = server.requestPickleBridgeFromApp({ operation: "listSessions" }, 5_000);
    await waitForEvent(ws, "pickleBridgeRequested");
    const rejection = pending.then(
      () => { throw new Error("expected bridge request to reject"); },
      (error: Error) => error,
    );
    ws.close();

    await expect(Promise.race([
      rejection,
      sleep(100).then(() => { throw new Error("bridge request did not reject after recipient disconnect"); }),
    ])).resolves.toMatchObject({ message: expect.stringMatching(/handoff unavailable/) });
  });

  it("keeps a pending Pickle bridge request alive when another client disconnects", async () => {
    const { ws: appWs } = await connectWithHello();
    appWs.send(JSON.stringify({ id: "cmd-register-bridge-primary", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleBridge"] }));
    await waitForRegisteredCapability("pickleBridge");
    const { ws: otherWs } = await connectWithHello();

    const pending = server.requestPickleBridgeFromApp({ operation: "listSessions" });
    const request = await waitForEvent(appWs, "pickleBridgeRequested");
    if (request.type !== "pickleBridgeRequested") throw new Error("expected bridge request");
    otherWs.close();
    await sleep(50);
    appWs.send(JSON.stringify({ id: "cmd-complete-bridge-primary", protocolVersion: PROTOCOL_VERSION, type: "completePickleBridgeRequest", requestId: request.requestId, sessions: [] }));

    await expect(pending).resolves.toEqual({ sessions: [] });
    appWs.close();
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

  it("submitMainFromExternal with captureContext=true acks with error when no app is registered", async () => {
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({
      id: "cmd-cli-submit-no-app",
      protocolVersion: PROTOCOL_VERSION,
      type: "submitMainFromExternal",
      text: "need context",
      captureContext: true,
    }));
    const ack = await waitForEvent(ws, "externalEntryAck");
    expect(ack).toMatchObject({
      commandId: "cmd-cli-submit-no-app",
      kind: "submitMain",
      errorMessage: expect.stringContaining("unavailable"),
    });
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
    expect(accepted).toMatchObject({ commandId: "cmd-cli-pickle-bridge", kind: "createPickle", contextId: "context-cli-bridge", group: "Research" });
    if (accepted.type === "externalEntryAccepted") expect(accepted.sessionId).toBeDefined();

    const ack = await waitForEvent(cliWs, "externalEntryAck");
    expect(ack).toMatchObject({ commandId: "cmd-cli-pickle-bridge", kind: "createPickle" });
    if (ack.type === "externalEntryAck") expect(ack.sessionId).toBeDefined();
    // The Host is asked with the context the app captured and the defaults the app answered.
    expect(host.requests).toMatchObject([{ context: { id: "context-cli-bridge", source: "cli", cwd: "/tmp/captured" }, title: "Bridge pickle", instructions: "do the bridged thing", cwd: "/tmp/captured", notifyMainOnCompletion: true, notifyMacOSOnCompletion: true }]);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ id: "context-cli-bridge", source: "cli", cwd: "/tmp/captured" }),
      expect.objectContaining({ title: "Bridge pickle", instructions: "do the bridged thing", notifyMainOnCompletion: true, notifyMacOSOnCompletion: true }),
    );
    appWs.close();
    cliWs.close();
  });

  it("listDockGroups round-trips groups through the registered app", async () => {
    const { ws: appWs } = await connectWithHello();
    appWs.send(JSON.stringify({
      id: "cmd-register-groups",
      protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities",
      capabilities: ["externalEntry"],
    }));
    await waitForRegisteredCapability("externalEntry");

    const { ws: cliWs } = await connectWithHello();
    cliWs.send(JSON.stringify({ id: "cmd-list-groups", protocolVersion: PROTOCOL_VERSION, type: "listDockGroups" }));

    const request = await waitForEvent(appWs, "dockGroupsRequested");
    const requestId = request.type === "dockGroupsRequested" ? request.requestId : "";
    appWs.send(JSON.stringify({
      id: "cmd-complete-groups",
      protocolVersion: PROTOCOL_VERSION,
      type: "completeDockGroupsRequest",
      requestId,
      groups: [{ id: "group-1", name: "Research", color: 6, memberSessionIds: ["p-1"], collapsed: false }],
    }));

    const snapshot = await waitForEvent(cliWs, "dockGroupsSnapshot");
    expect(snapshot).toMatchObject({ type: "dockGroupsSnapshot", groups: [{ id: "group-1", name: "Research", memberSessionIds: ["p-1"] }] });
    appWs.close();
    cliWs.close();
  });

  it("rejects pending dock group requests when the registered app disconnects", async () => {
    const { ws: appWs } = await connectWithHello();
    appWs.send(JSON.stringify({
      id: "cmd-register-groups-disconnect",
      protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities",
      capabilities: ["externalEntry"],
    }));
    await waitForRegisteredCapability("externalEntry");

    const { ws: cliWs } = await connectWithHello();
    cliWs.send(JSON.stringify({ id: "cmd-list-groups-disconnect", protocolVersion: PROTOCOL_VERSION, type: "listDockGroups" }));

    await waitForEvent(appWs, "dockGroupsRequested");
    const pendingError = waitForEvent(cliWs, "error", 500);
    appWs.close();

    await expect(pendingError).resolves.toMatchObject({
      type: "error",
      commandId: "cmd-list-groups-disconnect",
      message: expect.stringContaining("dock groups unavailable"),
    });
    cliWs.close();
  });

  it("keeps pending dock group requests alive when a different registered app disconnects", async () => {
    const { ws: appWs } = await connectWithHello();
    appWs.send(JSON.stringify({
      id: "cmd-register-groups-primary",
      protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities",
      capabilities: ["externalEntry"],
    }));
    await waitForRegisteredCapability("externalEntry");

    const { ws: otherAppWs } = await connectWithHello();
    otherAppWs.send(JSON.stringify({
      id: "cmd-register-groups-secondary",
      protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities",
      capabilities: ["externalEntry"],
    }));
    await sleep(20);

    const { ws: cliWs } = await connectWithHello();
    cliWs.send(JSON.stringify({ id: "cmd-list-groups-survives-other-close", protocolVersion: PROTOCOL_VERSION, type: "listDockGroups" }));

    const request = await waitForEvent(appWs, "dockGroupsRequested");
    const requestId = request.type === "dockGroupsRequested" ? request.requestId : "";
    otherAppWs.close();
    await sleep(50);

    appWs.send(JSON.stringify({
      id: "cmd-complete-groups-primary",
      protocolVersion: PROTOCOL_VERSION,
      type: "completeDockGroupsRequest",
      requestId,
      groups: [{ id: "group-1", name: "Research", color: 6, memberSessionIds: [], collapsed: false }],
    }));

    const snapshot = await waitForEvent(cliWs, "dockGroupsSnapshot");
    expect(snapshot).toMatchObject({ type: "dockGroupsSnapshot", groups: [{ id: "group-1", name: "Research" }] });
    appWs.close();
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
    // Real life: agentd is shutting down while a CLI submit is still queued. The
    // chain must short-circuit so stop() returns promptly instead of waiting for
    // every pending route call to settle naturally. We can't reliably assert that
    // the queued entries receive an ack — stop() closes their ws before the chain
    // reaches them — but the externalEntryStopping flag must drain the queue.
    const route = vi.spyOn(supervisor, "route").mockImplementation(async () => {
      await sleep(500);
      return undefined;
    });
    const { ws } = await connectWithHello();
    ws.send(JSON.stringify({ id: "cmd-stop-1", protocolVersion: PROTOCOL_VERSION, type: "submitMainFromExternal", text: "slow", captureContext: false }));
    ws.send(JSON.stringify({ id: "cmd-stop-2", protocolVersion: PROTOCOL_VERSION, type: "submitMainFromExternal", text: "queued", captureContext: false }));
    await sleep(10);

    const stopStartedAt = Date.now();
    await server.stop();
    const stopDurationMs = Date.now() - stopStartedAt;

    // Without the stopping flag the chain would block stop() until both 500ms
    // route mocks settled (>1s total); the short-circuit keeps it well under that.
    expect(stopDurationMs).toBeLessThan(800);
    void route;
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
const PICKY_APP_CAPABILITIES = ["pickleHandoff", "pickleBridge", "externalEntry", "pushToTalkControl", "settingsControl"];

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

it.each(["delivery-only", "unconfirmed-state", "wrong-owner"])("rejects %s as an owner archive result instead of manufacturing archived state", async (caseName) => {
  const app = await connectWithHello();
  app.ws.send(JSON.stringify({ id: "register-w5-bridge", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["pickleBridge"] }));
  await waitForRegisteredCapability("pickleBridge");
  const cli = await connectWithHello();
  cli.ws.send(JSON.stringify({ id: "w5-archive", protocolVersion: PROTOCOL_VERSION, type: "setPickleArchived", sessionId: "child", archived: true, archiveMode: "stopThenArchive" }));
  const request = await waitForEvent(app.ws, "pickleBridgeRequested");
  expect(request).toMatchObject({ operation: "setArchived", archiveMode: "stopThenArchive" });
  if (request.type !== "pickleBridgeRequested") throw new Error("expected bridge request");
  const rejected = waitForEvent(cli.ws, "error");
  app.ws.send(JSON.stringify({ id: "complete-w5-bridge", protocolVersion: PROTOCOL_VERSION, type: "completePickleBridgeRequest", requestId: request.requestId, delivered: true,
    ...(caseName === "delivery-only" ? {} : { session: makeSession({ id: caseName === "wrong-owner" ? "another-child" : "child", archived: caseName === "wrong-owner" }) }) }));
  await expect(rejected).resolves.toMatchObject({ commandId: "w5-archive" });
  app.ws.close(); cli.ws.close();
});
