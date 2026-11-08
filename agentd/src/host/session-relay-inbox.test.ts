/**
 * Reminders through the Host's session endpoint: any client (the CLI too) may send their commands and gets the result and then the
 * ack, a client that registered `reminders` is kept up to date, and a CLI caller inside a session is vouched for by that session's
 * daemon before the reminder names it as the source. No daemon ever sees a reminder command or the capability.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, type FakeConnection, type FakeDaemon } from "./__tests__/session-testkit.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { InboxService } from "./inbox-service.js";
import { InboxStore } from "./inbox-store.js";
import { PickyDatabase } from "./picky-db.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

let root: string;
let database: PickyDatabase;
let inbox: InboxService;
let topology: FakeTopology;
let network: FakeNetwork;
let primary: FakeDaemon;
let endpoint: SessionEndpoint;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-relay-inbox-"));
  database = new PickyDatabase(path.join(root, "Host", "picky.db"));
  inbox = new InboxService({ store: new InboxStore(database), attachmentsDir: path.join(root, "Host", "inbox-attachments") });
  topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
  endpoint = new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("host-test"), inbox, timing: { backoff: { initialMs: 1, maxMs: 4 } } });
});
afterEach(async () => {
  inbox.stop();
  database.close();
  await rm(root, { recursive: true, force: true });
});

function connect(): { client: FakeClient; send: (frame: object) => void } {
  const client = new FakeClient();
  const connection = endpoint.connect(client);
  return { client, send: (frame) => connection.receive(JSON.stringify(frame)) };
}

const command = (id: string, type: string, fields: object = {}) => ({ id, protocolVersion: PROTOCOL_VERSION, type, ...fields });
const register = (id: string, capabilities: string[]) => command(id, "registerAppCapabilities", { capabilities: ["sessionProjectionV2", ...capabilities], profile: "desktop" });
const callerContext = (sessionId: string) => ({ bindingId: "b", sessionId, piSessionId: "p", generation: 0 });

/** A daemon that answers `whoami` the way a real one does after it validated the caller: the identity, then the ack. */
function vouches(daemon: FakeDaemon, kind: "picky" | "pickle", name: string): void {
  daemon.onReceive = (connection: FakeConnection, frame) => {
    if (frame.type !== "whoami") return;
    const caller = frame.callerContext as { sessionId: string };
    connection.emit({ type: "cliIdentity", commandId: frame.id, identity: { schemaVersion: 1, kind, id: caller.sessionId, name, status: "idle", cwd: null, createdAt: null, group: null } });
    connection.emit({ type: "ack", commandId: frame.id });
  };
}

function child(sessionId: string, port: number): FakeDaemon {
  const daemon = network.addDaemon(port);
  topology.readyChild(sessionId, 1, daemon.port);
  endpoint.topologyChanged();
  return daemon;
}

describe("a client that registers inbox", () => {
  it("is sent the mailbox, then every change and arrival, and the daemons never see the capability", async () => {
    const app = connect();
    app.send(register("r1", ["reminders"]));
    await network.quiesce();
    expect(app.client.framesOfType("remindersSnapshot")).toMatchObject([{ items: [], usage: { items: 0 } }]);
    const forwarded = primary.current.frames.find((frame) => frame.type === "registerAppCapabilities");
    expect(forwarded?.capabilities).not.toContain("reminders");

    const cli = connect();
    cli.send(command("c1", "addReminder", { title: "주간 의존성 점검 리포트", body: "보안 수정 1개", sourceLabel: "weekly-deps" }));
    await network.quiesce();
    await expect.poll(() => cli.client.framesOfType("ack").length).toBe(1);

    expect(cli.client.frames.map((frame) => frame.type).filter((type) => type === "reminderCommandResult" || type === "ack")).toEqual(["reminderCommandResult", "ack"]);
    const item = cli.client.framesOfType("reminderCommandResult")[0]!.item as { id: string; source: unknown; state: string };
    expect(item).toMatchObject({ source: { kind: "cli", label: "weekly-deps" }, state: "new" });
    expect(app.client.framesOfType("remindersSnapshot").at(-1)).toMatchObject({ items: [{ id: item.id, title: "주간 의존성 점검 리포트" }] });
    expect(app.client.framesOfType("reminderDelivered")).toMatchObject([{ item: { id: item.id } }]);
    expect(cli.client.framesOfType("remindersSnapshot")).toEqual([]);
    expect(primary.current.frames.filter((frame) => frame.type === "addReminder")).toEqual([]);
  });
});

