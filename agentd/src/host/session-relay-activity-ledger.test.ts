/** The activity ledger and the medals through the Host's session endpoint: what is counted, for whom, and what stays after a restart. */
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Alarm } from "../features/alarms/schema.js";
import type { AlarmService } from "../features/alarms/alarm-service.js";
import { FakeClient, FakeNetwork, FakeTopology, type FakeDaemon } from "./__tests__/session-testkit.js";
import { dayKey } from "./activity-ledger-medals.js";
import { ActivityLedgerStore, activityLedgerPath } from "./activity-ledger-store.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

const PROTOCOL = "2026-08-25";
type Counts = Record<string, Record<string, number>>;

let root: string;
let store: ActivityLedgerStore;
let network: FakeNetwork;
let primary: FakeDaemon;
let endpoint: SessionEndpoint;
let ring: (alarms: Alarm[]) => void;

/** A Host that starts, with what the one before it left on disk. */
async function start(): Promise<void> {
  store = new ActivityLedgerStore(activityLedgerPath(root));
  await store.ready;
  const topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
  const listeners: Array<(alarms: Alarm[]) => void> = [];
  ring = (alarms) => { for (const listener of listeners) listener(alarms); };
  const alarms = { snapshot: () => [], onChange: (listener: (alarms: Alarm[]) => void) => { listeners.push(listener); return () => undefined; } } as unknown as AlarmService;
  endpoint = new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("host-test"), activityLedgerStore: store, alarms, timing: { backoff: { initialMs: 1, maxMs: 4 } } });
}
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-activity-ledger-"));
  await start();
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

let ids = 0;
async function connect(registration: object = { capabilities: ["sessionProjectionV2", "hubActivity"], profile: "desktop" }) {
  const client = new FakeClient();
  const connection = endpoint.connect(client);
  const send = (type: string, fields: object = {}): string => {
    const id = `command-${(ids += 1)}`;
    connection.receive(JSON.stringify({ id, protocolVersion: PROTOCOL, type, ...fields }));
    return id;
  };
  send("registerAppCapabilities", registration);
  await network.quiesce();
  const upstream = primary.current;
  /** Sends a command and has the daemon answer it. */
  const exchange = async (type: string, fields: object, answer: "ack" | "error" = "ack"): Promise<void> => {
    const commandId = send(type, fields);
    await network.quiesce();
    upstream.emit({ type: answer, commandId, ...(answer === "error" ? { code: "failed", message: "no" } : {}) });
    await network.quiesce();
  };
  const latest = () => client.framesOfType("hubActivitySnapshot").at(-1) as { revision: number; activity: Counts; earned: Record<string, number> } | undefined;
  return { client, send, exchange, emit: (frame: Record<string, unknown>) => upstream.emit(frame), latest };
}
const context = (fields: object = {}) => ({ context: { id: "context", source: "text", transcript: "hi", screenshots: [], ...fields } });
const totals = (activity: Counts | undefined): Record<string, number> => Object.fromEntries(Object.entries(activity ?? {}).map(([kind, days]) => [kind, Object.values(days).reduce((sum, count) => sum + count, 0)]));

const statistics = (records: object[] = []) => ({
  type: "hubStatisticsResult", commandId: "statistics", ok: true,
  snapshot: { generatedAt: new Date().toISOString(), records, usageSamples: [], pendingClassificationCount: 0, classificationEnabled: false },
});
const pickle = { id: "p1", title: "", project: "picky", createdAt: "2026-01-05T03:00:00.000Z", lastActivityAt: "2026-01-05T04:00:00.000Z", followUpCount: 0, delegationCount: 0, reviewCount: 0, category: "fix" };

