/**
 * Creating a Pickle through the Host with real processes (mock runtime): a client names the new session, and the Host starts
 * that session's child, holds the command until the child is ready, and delivers it there (docs/multi-platform-plan.md 6.7,
 * step 2f). Nobody spawns a child first, and the primary never creates a Pickle for a client.
 */
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { SessionStore } from "../session-store.js";
import { homeVariables } from "../__tests__/test-home.js";
import { SESSION_ALREADY_EXISTS_MESSAGE } from "./child-lifecycle.js";
import { contextPacket, folderNobodyCanMake, Peer, startRealHost, type RealHost } from "./__tests__/real-host.js";

let host: RealHost | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

async function app(real: RealHost): Promise<Peer> {
  const client = await real.open();
  // Registered the way the app is: the child reports its session to a client that keeps a projection view.
  await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
  return client;
}

/** A client that may also edit the core settings, as the Mac app can. */
async function real(real: RealHost): Promise<Peer> {
  const client = await real.open();
  await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "settingsControl"], profile: "core" }, 60_000);
  return client;
}

/** The notification flags the Pickle's own child saved with its session. */
async function storedFlags(real: RealHost, sessionId: string): Promise<{ notifyMainOnCompletion?: boolean; notifyMacOSOnCompletion?: boolean }> {
  const file = join(real.supportDir, "sessions", sessionId, `${sessionId}.json`);
  const session = JSON.parse(await readFile(file, "utf8")) as { notifyMainOnCompletion?: boolean; notifyMacOSOnCompletion?: boolean };
  return { notifyMainOnCompletion: session.notifyMainOnCompletion, notifyMacOSOnCompletion: session.notifyMacOSOnCompletion };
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

    const reply = await client.requestRaw({ type: "createEmptyPickleSession", sessionId: "session-broken", context: contextPacket("context-1", await folderNobodyCanMake(host.supportDir)) }, 120_000);

    expect(reply).toMatchObject({ type: "error" });
    expect(await runningChildren(control)).toEqual([]);
    expect(existsSync(`${host.supportDir}/sessions/session-broken`)).toBe(false);
  }, 300_000);

  it("stops the child of a creation whose client disconnects while the child starts, and places the next command for that id normally", async () => {
    host = await startRealHost();
    const control = await host.open("/host");
    const client = await app(host);

    // The command is held for the child's start (generation 1); the client goes away before the child can take it.
    client.fire({ type: "createEmptyPickleSession", sessionId: "session-abandoned", context: contextPacket("context-1", host.supportDir) });
    client.close();

    // The id is refused while the abandoned start is still being undone (the child starts, is stopped, its empty home goes), and
    // only then; how long that takes depends on the machine's load, so a fixed wait would race it. It must not stay refused.
    const next = await app(host);
    const deadline = Date.now() + 60_000;
    let created: Record<string, unknown> | undefined;
    while (!created) {
      try {
        created = await next.request({ type: "createEmptyPickleSession", sessionId: "session-abandoned", context: contextPacket("context-2", host.supportDir) }, 120_000);
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes(SESSION_ALREADY_EXISTS_MESSAGE) || Date.now() > deadline) throw error;
        await new Promise((done) => setTimeout(done, 250));
      }
    }
    expect(created.type).toBe("ack");
    // Only the new creation's child runs: the abandoned start's child (generation 1) is gone.
    expect(await runningChildren(control)).toMatchObject([{ sessionId: "session-abandoned", generation: 2 }]);
  }, 300_000);

  // parity: P21-110, P20-050, P19-210
  it("gives a creation that names no notification flags the user's new-Pickle defaults, and leaves a creation that names them alone", async () => {
    host = await startRealHost();
    const client = await real(host);
    await client.request({
      type: "updateCoreSettings",
      value: { "notifications.newPicklesNotifyMainOnCompletion": true, "notifications.newPicklesNotifyMacOSOnCompletion": false },
    });

    await client.request({ type: "createEmptyPickleSession", sessionId: "session-flagless", context: contextPacket("context-1", host.supportDir) }, 120_000);
    await client.request({
      type: "createEmptyPickleSession", sessionId: "session-flagged", context: contextPacket("context-2", host.supportDir),
      notifyMainOnCompletion: false, notifyMacOSOnCompletion: true,
    }, 120_000);

    expect(await storedFlags(host, "session-flagless")).toEqual({ notifyMainOnCompletion: true, notifyMacOSOnCompletion: false });
    expect(await storedFlags(host, "session-flagged")).toEqual({ notifyMainOnCompletion: false, notifyMacOSOnCompletion: true });

    // A default changed later is for Pickles made later.
    await client.request({ type: "updateCoreSettings", value: { "notifications.newPicklesNotifyMainOnCompletion": false, "notifications.newPicklesNotifyMacOSOnCompletion": true } });
    await client.request({ type: "createEmptyPickleSession", sessionId: "session-later", context: contextPacket("context-3", host.supportDir) }, 120_000);
    expect(await storedFlags(host, "session-later")).toEqual({ notifyMainOnCompletion: false, notifyMacOSOnCompletion: true });
    expect(await storedFlags(host, "session-flagless")).toEqual({ notifyMainOnCompletion: true, notifyMacOSOnCompletion: false });
  }, 300_000);

  it("refuses a creation for an id that already has a flat session, and starts no child", async () => {
    host = await startRealHost();
    const control = await host.open("/host");
    const client = await app(host);
    const now = "2026-05-01T00:00:00.000Z";
    // A session of the primary's own home, as the Pickles from before every Pickle got a child still are.
    await new SessionStore(host.supportDir).save({
      id: "session-flat", revision: 0, title: "Flat", status: "completed", cwd: host.supportDir, createdAt: now, updatedAt: now,
      logs: [], tools: [], artifacts: [], changedFiles: [], activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    });

    await expect(client.request({ type: "createEmptyPickleSession", sessionId: "session-flat", context: contextPacket("context-1", host.supportDir) })).rejects.toThrow(/already exists/);

    expect(await runningChildren(control)).toEqual([]);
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

  it("has the Host create `picky pickle-create --empty` as a blank Pickle: it waits for its first message and was given nothing to run", async () => {
    host = await startRealHost();
    const control = await host.open("/host");
    const client = await app(host);
    const primary = await primaryConnection(host, control);

    // The CLI still sends a placeholder title and instructions, for a daemon older than `empty`; this one must not run them.
    const id = primary.fire({ type: "createPickleFromExternal", title: "Untitled Pickle", instructions: "(empty pickle session)", empty: true, captureContext: false, cwd: host.supportDir });
    const ack = await primary.waitFor((frame) => frame.type === "externalEntryAck" && frame.commandId === id, 0, 120_000);

    expect(ack).toMatchObject({ kind: "createPickle", sessionId: expect.any(String) });
    const sessionId = ack.sessionId as string;
    await expectRunsInAChild(client, control, sessionId);
    const cli = await host.open();
    const session = (await cli.request({ type: "getPickle", sessionId, messages: 20 })).session as { status: string; lastSummary?: string; title: string; messages: unknown[] };
    expect(session).toMatchObject({ status: "waiting_for_input", lastSummary: "Ready for instructions", messages: [] });
    expect(session.title).not.toBe("Untitled Pickle");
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

  // parity: P23-180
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

    const folder = await folderNobodyCanMake(host.supportDir);
    const reply = await primary.requestRaw({ type: "createPickleFromHandoff", title: "Broken", instructions: "go", cwd: folder, context: contextPacket("context-broken", folder) }, 120_000);

    expect(reply).toMatchObject({ type: "error" });
    expect(await runningChildren(control)).toEqual([]);
  }, 300_000);
});

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Starts the CLI's own entry point against the connection file the primary wrote, the way `picky` runs in a terminal. */
function startPickyCli(real: RealHost, args: string[], env: NodeJS.ProcessEnv = {}): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((done) => {
    execFile("node", ["--import", "tsx", join(packageRoot, "src", "cli.ts"), ...args], {
      cwd: packageRoot,
      // Not a Pickle's shell and not the main agent, whatever shell runs the tests.
      env: { ...process.env, PICKY_APP_SUPPORT_DIR: real.supportDir, PICKY_CLI_CONTEXT: "", PI_SESSION_ID: "", ...env },
      timeout: 120_000,
    }, (error, stdout, stderr) => done({ stdout, stderr, code: error ? (typeof error.code === "number" ? error.code : 1) : 0 }));
  });
}

