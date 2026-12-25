/**
 * Archiving, restoring, renaming, aborting, and deleting a Pickle from the CLI, through a real Host (mock runtime with async-work
 * tracking, Node only): the daemon that holds the Pickle does it (docs/multi-platform-plan.md 6.7, step 2f, F8b). The app is not
 * involved, so every other client's own pending work for the session has to be settled by what the daemon and the Host say.
 *
 * Each test pins a result the CLI printed before the daemon answered these itself (the texts came from the Swift app).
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

async function start(): Promise<{ control: Peer; app: Peer; cli: Peer }> {
  host = await startRealHost({ env: { PICKY_AGENTD_MOCK_ASYNC_TRACKING: "1" } });
  const control = await host.open("/host");
  const app = await host.open();
  await app.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
  await app.request({ type: "createEmptyPickleSession", sessionId: "s1", context: contextPacket("c1", host.supportDir) }, 120_000);
  return { control, app, cli: await host.open() };
}

const children = async (control: Peer) => (await control.request({ type: "listPickleDaemons" })).children as Array<{ sessionId: string; generation: number; port: number }>;
const archived = (reply: Record<string, unknown>) => (reply.session as { archived?: boolean }).archived;
const storedSession = (real: RealHost, id: string) => JSON.parse(readFileSync(`${real.supportDir}/sessions/${id}/${id}.json`, "utf8")) as { title: string; archived?: boolean };

/** The child may leave its emptied folder behind; the primary removes it when the session comes back to it, just after the child has exited. */
const expectNoSessionHome = (real: RealHost, id: string) => expect.poll(() => existsSync(`${real.supportDir}/sessions/${id}`), { timeout: 30_000 }).toBe(false);

describe("archive and restore from the CLI", () => {
  // parity: P21-175
  it("archives a tracked Pickle only once the continue-or-stop choice is made, and prints the owner's refusals as the app did", async () => {
    const { control, cli } = await start();
    await cli.request({ type: "controlPickle", pickleAction: "followUp", sessionId: "s1", text: "work" }, 60_000);

    // Work is running: without a choice the archive is refused with the text `picky pickle-archive` printed before.
    const refused = await cli.requestRaw({ type: "setPickleArchived", sessionId: "s1", archived: true }, 60_000);
    expect(refused).toMatchObject({ type: "error", message: "archive_mode_required (continue | stopThenArchive)" });
    expect(await children(control)).toHaveLength(1);

    const kept = await cli.request({ type: "setPickleArchived", sessionId: "s1", archived: true, archiveMode: "continue" }, 60_000);
    expect(archived(kept)).toBe(true);
    expect(archived(await cli.request({ type: "setPickleArchived", sessionId: "s1", archived: false }, 60_000))).toBe(false);

    const stopped = await cli.request({ type: "setPickleArchived", sessionId: "s1", archived: true, archiveMode: "stopThenArchive" }, 60_000);
    expect(archived(stopped)).toBe(true);
    expect((stopped.session as { status: string }).status).not.toBe("running");
    expect(storedSession(host!, "s1").archived).toBe(true);
  }, 300_000);

  it("treats an abort of a released Pickle as done, and refuses a restore its owner cannot complete with the owner's reason", async () => {
    const { control, app, cli } = await start();
    await cli.request({ type: "setPickleArchived", sessionId: "s1", archived: true, archiveMode: "stopThenArchive" }, 60_000);
    // The app releases the archived child once its undo window ends: prepare, then commit.
    const prepared = await prepareRelease(app);
    const approval = prepared.releaseApproval as { releaseToken: string; daemonInstanceId: string; runtimeInstanceId: string };
    expect((await app.request({ type: "commitRuntimeRelease", sessionId: "s1", ...approval }, 60_000)).type).toBe("ack");
    expect(await children(control)).toEqual([]);
    // Nothing runs, so an abort is done, and it starts no child; a restore starts one to resume the Pickle.
    expect((await cli.request({ type: "controlPickle", pickleAction: "abort", sessionId: "s1" }, 60_000)).type).toBe("pickleSessionUpdated");
    expect(await children(control)).toEqual([]);
    const restored = await cli.requestRaw({ type: "setPickleArchived", sessionId: "s1", archived: false }, 120_000);
    // The mock runtime cannot resume a released tracked Pickle with a fresh owner, so the owner refuses with its own reason: the CLI prints it
    // as the app's restore did, and the Pickle stays archived instead of being half restored.
    expect(restored).toMatchObject({ type: "error", message: "Fresh async runtime owner unavailable; retained for reconciliation" });
    expect(storedSession(host!, "s1").archived).toBe(true);
  }, 300_000);

  // parity: P21-182
  it("cancels a prepared release when another client restores the Pickle, and the late commit fails cleanly", async () => {
    const { control, app, cli } = await start();
    await cli.request({ type: "setPickleArchived", sessionId: "s1", archived: true, archiveMode: "stopThenArchive" }, 60_000);
    const prepared = await prepareRelease(app);
    const approval = prepared.releaseApproval as { releaseToken: string; daemonInstanceId: string; runtimeInstanceId: string };

    const restored = await cli.request({ type: "setPickleArchived", sessionId: "s1", archived: false }, 120_000);

    expect(archived(restored)).toBe(false);
    // The child that held the prepared release keeps running: the restore cancelled the release instead of releasing it.
    expect((await children(control)).map((child) => child.sessionId)).toEqual(["s1"]);
    const late = await app.requestRaw({ type: "commitRuntimeRelease", sessionId: "s1", ...approval }, 60_000);
    expect(late.type).toBe("error");
    expect((await children(control)).map((child) => child.sessionId)).toEqual(["s1"]);
    expect(storedSession(host!, "s1").archived).toBeFalsy();
  }, 300_000);
});

