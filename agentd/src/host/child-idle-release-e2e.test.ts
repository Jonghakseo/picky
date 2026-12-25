/**
 * A Pickle's child releases itself when its Pickle is quiet, with real processes (mock runtime with async tracking): a Host, a primary,
 * and a Pickle child on short thresholds. The Host decides, the child commits and exits, the lease goes back to the primary, and the
 * next runtime command starts the next generation.
 *
 * The mock runtime cannot resume a saved Pi session, so a child the Host starts again for a saved session has no runtime and answers a
 * follow-up with `runtimeUnavailable`: only a daemon that holds the session gives that answer. Resumed state (the reconcile that
 * reopens admission, the placeholder returning to its old answer) is covered by the unit tests and the field check only.
 *
 * Everything is throwaway: free ports, a temporary support directory, `PICKY_AGENTD_PARENT_PID` set to this test process. It never
 * touches the user's Picky or its support folder.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contextPacket, startRealHost, type Peer, type RealHost } from "./__tests__/real-host.js";

const SESSION_ID = "pickle-1";
/** The mock runtime resumes nothing, so the answer of a child that holds the session is this refusal. */
const CHILD_REFUSES_RESUME = "runtimeUnavailable";
/** Short thresholds. The Host also keeps a child for 5 s after it placed a command on it, so a release follows its last command by about 6 s. */
const INTERACTED_MS = "700";
const VIEW_MS = "500";

let real: RealHost | undefined;
afterEach(async () => { await real?.stop(); real = undefined; });

async function startHost(env: Record<string, string> = {}): Promise<RealHost> {
  real = await startRealHost({ env: { PICKY_AGENTD_MOCK_ASYNC_TRACKING: "1", PICKY_AGENTD_MOCK_PI_SESSION_FILES: "1", PICKY_CHILD_IDLE_RELEASE_MS: INTERACTED_MS, PICKY_CHILD_VIEW_IDLE_RELEASE_MS: VIEW_MS, ...env } });
  return real;
}

/** The Host started the Pickle's child for the creation command a registered client sent, as the app does. */
async function createPickle(host: RealHost): Promise<{ control: Peer; client: Peer }> {
  const control = await host.open("/host");
  const client = await host.open();
  await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
  expect((await client.request({ type: "createEmptyPickleSession", sessionId: SESSION_ID, context: contextPacket("context-1", host.supportDir) }, 120_000)).type).toBe("ack");
  return { control, client };
}

const children = async (control: Peer) => (await control.request({ type: "listPickleDaemons" })).children as Array<{ sessionId: string; generation: number; port: number }>;
const exited = (control: Peer, generation: number, from = 0) => control.waitFor((frame) => frame.type === "pickleDaemonExited" && frame.sessionId === SESSION_ID && frame.generation === generation, from, 60_000);
const session = (host: RealHost): Record<string, unknown> => JSON.parse(readFileSync(join(host.supportDir, "sessions", SESSION_ID, `${SESSION_ID}.json`), "utf8")) as Record<string, unknown>;
const journalLength = (host: RealHost) => ((session(host).asyncControlJournal as unknown[] | undefined) ?? []).length;
const hostLog = (host: RealHost, text: string) => host.output().split("\n").filter((line) => line.includes(text));

describe("a quiet Pickle's child", () => {
  it("releases itself by its own decision, gives the lease back to the primary, and the next runtime command starts generation 2", async () => {
    const host = await startHost();
    const { control, client } = await createPickle(host);
    expect((await children(control)).map((child) => child.generation)).toEqual([1]);

    // The Host approved a release the child asked for, and the child left by itself (it was not stopped by the Host).
    const gone = await exited(control, 1);
    expect(gone).toMatchObject({ exitCode: 0, requested: false });
    expect(hostLog(host, "idle release approved").length).toBeGreaterThan(0);
    expect(await children(control)).toEqual([]);

    // The lease is the primary's again: a read mark is answered there and starts no child.
    expect((await client.request({ type: "markSessionRead", sessionId: SESSION_ID }, 30_000)).type).toBe("ack");
    expect(await children(control)).toEqual([]);

    // A runtime command starts the next generation, and that child answers (the primary would say "Unknown session").
    const reply = await client.requestRaw({ type: "followUp", sessionId: SESSION_ID, text: "are you back?" }, 120_000);
    expect(reply).toMatchObject({ type: "error", code: CHILD_REFUSES_RESUME });
    expect((await children(control)).map((child) => child.generation)).toEqual([2]);

    // On the session file: waking marked nothing unread, and the whole cycle added at most one journal entry.
    expect(session(host).unread).toBeUndefined();
    expect(journalLength(host)).toBeLessThanOrEqual(1);
  }, 300_000);

  // parity: P23-032
  it("is woken by warmSession alone, releases itself again after the view threshold, and never fails a command that arrives while it commits", async () => {
    const host = await startHost();
    const { control, client } = await createPickle(host);
    await exited(control, 1);

    // Nothing but the hint starts generation 2.
    const framesBefore = control.frames.length;
    expect((await client.request({ type: "warmSession", sessionId: SESSION_ID }, 120_000)).type).toBe("ack");
    expect((await children(control)).map((child) => child.generation)).toEqual([2]);

    // It asks the Host after the view threshold (and the Host's 5 s quiet barrier) and commits. While that happens, a client connects, the CLI
    // lists the Pickles, and another command arrives: each completes without an error.
    const approvedBefore = hostLog(host, "idle release approved").length;
    const deadline = Date.now() + 60_000;
    while (hostLog(host, "idle release approved").length === approvedBefore && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(hostLog(host, "idle release approved").length).toBeGreaterThan(approvedBefore);

    const latecomer = await host.open();
    const registration = await latecomer.requestRaw({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
    const listing = await latecomer.requestRaw({ type: "listPickles" }, 60_000);
    // A command the Host never holds (a tool detail read) reaches the child that is leaving, or the primary: it is answered either way.
    const detailId = client.fire({ type: "getToolHistoryDetail", sessionId: SESSION_ID, toolCallId: "tool-1", expectedSessionFile: "/nowhere/session.jsonl", part: "result" });
    const detail = await client.waitFor((frame) => frame.commandId === detailId || frame.requestId === detailId, 0, 30_000);
    expect(["ack", "toolHistoryDetailResult"]).toContain(detail.type);
    const hint = await client.requestRaw({ type: "warmSession", sessionId: SESSION_ID }, 120_000);
    expect(registration.type).toBe("ack");
    expect(listing.type).toBe("pickleSessionsSnapshot");
    // The hint was answered by the child that was leaving or by the next one, never with an error.
    expect(hint.type).toBe("ack");

    await exited(control, 2, framesBefore);
    expect(hostLog(host, "idle release ended")).toEqual([]);
    expect(session(host).unread).toBeUndefined();
  }, 300_000);

  it("stays up while a turn runs in it", async () => {
    const host = await startHost();
    const { control, client } = await createPickle(host);
    // A follow-up puts the mock turn to work, and the mock never finishes it: the Pickle is running, so it is not quiet.
    await client.requestRaw({ type: "followUp", sessionId: SESSION_ID, text: "work on this" }, 60_000);
    await new Promise((resolve) => setTimeout(resolve, 9_000));

    expect((await children(control)).map((child) => child.generation)).toEqual([1]);
    expect(control.frames.some((frame) => frame.type === "pickleDaemonExited")).toBe(false);
  }, 300_000);
});