describe("`picky pickle-create --wait` for a Pickle that lives in a child", () => {
  it("prints the Pickle's final answer once it settles", async () => {
    host = await startRealHost();
    const control = await host.open("/host");
    const client = await app(host);

    // The mock runtime never finishes a turn by itself, so the test ends the Pickle the way a user would: by stopping it.
    const cli = startPickyCli(host, ["pickle-create", "Wait for me", "--instructions", "say hi", "--no-context", "--cwd", host.supportDir, "--json", "--wait"]);
    let sessionId: string | undefined;
    const deadline = Date.now() + 60_000;
    while (!sessionId && Date.now() < deadline) {
      sessionId = (await runningChildren(control))[0]?.sessionId;
      if (!sessionId) await new Promise((done) => setTimeout(done, 100));
    }
    expect(sessionId).toBeDefined();
    await client.request({ type: "abort", sessionId }, 60_000);

    // The file names the Host, and `--wait` went through the Host: the primary alone cannot answer for a Pickle in a child.
    const info = JSON.parse(await readFile(join(host.supportDir, "agentd-connection.json"), "utf8")) as { url: string; primaryHttpUrl?: string };
    expect(info.url).toBe(`ws://127.0.0.1:${host.port}`);
    expect(info.primaryHttpUrl).not.toContain(String(host.port));

    const result = await cli;
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ack: { sessionId }, reply: expect.stringContaining("Cancelled") });
  }, 300_000);
});

describe("`picky pickle-create --worktree`", () => {
  it("starts the Pickle's child in the new worktree", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "picky-e2e-worktree-")));
    try {
      const repo = join(home, "product");
      execFileSync("git", ["init", "-q", "-b", "main", repo]);
      execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
      host = await startRealHost();

      const result = await startPickyCli(host, ["pickle-create", "Login fix", "--instructions", "fix it", "--no-context", "--worktree", repo, "--branch", "fix/login", "--json"], homeVariables(home));

      const worktreePath = join(home, ".worktrees", "product", "login");
      expect(result.code).toBe(0);
      const ack = JSON.parse(result.stdout) as { sessionId: string; worktree: { path: string; branch: string } };
      expect(ack.worktree).toMatchObject({ path: worktreePath, branch: "fix/login" });
      const file = join(host.supportDir, "sessions", ack.sessionId, `${ack.sessionId}.json`);
      await expect.poll(async () => existsSync(file) && (JSON.parse(await readFile(file, "utf8")) as { cwd?: string }).cwd, { timeout: 60_000 }).toBe(worktreePath);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);
});
