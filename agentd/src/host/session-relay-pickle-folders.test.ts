import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testPath } from "../__tests__/test-path.js";
import { FakeClient, FakeNetwork, FakeTopology, completionFrame, registrationCommand, snapshotFrame, type FakeDaemon } from "./__tests__/session-testkit.js";
import { DockLayoutStore, dockLayoutPath } from "./dock-layout-store.js";
import { PickleFoldersStore, pickleFoldersPath } from "./pickle-folders-store.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

const PROTOCOL = "2026-08-25";

let root: string;
let foldersStore: PickleFoldersStore;
let topology: FakeTopology;
let network: FakeNetwork;
let primary: FakeDaemon;
let endpoint: SessionEndpoint;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-relay-pickle-folders-"));
  foldersStore = new PickleFoldersStore(pickleFoldersPath(root), testPath("/Users/example"));
  const dockStore = new DockLayoutStore(dockLayoutPath(root));
  await Promise.all([foldersStore.ready, dockStore.ready]);
  topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
  endpoint = new SessionEndpoint({
    topology,
    connector: network.connector,
    directory: new SessionDirectory("host-test"),
    dockLayoutStore: dockStore,
    pickleFoldersStore: foldersStore,
    timing: { backoff: { initialMs: 1, maxMs: 4 } },
  });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function connect(): { client: FakeClient; send: (frame: object) => void } {
  const client = new FakeClient();
  const connection = endpoint.connect(client);
  return { client, send: (frame) => connection.receive(JSON.stringify(frame)) };
}

const register = (id: string, capabilities: string[]) => ({ id, protocolVersion: PROTOCOL, type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", ...capabilities], profile: "desktop" });
const folderCommand = (id: string, type: string, fields: object) => ({ id, protocolVersion: PROTOCOL, type, ...fields });
const typesOf = (client: FakeClient): unknown[] => client.frames.map((frame) => frame.type);
const latest = (client: FakeClient): { pinned: string[]; recent: string[] } | undefined => {
  const frame = client.framesOfType("pickleFoldersSnapshot").at(-1);
  return frame ? { pinned: frame.pinned as string[], recent: frame.recent as string[] } : undefined;
};

describe("a client that registers pickleFolders", () => {
  it("is given the snapshot before any session frame, and the daemons never see either Host capability", async () => {
    const { client, send } = connect();
    send(register("X", ["dockLayout", "pickleFolders"]));
    await network.quiesce();
    primary.current.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 1 }));
    primary.current.emit(completionFrame("X", "p-e1", ["s1"]));
    await network.quiesce();

    const order = typesOf(client);
    expect(order.indexOf("pickleFoldersSnapshot")).toBeGreaterThan(-1);
    expect(order.indexOf("pickleFoldersSnapshot")).toBeLessThan(order.indexOf("sessionProjectionSnapshot"));
    expect(client.framesOfType("pickleFoldersSnapshot")[0]).toMatchObject({ revision: 0, seeded: false, pinned: [], recent: [] });
    expect(primary.current.frames.find((frame) => frame.type === "registerAppCapabilities")).toMatchObject({ id: "X", capabilities: ["sessionProjectionV2"] });
  });

  it("sees only the snapshots it asked for", async () => {
    const dockOnly = connect();
    const foldersOnly = connect();
    dockOnly.send(register("D", ["dockLayout"]));
    foldersOnly.send(register("F", ["pickleFolders"]));
    await network.quiesce();
    expect(dockOnly.client.framesOfType("pickleFoldersSnapshot")).toEqual([]);
    expect(dockOnly.client.framesOfType("dockLayoutSnapshot")).toHaveLength(1);
    expect(foldersOnly.client.framesOfType("dockLayoutSnapshot")).toEqual([]);
    expect(foldersOnly.client.framesOfType("pickleFoldersSnapshot")).toHaveLength(1);
  });

  it("takes the seed, then intents, never forwards them, and tells the other clients", async () => {
    const actor = connect();
    const watcher = connect();
    actor.send(register("A", ["pickleFolders"]));
    watcher.send(register("W", ["pickleFolders"]));
    await network.quiesce();
    actor.send(folderCommand("seed-1", "seedPickleFolders", { pinned: [testPath("/p")], recent: [testPath("/r")] }));
    await vi.waitFor(() => expect(latest(watcher.client)).toEqual({ pinned: [testPath("/p")], recent: [testPath("/r")] }));
    actor.send(folderCommand("rec-1", "recordPickleFolder", { cwd: "~/work" }));
    await vi.waitFor(() => expect(latest(watcher.client)?.recent).toEqual([testPath("/Users/example/work"), testPath("/r")]));
    expect(actor.client.framesOfType("ack").map((frame) => frame.commandId)).toEqual(expect.arrayContaining(["seed-1", "rec-1"]));
    expect(actor.client.framesOfType("pickleFoldersSnapshot").some((frame) => frame.commandId === "rec-1")).toBe(true);
    expect(primary.current.frames.map((frame) => frame.type)).toEqual(["registerAppCapabilities"]);
  });

  it("refuses a command from a client that did not register the capability, and a malformed one", async () => {
    const bystander = connect();
    bystander.send(registrationCommand("B"));
    await network.quiesce();
    bystander.send(folderCommand("nope", "pinPickleFolder", { cwd: testPath("/x") }));
    await network.quiesce();
    expect(bystander.client.framesOfType("error")).toMatchObject([{ code: "pickleFoldersNotRegistered", commandId: "nope" }]);

    const member = connect();
    member.send(register("M", ["pickleFolders"]));
    await network.quiesce();
    member.send(folderCommand("bad", "pinPickleFolder", { cwd: "" }));
    await network.quiesce();
    expect(member.client.framesOfType("error")).toMatchObject([{ code: "invalidCommand", commandId: "bad" }]);
    expect(foldersStore.snapshot().revision).toBe(0);
  });
});