describe("picky reminder-add from inside a session", () => {
  it("names the Pickle as the source once the daemon that holds it vouches for the caller", async () => {
    const kid = child("s-pay", 2000);
    vouches(kid, "pickle", "결제 모듈 리팩터");
    const cli = connect();
    await network.quiesce();

    cli.send(command("c1", "addReminder", { title: "PR #812 배포 후 팔로업", deliverAt: new Date(Date.now() + 3_600_000).toISOString(), callerContext: callerContext("s-pay") }));
    await expect.poll(() => cli.client.framesOfType("ack").length).toBe(1);

    expect(kid.current.frames.filter((frame) => frame.type === "whoami")).toHaveLength(1);
    expect(primary.current.frames.filter((frame) => frame.type === "whoami")).toEqual([]);
    expect(cli.client.framesOfType("reminderCommandResult")[0]).toMatchObject({ item: { source: { kind: "pickle", sessionId: "s-pay", label: "결제 모듈 리팩터" }, state: "scheduled" } });
  });

  it("names the main agent when the caller is the main session", async () => {
    vouches(primary, "picky", "Picky");
    const cli = connect();
    await network.quiesce();

    cli.send(command("c1", "addReminder", { title: "회고 초안 다시 보기", callerContext: callerContext("picky") }));
    await expect.poll(() => cli.client.framesOfType("ack").length).toBe(1);

    expect(cli.client.framesOfType("reminderCommandResult")[0]).toMatchObject({ item: { source: { kind: "main", sessionId: "picky", label: "Picky" } } });
  });

  it("refuses the post and stores nothing when the daemon rejects the caller", async () => {
    primary.onReceive = (connection, frame) => {
      if (frame.type === "whoami") connection.emit({ type: "error", commandId: frame.id, code: "bad_message", message: "Caller context does not match" });
    };
    const cli = connect();
    await network.quiesce();

    cli.send(command("c1", "addReminder", { title: "forged", callerContext: callerContext("picky") }));
    await expect.poll(() => cli.client.framesOfType("error").length).toBe(1);

    expect(cli.client.framesOfType("error")[0]).toMatchObject({ commandId: "c1", code: "reminderCallerRejected" });
    expect(await inbox.list()).toEqual([]);
  });
});

describe("the other commands", () => {
  it("lists, opens, handles, and removes, and turns a bad request into an error the caller can read", async () => {
    const { item } = await inbox.post({ title: "설계 결정 정리", body: "본문", source: { kind: "pickle", sessionId: "s-pay" } });
    const cli = connect();
    await network.quiesce();

    cli.send(command("l1", "listReminders", { state: "new" }));
    cli.send(command("o1", "markReminderOpened", { itemId: item.id }));
    cli.send(command("d1", "setReminderDone", { itemId: item.id, done: true }));
    cli.send(command("g1", "getReminder", { itemId: item.id }));
    cli.send(command("x1", "removeReminder", { itemId: item.id }));
    cli.send(command("m1", "getReminder", { itemId: item.id }));
    cli.send(command("b1", "rescheduleReminder", { itemId: item.id }));
    await expect.poll(() => cli.client.framesOfType("ack").length + cli.client.framesOfType("error").length).toBe(7);

    const results = new Map(cli.client.framesOfType("reminderCommandResult").map((frame) => [frame.commandId, frame]));
    expect(results.get("l1")).toMatchObject({ items: [{ id: item.id, state: "new" }] });
    expect(results.get("g1")).toMatchObject({ item: { state: "done", body: "본문" } });
    const errors = new Map(cli.client.framesOfType("error").map((frame) => [frame.commandId, frame.code]));
    expect(errors).toEqual(new Map([["m1", "reminderNotFound"], ["b1", "reminderInvalid"]]));
    expect(await inbox.list()).toEqual([]);
  });
});