describe("the activity ledger", () => {
  // parity: P12-001, P16-183, P07-156, P23-131
  it("counts the ten kinds: messages once a daemon took them, what daemons and alarms report, and what only the client sees", async () => {
    const { client, send, exchange, emit, latest } = await connect();
    expect(client.framesOfType("hubActivitySnapshot")).toMatchObject([{ revision: 0, seeded: false, activity: {}, earned: {} }]);
    expect(primary.current.frames[0]).toMatchObject({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"] });

    await exchange("routeTask", context({ source: "voice", screenshots: [{ id: "shot" }] }));
    await exchange("routeTask", context());
    await exchange("routeTask", context({ displayTranscript: "Done" }));
    await exchange("routeTask", context({ source: "voice" }), "error");
    await exchange("followUp", { sessionId: "p1", text: "and", ...context({ source: "voice-follow-up" }) });
    await exchange("steer", { sessionId: "p1", text: "typed", ...context({ source: "text-follow-up" }) });
    for (const id of ["one", "two"]) emit({ type: "pointerOverlayRequested", request: { id, contextId: "reply-1" } });
    emit({ type: "annotationOverlayRequested", request: { id: "three", mode: "clear", annotations: [{}] } });
    emit({ type: "mainTasksUpdated", decisions: [], tasks: [{ id: "t1", status: "completed", updatedAt: "2026-11-03T03:00:00.000Z" }, { id: "t2", status: "running", updatedAt: "2026-11-03T03:00:00.000Z" }] });
    await network.quiesce();
    ring([{ id: "a1", state: "ringing" }, { id: "a2", state: "scheduled" }] as Alarm[]);
    ring([{ id: "a1", state: "ringing" }] as Alarm[]);
    send("recordHubActivity", { activity: "quickInput" });
    send("recordHubActivity", { activity: "spokenReply", activityId: "reply-1" });
    send("recordHubActivity", { activity: "spokenReply", activityId: "reply-1" });
    const last = send("recordHubActivity", { activity: "reviewComment", count: 3 });
    await vi.waitFor(() => expect(client.framesOfType("ack").map(({ commandId }) => commandId)).toContain(last));

    expect(totals(latest()?.activity)).toEqual({ mainMessage: 2, voiceRequest: 2, screenContextRequest: 1, screenGuide: 1, taskCompleted: 1, alarmRang: 1, quickInput: 1, spokenReply: 1, reviewComment: 3 });
    // A Task counts on the day it finished, not on the day this client heard of it.
    expect(latest()?.activity.taskCompleted).toEqual({ [dayKey(Date.parse("2026-11-03T03:00:00.000Z"))]: 1 });
    expect(primary.current.frames.some(({ type }) => type === "recordHubActivity")).toBe(false);
  });

  // parity: P24-041
  it("counts a phone's messages for the user, though the phone is sent nothing", async () => {
    const phone = await connect({ capabilities: ["sessionProjectionV2"], profile: "core" });
    // Nobody keeps their counts in this Host yet.
    await phone.exchange("routeTask", context());
    expect(store.state().revision).toBe(0);

    const desktop = await connect();
    await phone.exchange("routeTask", context());
    await vi.waitFor(() => expect(totals(desktop.latest()?.activity)).toEqual({ mainMessage: 1, remoteRequest: 1 }));
    expect(phone.client.framesOfType("hubActivitySnapshot")).toEqual([]);
  });

  it("leaves a client alone that keeps its own ledger, and refuses its commands", async () => {
    const mac = await connect({ capabilities: ["sessionProjectionV2"], profile: "desktop" });
    await mac.exchange("routeTask", context({ source: "voice" }));
    mac.emit(statistics([pickle]));
    const id = mac.send("recordHubActivity", { activity: "quickInput" });
    await network.quiesce();
    expect(mac.client.framesOfType("error")).toMatchObject([{ commandId: id, code: "hubActivityNotRegistered" }]);
    expect(await readdir(root)).toEqual([]);
  });

  // parity: P12-050
  it("writes medals down, from counts and from the statistics a client is sent, and keeps them when the history no longer proves them", async () => {
    const { send, emit, latest } = await connect();
    for (let count = 0; count < 9; count += 1) send("recordHubActivity", { activity: "quickInput" });
    await vi.waitFor(() => expect(totals(latest()?.activity)).toEqual({ quickInput: 9 }));
    expect(latest()?.earned).toEqual({});
    send("recordHubActivity", { activity: "quickInput" });
    await vi.waitFor(() => expect(Object.keys(latest()!.earned)).toEqual(["quickInput.1"]));
    emit(statistics([pickle]));
    await vi.waitFor(() => expect(latest()?.earned["pickleJar.1"]).toBe(Date.parse(pickle.createdAt)));
    const before = latest();

    await start();
    const again = await connect();
    expect(again.latest()).toEqual({ ...before, id: again.latest()!["id" as never], timestamp: again.latest()!["timestamp" as never] });
    // Resetting the statistics clears the classifications: the daemon answers it, and counts and medals stay.
    const reset = again.send("resetHubStatistics");
    await network.quiesce();
    expect(primary.current.frames.at(-1)).toMatchObject({ id: reset, type: "resetHubStatistics" });
    again.emit(statistics());
    await network.quiesce();
    again.send("recordHubActivity", { activity: "quickInput" });
    await vi.waitFor(() => expect(totals(again.latest()?.activity)).toEqual({ quickInput: 11 }));
    expect(again.latest()?.earned).toEqual(before?.earned);
  });

  it("takes a client's own ledger once, on top of what was counted, and tells the others", async () => {
    const one = await connect();
    const other = await connect();
    one.send("recordHubActivity", { activity: "spokenReply", activityId: "a" });
    const ledger = { days: { spokenReply: { "2026-01-05": 4 }, aNewerKind: { "2026-01-05": 1 } }, seen: { spokenReply: ["b"] }, medals: { "streak.2": 1_000 } };
    one.send("seedHubActivity", { ledger });
    one.send("seedHubActivity", { ledger });
    for (const activityId of ["a", "b", "c"]) one.send("recordHubActivity", { activity: "spokenReply", activityId });
    await vi.waitFor(() => expect(totals(other.latest()?.activity)).toEqual({ spokenReply: 6 }));
    // The lower medal comes with the higher one.
    expect(other.latest()).toMatchObject({ seeded: true, earned: { "streak.1": 1_000, "streak.2": 1_000 } });
  });

  // parity: P12-006
  it("starts empty from a file it cannot read, keeps that file aside, and skips kinds it does not know", async () => {
    const file = activityLedgerPath(root);
    const first = await connect();
    first.send("recordHubActivity", { activity: "quickInput" });
    await vi.waitFor(() => expect(first.latest()?.revision).toBe(1));
    const stored = JSON.parse(await readFile(file, "utf8")) as { ledger: { days: Counts } };
    stored.ledger.days.somethingNew = { "2026-11-05": 2 };
    await writeFile(file, JSON.stringify(stored));
    await start();
    expect(totals(store.state().value.days)).toEqual({ quickInput: 1 });

    await writeFile(file, "{ not json");
    await start();
    expect(store.state().value).toEqual({ days: {}, seen: {}, medals: {} });
    expect((await readdir(path.dirname(file))).some((name) => name.startsWith("activity-ledger.json.corrupt-"))).toBe(true);
    const again = await connect();
    again.send("recordHubActivity", { activity: "quickInput" });
    await vi.waitFor(() => expect(totals(again.latest()?.activity)).toEqual({ quickInput: 1 }));
  });
});