describe("delete from the CLI", () => {
  // parity: P23-159
  it("refuses a Pickle that is not archived, and deletes an archived one: its child stops once, the other clients are told, nothing is left", async () => {
    const { control, app, cli } = await start();
    const childPid = await pidOf(host!, (await children(control))[0]!.port);

    await expect(cli.request({ type: "deletePickle", sessionId: "s1" })).rejects.toThrow("Cannot delete a session that is not archived: s1");
    expect(isPidAlive(childPid)).toBe(true);

    await cli.request({ type: "setPickleArchived", sessionId: "s1", archived: true, archiveMode: "stopThenArchive" }, 60_000);
    expect((await cli.request({ type: "deletePickle", sessionId: "s1" }, 60_000)).type).toBe("ack");

    await app.waitFor((frame) => frame.type === "sessionProjectionRemoved" && frame.sessionId === "s1", 0, 30_000);
    expect(app.frames.filter((frame) => frame.type === "sessionProjectionRemoved")).toHaveLength(1);
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && ((await children(control)).length > 0 || isPidAlive(childPid))) await new Promise((done) => setTimeout(done, 100));
    expect(await children(control)).toEqual([]);
    expect(isPidAlive(childPid)).toBe(false);
    await expectNoSessionHome(host!, "s1");
    expect(((await cli.request({ type: "listPickles" })).sessions as unknown[])).toEqual([]);
  }, 300_000);

  it("lists the Pickles at once after a delete: the deleted session's child exiting does not hold the list up for a Pickle that no longer exists", async () => {
    const { cli } = await start();
    await cli.request({ type: "setPickleArchived", sessionId: "s1", archived: true, archiveMode: "stopThenArchive" }, 60_000);
    expect((await cli.request({ type: "deletePickle", sessionId: "s1" }, 60_000)).type).toBe("ack");

    // Its child's exit sends the lease back, which used to pin the session until a safety bound (several seconds) ended with no frame to lift it.
    const startedAt = Date.now();
    const listed = await cli.request({ type: "listPickles" }, 60_000);

    expect(listed.sessions).toEqual([]);
    expect(Date.now() - startedAt).toBeLessThan(3_000);
  }, 300_000);

  it("lists a Pickle at once after its child exits, with no client keeping a projection: the handover's pin lifts on a frame nobody relays", async () => {
    const { control, app, cli } = await start();
    await cli.request({ type: "setPickleArchived", sessionId: "s1", archived: true, archiveMode: "stopThenArchive" }, 60_000);
    // No Mac app and no phone: the Host's links carry no projection frames, so nothing lifts the pin before its safety bound.
    app.close();
    const prepared = await prepareRelease(cli);
    const approval = prepared.releaseApproval as { releaseToken: string; daemonInstanceId: string; runtimeInstanceId: string };
    expect((await cli.request({ type: "commitRuntimeRelease", sessionId: "s1", ...approval }, 60_000)).type).toBe("ack");

    // Lists taken while the child exits and its lease returns: each answers promptly and holds the Pickle.
    const deadline = Date.now() + 20_000;
    do {
      const startedAt = Date.now();
      const listed = await cli.requestRaw({ type: "listPickles" }, 60_000);
      expect(listed).toMatchObject({ type: "pickleSessionsSnapshot" });
      expect((listed.sessions as Array<{ id: string }>).map((session) => session.id)).toEqual(["s1"]);
      expect(Date.now() - startedAt).toBeLessThan(5_000);
      await new Promise((done) => setTimeout(done, 100));
    } while (Date.now() < deadline && (await children(control)).length > 0);
    expect(await children(control)).toEqual([]);
  }, 300_000);

  // parity: P21-182
  it("ends a prepared release when another client deletes the Pickle: the late commit is refused and nothing is released twice", async () => {
    const { control, app, cli } = await start();
    await cli.request({ type: "setPickleArchived", sessionId: "s1", archived: true, archiveMode: "stopThenArchive" }, 60_000);
    const prepared = await prepareRelease(app);
    const approval = prepared.releaseApproval as { releaseToken: string; daemonInstanceId: string; runtimeInstanceId: string };
    const childPid = await pidOf(host!, (await children(control))[0]!.port);

    expect((await cli.request({ type: "deletePickle", sessionId: "s1" }, 60_000)).type).toBe("ack");
    const late = await app.requestRaw({ type: "commitRuntimeRelease", sessionId: "s1", ...approval }, 60_000);

    expect(late.type).toBe("error");
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && isPidAlive(childPid)) await new Promise((done) => setTimeout(done, 100));
    expect(isPidAlive(childPid)).toBe(false);
    expect(await children(control)).toEqual([]);
    await expectNoSessionHome(host!, "s1");
  }, 300_000);
});

