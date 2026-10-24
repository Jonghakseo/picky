/**
 * Archiving and restoring from the phone, through a real Host (mock runtime with async-work tracking): the gateway sends the
 * Host's own `setPickleArchived`, the daemon that holds the Pickle answers it, and the Mac app keeps releasing the archived
 * Pickle's child after its undo window (docs/remote-pwa-implementation.md 2.7). No gateway server and no paired phone are needed:
 * what the phone's command becomes at the Host is the contract, so `executeCommand` runs against the Host with a real `DaemonLink`.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { contextPacket, startRealHost, type Peer, type RealHost } from "../host/__tests__/real-host.js";
import type { AuditLog } from "./audit.js";
import { executeCommand, type CommandContext } from "./command-executor.js";
import { DaemonLink } from "./daemon-link.js";

let host: RealHost | undefined;
let link: DaemonLink | undefined;
afterEach(async () => {
  link?.stop();
  link = undefined;
  await host?.stop();
  host = undefined;
});

interface Setup {
  control: Peer;
  app: Peer;
  /** What the phone's `session.archive` does. */
  phone: (sessionId: string, archived: boolean) => Promise<unknown>;
}

async function start(): Promise<Setup> {
  host = await startRealHost({ env: { PICKY_AGENTD_MOCK_ASYNC_TRACKING: "1" } });
  const control = await host.open("/host");
  const app = await host.open();
  await app.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
  await app.request({ type: "createEmptyPickleSession", sessionId: "s1", context: contextPacket("c1", host.supportDir) }, 120_000);

  const phoneLink = new DaemonLink(`ws://127.0.0.1:${host.port}`, host.token, {
    onSnapshot: () => {},
    onTransaction: () => {},
    onEvent: () => {},
    onConnectionChange: () => {},
  }, "phone-e2e", ["sessionProjectionV2"]);
  link = phoneLink;
  phoneLink.start();
  const deadline = Date.now() + 60_000;
  while (!phoneLink.connected && Date.now() < deadline) await new Promise((done) => setTimeout(done, 25));
  const context: CommandContext = {
    hubConnected: true,
    hubRequest: async () => { throw new Error("the phone's archive must not reach the app's hub"); },
    daemon: () => phoneLink,
    resolveUploads: async () => [],
    waitForSession: async () => true,
    sessionFolder: () => undefined,
    queryRepository: async () => { throw new Error("this test asks no repository question"); },
    audit: { record: () => {} } as unknown as AuditLog,
    onMainSend: () => {},
    onMainSettled: () => {},
  };
  let counter = 0;
  return {
    control,
    app,
    phone: (sessionId, archived) => executeCommand(context, "phone-1", { type: "session.archive", sessionId, archived }, `cmd-${(counter += 1)}`),
  };
}

const children = async (control: Peer) => (await control.request({ type: "listPickleDaemons" })).children as Array<{ sessionId: string }>;
type Stored = { archived?: boolean; archivedAt?: string; asyncControlJournal?: Array<{ fingerprint: string; result: { requestId: string } }> };
const stored = (): Stored => JSON.parse(readFileSync(`${host!.supportDir}/sessions/s1/s1.json`, "utf8")) as Stored;

/** What the app does once an archive's undo window ends: the owner approves its own release for the archive in force, then the app commits it. */
async function releaseAsApp(app: Peer): Promise<void> {
  const owner = await app.asyncContext("s1");
  const prepared = await app.asyncCommand(owner, "s1", "prepareRuntimeRelease", { archiveIntentId: owner.archiveIntentId });
  expect(prepared.outcome).toBe("settled");
  const approval = prepared.releaseApproval as { releaseToken: string; daemonInstanceId: string; runtimeInstanceId: string };
  expect((await app.request({ type: "commitRuntimeRelease", sessionId: "s1", ...approval }, 60_000)).type).toBe("ack");
}

describe("archive and restore from the phone", () => {
  it("archives a Pickle with no work running without a choice, preparing with requireQuiescence like the app's archive without one", async () => {
    const { control, phone } = await start();

    await phone("s1", true);

    expect(stored().archived).toBe(true);
    const prepare = stored().asyncControlJournal?.find((entry) => entry.result.requestId.endsWith(":prepare"));
    expect(JSON.parse(prepare?.fingerprint ?? "{}")).toMatchObject({ type: "prepareSessionArchive", requireQuiescence: true });
    // Archiving does not release the child: the app does, once its undo window ends.
    expect((await children(control)).map((child) => child.sessionId)).toEqual(["s1"]);
  }, 300_000);

  it("refuses with the existing text while work is running, and archives nothing", async () => {
    const { control, app, phone } = await start();
    await app.request({ type: "followUp", sessionId: "s1", text: "work" }, 60_000);

    await expect(phone("s1", true)).rejects.toMatchObject({ code: "rejected", message: "archive_mode_required (continue | stopThenArchive)" });

    expect(stored().archived).toBeFalsy();
    expect((await children(control)).map((child) => child.sessionId)).toEqual(["s1"]);
  }, 300_000);

  it("changes nothing while the Mac's own archive is waiting out its undo window, and the app then releases the child once", async () => {
    const { control, app, phone } = await start();
    await app.request({ type: "setPickleArchived", sessionId: "s1", archived: true, archiveMode: "continue" }, 60_000);
    const before = stored();
    expect(before.archivedAt).toBeDefined();

    await phone("s1", true);

    // The retention clock and the journal are the Mac's; the child still runs until the app's delayed release.
    expect(stored().archivedAt).toBe(before.archivedAt);
    expect(stored().asyncControlJournal).toEqual(before.asyncControlJournal);
    expect((await children(control)).map((child) => child.sessionId)).toEqual(["s1"]);
    await releaseAsApp(app);
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && (await children(control)).length > 0) await new Promise((done) => setTimeout(done, 100));
    expect(await children(control)).toEqual([]);
    expect(stored().archived).toBe(true);
  }, 300_000);

  it("restores an archived Pickle whose child still runs, and reports the real failure when its released owner cannot come back", async () => {
    const { control, app, phone } = await start();
    await phone("s1", true);
    await phone("s1", false);
    expect(stored().archived).toBeFalsy();

    await phone("s1", true);
    await releaseAsApp(app);
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && (await children(control)).length > 0) await new Promise((done) => setTimeout(done, 100));
    expect(await children(control)).toEqual([]);

    // The mock runtime cannot resume a released tracked Pickle with a fresh owner. The phone now hears that, where the app's
    // hub answered ok before the restore had finished.
    await expect(phone("s1", false)).rejects.toMatchObject({ code: "rejected", message: "Fresh async runtime owner unavailable; retained for reconciliation" });
    expect(stored().archived).toBe(true);
  }, 300_000);
});
