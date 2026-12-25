/**
 * The `picky` CLI's Pickle commands through the Host with real processes (mock runtime, Node only): the Pickle lives in the
 * daemon that holds its write lease, and that daemon answers (docs/multi-platform-plan.md 6.7, step 2f, F8a). The client here
 * is what the CLI is: one short connection that never registers for the session projection.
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

function flatSession(id: string, updatedAt: string, extra: Record<string, unknown> = {}) {
  return {
    id, revision: 0, title: `Flat ${id}`, status: "completed" as const, cwd: "/tmp", createdAt: "2026-05-01T00:00:00.000Z", updatedAt,
    logs: ["a log line that a list must not carry"], tools: [], artifacts: [], changedFiles: [],
    activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    ...extra,
  };
}

async function seedFlatPickles(supportDir: string): Promise<void> {
  const store = new SessionStore(supportDir);
  await store.save({
    ...flatSession("session-flat", "2026-05-02T00:00:00.000Z"),
    logs: ["manual pickle: a Pickle of the primary's own home"],
    messages: [
      { id: "m1", kind: "user_text", createdAt: "2026-05-01T00:00:00.000Z", text: "first ask" },
      { id: "m2", kind: "agent_activity", createdAt: "2026-05-01T00:00:01.000Z", text: "ran tools" },
      { id: "m3", kind: "agent_text", createdAt: "2026-05-01T00:00:02.000Z", text: "the answer" },
    ],
  } as never);
  await store.save({ ...flatSession("session-flat-archived", "2026-05-03T00:00:00.000Z"), logs: ["manual pickle: a Pickle of the primary's own home"], archived: true, archivedAt: "2026-05-03T00:00:00.000Z" });
}

async function app(real: RealHost): Promise<Peer> {
  const client = await real.open();
  await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
  return client;
}

async function runningChildren(control: Peer): Promise<string[]> {
  return ((await control.request({ type: "listPickleDaemons" })).children as Array<{ sessionId: string }>).map((child) => child.sessionId);
}

describe("the CLI's Pickle commands through the Host", () => {
  // parity: P23-159
  it("lists the Pickles of every daemon, archived ones included, newest activity first, without their journals", async () => {
    host = await startRealHost({ seed: seedFlatPickles });
    const client = await app(host);
    await client.request({ type: "createEmptyPickleSession", sessionId: "session-child-1", context: contextPacket("c1", host.supportDir) }, 120_000);
    await client.request({ type: "createEmptyPickleSession", sessionId: "session-child-2", context: contextPacket("c2", host.supportDir) }, 120_000);
    const cli = await host.open();

    const reply = await cli.requestRaw({ type: "listPickles" }, 60_000);

    expect(reply.type).toBe("pickleSessionsSnapshot");
    const sessions = reply.sessions as Array<{ id: string; updatedAt: string; messages: unknown[]; logs: string[]; messageJournalAvailable?: boolean }>;
    expect(sessions.map((session) => session.id).sort()).toEqual(["session-child-1", "session-child-2", "session-flat", "session-flat-archived"]);
    expect(sessions.map((session) => session.updatedAt)).toEqual(sessions.map((session) => session.updatedAt).sort().reverse());
    for (const session of sessions) {
      expect(session.messages).toEqual([]);
      expect(session.logs).toEqual([]);
      expect(session.messageJournalAvailable).toBe(false);
    }
    expect(sessions.find((session) => session.id === "session-flat-archived")).toMatchObject({ archived: true });
    // The ack follows the answer, as a daemon sends them, and the Host's own requests to the daemons never reach the client.
    // `requestRaw` returns on the answer, so wait for the ack before counting.
    await cli.waitFor((frame) => frame.type === "ack" && frame.commandId === reply.commandId, 0, 30_000);
    expect(cli.frames.filter((frame) => frame.type === "ack").length).toBe(1);
    expect(cli.frames.filter((frame) => frame.type === "pickleSessionsSnapshot").length).toBe(1);
  }, 300_000);

  // parity: P23-031, P23-159
  it("answers getPickle, setPickleNotifications, and a follow-up from the daemon that holds the Pickle, and starts no child for a stopped one", async () => {
    host = await startRealHost({ seed: seedFlatPickles });
    const control = await host.open("/host");
    const client = await app(host);
    await client.request({ type: "createEmptyPickleSession", sessionId: "session-child-1", context: contextPacket("c1", host.supportDir) }, 120_000);
    const cli = await host.open();

    // The primary holds the legacy Pickle, which the startup migration moved into a child home of its own; the child holds its own.
    expect((await cli.request({ type: "getPickle", sessionId: "session-flat" })).session).toMatchObject({ id: "session-flat", messages: [], messageJournalAvailable: false });
    expect((await cli.request({ type: "getPickle", sessionId: "session-child-1" })).session).toMatchObject({ id: "session-child-1" });
    await expect(cli.request({ type: "getPickle", sessionId: "session-missing" })).rejects.toThrow("Pickle session not found: session-missing");

    const updated = await cli.request({ type: "setPickleNotifications", sessionId: "session-child-1", notifyMainOnCompletion: true, notifyMacOSOnCompletion: true });
    expect(updated.session).toMatchObject({ id: "session-child-1", notifyMainOnCompletion: true, notifyMacOSOnCompletion: true });
    const stored = await new SessionStore(host.supportDir, { scopeSessionId: "session-child-1" }).loadReadOnly("session-child-1");
    expect(stored).toMatchObject({ notifyMainOnCompletion: true, notifyMacOSOnCompletion: true });
    await expect(cli.request({ type: "setPickleNotifications", sessionId: "session-child-1" })).rejects.toThrow("requires notifyMainOnCompletion or notifyMacOSOnCompletion");

    const followed = await cli.request({ type: "controlPickle", pickleAction: "followUp", sessionId: "session-child-1", text: "keep going" }, 120_000);
    expect(followed.session).toMatchObject({ id: "session-child-1" });
    await expect(cli.request({ type: "controlPickle", pickleAction: "steer", sessionId: "session-child-1" })).rejects.toThrow("steer requires text");

    // `picky pickle-show --messages`: the daemon that holds the Pickle adds the end of its conversation (what was said, not the
    // activity lines), which a plain read leaves out.
    const tail = ((await cli.request({ type: "getPickle", sessionId: "session-flat", messages: 5 })).session as { messages: Array<{ kind: string; text?: string }> }).messages;
    expect(tail.map((message) => [message.kind, message.text])).toEqual([["user_text", "first ask"], ["agent_text", "the answer"]]);
    expect(((await cli.request({ type: "getPickle", sessionId: "session-flat", messages: 1 })).session as { messages: unknown[] }).messages).toHaveLength(1);

    // A stopped Pickle: nothing runs, so an abort is done, and reading it starts nothing.
    expect(await runningChildren(control)).toEqual(["session-child-1"]);
    const aborted = await cli.request({ type: "controlPickle", pickleAction: "abort", sessionId: "session-flat" });
    expect(aborted.session).toMatchObject({ id: "session-flat" });
    expect(existsSync(`${host.supportDir}/sessions/session-flat/session-flat.json`)).toBe(true);
    expect(existsSync(`${host.supportDir}/sessions/session-flat.json`)).toBe(false);
  }, 300_000);

  it("refuses whoami for a caller whose daemon does not recognize its binding, and starts no child for it", async () => {
    host = await startRealHost();
    const control = await host.open("/host");
    const client = await app(host);
    const pinned = await client.requestRaw({ type: "pinPickleSession", title: "Pinned", context: { ...contextPacket("pin", host.supportDir), source: "cli", transcript: "done" } }, 60_000);
    const sessionId = (pinned.session as { id: string }).id;
    const cli = await host.open();
    const forged = { bindingId: "binding-gone", sessionId, piSessionId: "pi-gone", generation: 0 };

    // The Pickle's child is gone (or never ran): only a live runtime binding validates, so the primary, which holds it, says it does not know the caller.
    await expect(cli.request({ type: "whoami", callerContext: forged })).rejects.toThrow("This Picky session does not recognize the CLI caller context.");
    await expect(cli.request({ type: "whoami", callerContext: { ...forged, sessionId: "picky" } })).rejects.toThrow("This Picky session does not recognize the CLI caller context.");
    expect(await runningChildren(control)).toEqual([]);
  }, 300_000);

  it("treats an abort of a Pickle whose child is gone as done, and starts no child to stop it", async () => {
    host = await startRealHost();
    const control = await host.open("/host");
    const client = await app(host);
    const pinned = await client.requestRaw({ type: "pinPickleSession", title: "Pinned", context: { ...contextPacket("pin", host.supportDir), source: "cli", transcript: "done" } }, 60_000);
    const sessionId = (pinned.session as { id: string }).id;
    const cli = await host.open();

    const aborted = await cli.request({ type: "controlPickle", pickleAction: "abort", sessionId });

    expect(aborted.session).toMatchObject({ id: sessionId, status: "completed" });
    expect(await runningChildren(control)).toEqual([]);
    // Reading and listing it start nothing either.
    expect((await cli.request({ type: "getPickle", sessionId })).session).toMatchObject({ id: sessionId });
    expect(((await cli.request({ type: "listPickles" })).sessions as Array<{ id: string }>).map((entry) => entry.id)).toEqual([sessionId]);
    expect(await runningChildren(control)).toEqual([]);
  }, 300_000);

  it("does not let the primary answer the list of every Pickle alone", async () => {
    host = await startRealHost({ seed: seedFlatPickles });
    const control = await host.open("/host");
    const primary = await Peer.open(`ws://127.0.0.1:${((await control.request({ type: "listPickleDaemons" })).primary as { port: number }).port}`, host.token);

    await expect(primary.request({ type: "listPickles" })).rejects.toThrow("answered by the Host");
  }, 300_000);
});
