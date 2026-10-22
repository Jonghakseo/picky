/**
 * Creating a Pickle through the Host with real processes (mock runtime): a client names the new session, and the Host starts
 * that session's child, holds the command until the child is ready, and delivers it there (docs/multi-platform-plan.md 6.7,
 * step 2f). Nobody spawns a child first, and the primary never creates a Pickle for a client.
 */
import { existsSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { SessionStore } from "../session-store.js";
import { contextPacket, Peer, startRealHost, type RealHost } from "./__tests__/real-host.js";

let host: RealHost | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

async function app(real: RealHost): Promise<Peer> {
  const client = await real.open();
  // Registered the way the app is: the child reports its session to a client that keeps a projection view.
  await client.request({ type: "registerAppCapabilities", capabilities: ["pickleBridge", "sessionProjectionV2"], profile: "core" }, 60_000);
  return client;
}

async function runningChildren(control: Peer): Promise<Array<{ sessionId: string; generation: number; port: number }>> {
  return (await control.request({ type: "listPickleDaemons" })).children as Array<{ sessionId: string; generation: number; port: number }>;
}

describe("creating a Pickle through the Host", () => {
  it("gives a new session its own child home and runs its first turn in a child, not in the primary", async () => {
    host = await startRealHost();
    const control = await host.open("/host");
    const client = await app(host);
    expect(await runningChildren(control)).toEqual([]);

    const created = await client.request({ type: "createEmptyPickleSession", sessionId: "session-new-1", context: contextPacket("context-1", host.supportDir) }, 120_000);

    expect(created.type).toBe("ack");
    expect(await runningChildren(control)).toMatchObject([{ sessionId: "session-new-1", generation: 1 }]);
    expect(existsSync(`${host.supportDir}/sessions/session-new-1/session-new-1.json`)).toBe(true);
    expect(existsSync(`${host.supportDir}/sessions/session-new-1.json`)).toBe(false);
    // The first turn is answered by the child that holds the session.
    const reply = await client.requestRaw({ type: "followUp", sessionId: "session-new-1", text: "hello" }, 120_000);
    expect(reply.type).toBe("ack");
    const context = await client.requestRaw({ type: "getAsyncControlContext", sessionId: "session-new-1" }, 60_000);
    expect(context.type).toBe("ack");
    const owner = (await client.waitFor((frame) => frame.type === "asyncControlContext" && frame.requestId === context.commandId, 0, 30_000)) as unknown as { daemonInstanceId: string; releasesRuntime?: boolean };
    expect(owner.releasesRuntime).toBe(true);
  }, 300_000);

  it("refuses an id that already has a session and leaves that session alone", async () => {
    host = await startRealHost();
    const client = await app(host);
    await client.request({ type: "createEmptyPickleSession", sessionId: "session-new-1", context: contextPacket("context-1", host.supportDir) }, 120_000);

    await expect(client.request({ type: "createEmptyPickleSession", sessionId: "session-new-1", context: contextPacket("context-2", host.supportDir) })).rejects.toThrow(/already exists/);

    const control = await host.open("/host");
    expect(await runningChildren(control)).toMatchObject([{ sessionId: "session-new-1", generation: 1 }]);
  }, 300_000);

  it("fails a creation whose child cannot start, and leaves no child and no session home behind", async () => {
    host = await startRealHost();
    const control = await host.open("/host");
    const client = await app(host);

    const reply = await client.requestRaw({ type: "createEmptyPickleSession", sessionId: "session-broken", context: contextPacket("context-1", "/nonexistent/picky-e2e-folder") }, 120_000);

    expect(reply).toMatchObject({ type: "error" });
    expect(await runningChildren(control)).toEqual([]);
    expect(existsSync(`${host.supportDir}/sessions/session-broken`)).toBe(false);
  }, 300_000);

  it("stops the child of a creation the child rejected, and leaves no session home (a duplicate needs a runtime that can resume, which the mock lacks)", async () => {
    host = await startRealHost();
    const control = await host.open("/host");
    const client = await app(host);
    const now = "2026-05-01T00:00:00.000Z";
    await new SessionStore(host.supportDir, { scopeSessionId: "session-source" }).save({
      id: "session-source", revision: 0, title: "Source", status: "completed", cwd: host.supportDir, createdAt: now, updatedAt: now,
      logs: [], tools: [], artifacts: [], changedFiles: [], activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    });

    const reply = await client.requestRaw({ type: "duplicatePickleSession", sessionId: "session-copy", sourceSessionId: "session-source" }, 120_000);

    expect(reply).toMatchObject({ type: "error", message: expect.stringContaining("cannot duplicate") });
    // The Host stopped the child that never had a session; its exit sent the lease back and the primary removed the empty home.
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && ((await runningChildren(control)).length > 0 || existsSync(`${host.supportDir}/sessions/session-copy`))) await new Promise((done) => setTimeout(done, 100));
    expect(await runningChildren(control)).toEqual([]);
    expect(existsSync(`${host.supportDir}/sessions/session-copy`)).toBe(false);
  }, 300_000);
});

/** The primary's own port, which the CLI and the Pi handoff extension reach through the connection file. */
async function primaryConnection(real: RealHost, control: Peer): Promise<Peer> {
  const listed = await control.request({ type: "listPickleDaemons" });
  return Peer.open(`ws://127.0.0.1:${(listed.primary as { port: number }).port}`, real.token);
}

