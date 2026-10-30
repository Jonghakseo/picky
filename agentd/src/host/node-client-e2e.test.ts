/**
 * The step-2 exit test (docs/multi-platform-plan.md step 2f, F6): a client written in Node alone creates a Pickle, talks to it, and
 * archives it through a real Host, with no Swift, no spawn command, and no launch values. Everything is real except the model: the
 * Host, its primary, and the Pickle's own child are processes (mock runtime), on a free port in a throwaway support folder.
 *
 * What the app does for each step is what this client does: it names the new session, sends the creation command and nothing
 * else (the Host starts the child), sends a follow-up on the same connection, archives a tracked Pickle through its owner, and
 * has the child approve and commit its own release.
 */
import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { isPidAlive } from "./process.js";
import { contextPacket, Peer, startRealHost, type RealHost } from "./__tests__/real-host.js";

let host: RealHost | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

const SESSION_ID = "session-node-client-1";

async function runningChildren(control: Peer): Promise<Array<{ sessionId: string; generation: number; port: number }>> {
  return (await control.request({ type: "listPickleDaemons" })).children as Array<{ sessionId: string; generation: number; port: number }>;
}

describe("a Node-only client of the Host", () => {
  it("creates a Pickle, talks to it, archives it, and releases its child, and the session stays listed as archived", async () => {
    host = await startRealHost({ env: { PICKY_AGENTD_MOCK_ASYNC_TRACKING: "1" } });
    const control = await host.open("/host");
    const client = await host.open();
    await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
    expect(await runningChildren(control)).toEqual([]);

    // 1. Create: one command that names the session. No spawnPickleDaemon, no launch values.
    const created = await client.request({ type: "createEmptyPickleSession", sessionId: SESSION_ID, context: contextPacket("context-1", host.supportDir) }, 120_000);
    expect(created.type).toBe("ack");
    const [child] = await runningChildren(control);
    expect(child).toMatchObject({ sessionId: SESSION_ID, generation: 1 });
    const owner = await client.asyncContext(SESSION_ID);
    expect(owner.releasesRuntime).toBe(true); // a child holds the session; the primary never releases a runtime
    const snapshot = client.frames.find((frame) => frame.type === "sessionProjectionSnapshot" && frame.sessionId === SESSION_ID);
    expect(snapshot).toBeDefined();
    const childPid = await processIdOf(host, child!.port);
    expect(isPidAlive(childPid)).toBe(true);

    // 2. Talk to it: the first message goes to a fresh child, which answers on the session's projection.
    const before = client.frames.length;
    expect((await client.request({ type: "followUp", sessionId: SESSION_ID, text: "hello from a node client" }, 120_000)).type).toBe("ack");
    const answered = await client.waitFor((frame) => frame.type === "sessionProjectionTransaction" && frame.sessionId === SESSION_ID, before, 60_000);
    expect(answered.revision as number).toBeGreaterThan(snapshot!.revision as number);

    // 3. Archive the tracked Pickle through its owner, stopping the turn the follow-up started (the mock never finishes a turn by
    // itself), and have the child approve and commit its own release, as the app does.
    const archived = await archiveStoppingWork(client, SESSION_ID, "intent-1");
    expect(archived.outcome).toBe("settled");
    const prepareRelease = await client.asyncCommand(await client.asyncContext(SESSION_ID), SESSION_ID, "prepareRuntimeRelease", { archiveIntentId: "intent-1" });
    const approval = prepareRelease.releaseApproval as { releaseToken: string; daemonInstanceId: string; runtimeInstanceId: string };
    const commit = await client.request({ type: "commitRuntimeRelease", sessionId: SESSION_ID, ...approval }, 60_000);
    expect(commit.type).toBe("ack");

    // The Host held the ack until the child's process was gone; its last write is on disk.
    expect(isPidAlive(childPid)).toBe(false);
    expect(await runningChildren(control)).toEqual([]);
    const stored = JSON.parse(readFileSync(`${host.supportDir}/sessions/${SESSION_ID}/${SESSION_ID}.json`, "utf8")) as { archived?: boolean };
    expect(stored.archived).toBe(true);
    expect(existsSync(`${host.supportDir}/sessions/${SESSION_ID}.json`)).toBe(false);

    // 4. The session is still projected, as archived, to a client that connects afterwards: the primary took the lease back.
    const later = await host.open();
    await later.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
    // The ack is the primary's answer; the completion waits for every daemon, so it can arrive after the ack.
    const completion = await later.waitFor((frame) => frame.type === "sessionProjectionBootstrapComplete", 0, 60_000);
    expect(completion?.sessionIds).toContain(SESSION_ID);
    const archivedSnapshot = later.frames.find((frame) => frame.type === "sessionProjectionSnapshot" && frame.sessionId === SESSION_ID);
    expect((archivedSnapshot?.projection as { archived?: boolean } | undefined)?.archived).toBe(true);
  }, 300_000);
});

/**
 * Prepares and executes a stop-then-archive the way the app does (`PickyAsyncOwnerControlCoordinator.archiveSession`): a running
 * Pickle advances its work revision between the owner read and the command, so a `stale` reply reads the owner again and retries
 * the same choice, three attempts in all.
 */
async function archiveStoppingWork(client: Peer, sessionId: string, archiveIntentId: string): Promise<Record<string, unknown>> {
  let last: Record<string, unknown> = {};
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const prepared = await client.asyncCommand(await client.asyncContext(sessionId), sessionId, "prepareSessionArchive", { archiveIntentId });
    last = prepared;
    if (prepared.outcome === "stale") continue;
    expect(prepared.outcome).toBe("settled");
    last = await client.asyncCommand(await client.asyncContext(sessionId), sessionId, "executeSessionArchive", { archiveIntentId, preparationId: prepared.preparationId, mode: "stopThenArchive" });
    if (last.outcome !== "stale") return last;
  }
  return last;
}

/** The process id of the daemon listening on `port`, from the `hello` it sends a new connection. */
async function processIdOf(real: RealHost, port: number): Promise<number> {
  const peer = await Peer.open(`ws://127.0.0.1:${port}`, real.token);
  const pid = peer.hello.instance?.pid as number;
  peer.close();
  return pid;
}