describe("rename racing another client", () => {
  it("lets a delete from another client land after a rename whose requester has already gone, and keeps the write the rename was answered for", async () => {
    const { control, app, cli } = await start();
    await cli.request({ type: "setPickleArchived", sessionId: "s1", archived: true, archiveMode: "stopThenArchive" }, 60_000);
    const renamer = await host!.open();

    // The rename is on the wire and its requester is gone before the child answers; another client deletes right behind it.
    renamer.fire({ type: "renameSession", sessionId: "s1", title: "Renamed then deleted" });
    renamer.close();
    const deleted = await cli.requestRaw({ type: "deletePickle", sessionId: "s1" }, 60_000);

    expect(deleted.type).toBe("ack");
    await app.waitFor((frame) => frame.type === "sessionProjectionRemoved" && frame.sessionId === "s1", 0, 30_000);
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && (await children(control)).length > 0) await new Promise((done) => setTimeout(done, 100));
    // The rename does not resurrect the session: no session file is left and no list shows it. The rename really runs here (the requester
    // is a plain client, and `renameSession` needs no app capability), and under load an empty `sessions/s1` folder can remain after the
    // delete; that leftover is older than step 2g (step 2g found it by making this rename real) and holds no data.
    expect(existsSync(`${host!.supportDir}/sessions/s1/s1.json`)).toBe(false);
    expect(existsSync(`${host!.supportDir}/sessions/s1.json`)).toBe(false);
    expect(((await cli.request({ type: "listPickles" })).sessions as unknown[])).toEqual([]);
  }, 300_000);

  // parity: P21-181
  it("never answers a rename that the child's release then loses: a rename that was answered is the stored title", async () => {
    const { control, app, cli } = await start();
    await cli.request({ type: "setPickleArchived", sessionId: "s1", archived: true, archiveMode: "stopThenArchive" }, 60_000);
    const prepared = await prepareRelease(app);
    const approval = prepared.releaseApproval as { releaseToken: string; daemonInstanceId: string; runtimeInstanceId: string };
    const renamer = await host!.open();

    // The rename and the commit that makes the child exit are sent back to back, from two clients.
    const rename = renamer.requestRaw({ type: "renamePickle", sessionId: "s1", title: "Renamed during release" }, 60_000);
    const commit = app.requestRaw({ type: "commitRuntimeRelease", sessionId: "s1", ...approval }, 60_000);
    const [renameReply, commitReply] = await Promise.all([rename, commit]);

    expect(commitReply.type).toBe("ack");
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && (await children(control)).length > 0) await new Promise((done) => setTimeout(done, 100));
    expect(await children(control)).toEqual([]);
    const stored = storedSession(host!, "s1");
    expect(stored.archived).toBe(true);
    // Either the rename was refused (the release fenced it) or it was answered, and then it is what the file holds.
    if (renameReply.type === "pickleSessionUpdated") expect(stored.title).toBe("Renamed during release");
    else expect(renameReply.type).toBe("error");
  }, 300_000);
});

/** What the app does once an archive's undo window ends: the owner approves its own release for the archive in force. */
async function prepareRelease(app: Peer): Promise<Record<string, unknown>> {
  const owner = await app.asyncContext("s1");
  const prepared = await app.asyncCommand(owner, "s1", "prepareRuntimeRelease", { archiveIntentId: owner.archiveIntentId });
  expect(prepared.outcome).toBe("settled");
  return prepared;
}

async function pidOf(real: RealHost, port: number): Promise<number> {
  const peer = await Peer.open(`ws://127.0.0.1:${port}`, real.token);
  const pid = peer.hello.instance?.pid as number;
  peer.close();
  return pid;
}