/** The Pickle runs in a child the Host started: its async control owner releases its own runtime, which only a child does. */
async function expectRunsInAChild(client: Peer, control: Peer, sessionId: string): Promise<void> {
  expect((await runningChildren(control)).map((child) => child.sessionId)).toContain(sessionId);
  const reply = await client.requestRaw({ type: "getAsyncControlContext", sessionId }, 60_000);
  const owner = await client.waitFor((frame) => frame.type === "asyncControlContext" && frame.requestId === reply.commandId, 0, 30_000) as unknown as { releasesRuntime?: boolean };
  expect(owner.releasesRuntime).toBe(true);
}

describe("creating a Pickle through the primary, as the CLI and the Pi handoff extension do", () => {
  it("has the Host create `picky pickle-create` in a child: the primary acks with the session id and keeps no flat copy", async () => {
    host = await startRealHost();
    const control = await host.open("/host");
    const client = await app(host);
    const primary = await primaryConnection(host, control);

    // The command is acked at once; the creation's own answer is the externalEntryAck that follows.
    const id = primary.fire({ type: "createPickleFromExternal", title: "CLI Pickle", instructions: "do the thing", captureContext: false, cwd: host.supportDir });
    const ack = await primary.waitFor((frame) => frame.type === "externalEntryAck" && frame.commandId === id, 0, 120_000);

    expect(ack).toMatchObject({ kind: "createPickle", sessionId: expect.any(String) });
    const sessionId = ack.sessionId as string;
    expect(existsSync(`${host.supportDir}/sessions/${sessionId}/${sessionId}.json`)).toBe(true);
    expect(existsSync(`${host.supportDir}/sessions/${sessionId}.json`)).toBe(false);
    await expectRunsInAChild(client, control, sessionId);
  }, 300_000);

  it("has the Host create an unnamed createPickleFromHandoff (the busy Pi handoff) in a child, and replies with the session the child reported", async () => {
    host = await startRealHost();
    const control = await host.open("/host");
    const client = await app(host);
    const primary = await primaryConnection(host, control);

    const reply = await primary.requestRaw({ type: "createPickleFromHandoff", title: "Handoff Pickle", instructions: "continue", cwd: host.supportDir, context: contextPacket("context-handoff", host.supportDir) }, 120_000);

    expect(reply).toMatchObject({ type: "pickleSessionUpdated", session: { title: "Handoff Pickle" } });
    const sessionId = (reply.session as { id: string }).id;
    expect(existsSync(`${host.supportDir}/sessions/${sessionId}/${sessionId}.json`)).toBe(true);
    await expectRunsInAChild(client, control, sessionId);
  }, 300_000);

  it("has the Host create an unnamed createEmptyPickleSession in a child, and the new session reaches a connected client before the primary answers", async () => {
    host = await startRealHost();
    const control = await host.open("/host");
    const client = await app(host);
    const primary = await primaryConnection(host, control);

    const ack = await primary.requestRaw({ type: "createEmptyPickleSession", context: contextPacket("context-empty", host.supportDir) }, 120_000);

    expect(ack.type).toBe("ack");
    // The Host answered after the connected client was sent the session's first frame, so the client already has it.
    const snapshot = client.frames.find((frame) => frame.type === "sessionProjectionSnapshot");
    expect(snapshot).toBeDefined();
    await expectRunsInAChild(client, control, snapshot!.sessionId as string);
  }, 300_000);

  it("pins an idle Pi task (pinPickleSession) into a child home without starting a process, and the first runtime command starts its child", async () => {
    host = await startRealHost();
    const control = await host.open("/host");
    const client = await app(host);
    const primary = await primaryConnection(host, control);

    const reply = await primary.requestRaw({ type: "pinPickleSession", title: "Pinned task", context: { ...contextPacket("context-pin", host.supportDir), source: "cli", transcript: "Finished the report" } }, 60_000);

    expect(reply).toMatchObject({ type: "pickleSessionUpdated", session: { title: "Pinned task", status: "completed" } });
    const sessionId = (reply.session as { id: string }).id;
    expect(existsSync(`${host.supportDir}/sessions/${sessionId}/${sessionId}.json`)).toBe(true);
    expect(existsSync(`${host.supportDir}/sessions/${sessionId}.json`)).toBe(false);
    expect(await runningChildren(control)).toEqual([]);

    // A follow-up lends the lease and starts a child for it. The mock runtime cannot resume a saved Pi session, so that child
    // refuses the follow-up with its own code; the primary would refuse a child session with another one.
    const followUp = await client.requestRaw({ type: "followUp", sessionId, text: "continue" }, 120_000);
    expect(followUp).toMatchObject({ type: "error", code: "runtimeUnavailable" });
    expect((await runningChildren(control)).map((child) => child.sessionId)).toEqual([sessionId]);
  }, 300_000);

  it("fails the creation with the child's reason, and leaves no child, when the folder cannot be used", async () => {
    host = await startRealHost();
    const control = await host.open("/host");
    const primary = await primaryConnection(host, control);

    const reply = await primary.requestRaw({ type: "createPickleFromHandoff", title: "Broken", instructions: "go", cwd: "/nonexistent/picky-e2e-folder", context: contextPacket("context-broken", "/nonexistent/picky-e2e-folder") }, 120_000);

    expect(reply).toMatchObject({ type: "error" });
    expect(await runningChildren(control)).toEqual([]);
  }, 300_000);
});
