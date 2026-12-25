/**
 * Dock groups with real processes (mock runtime, Node only): `picky pickle-group-*` is answered from the Host's layout, a group
 * archive reaches each member's own daemon, and a Pickle created into a group, by the HUD's command or by the CLI's `--group`, is in
 * that group in the layout every client has before the first frame of the session (docs/multi-platform-plan.md 6.7, step 2f, F9).
 */
import { afterEach, describe, expect, it } from "vitest";
import { contextPacket, folderNobodyCanMake, Peer, startRealHost, type Frame, type RealHost } from "./__tests__/real-host.js";

let host: RealHost | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

type Entry = { kind: string; id?: string; group?: { id: string; name: string; memberSessionIDs: string[] } };
const shapeOf = (frame: Frame | undefined): string[] => ((frame?.layout as { entries: Entry[] } | undefined)?.entries ?? []).map((entry) => (entry.kind === "session" ? String(entry.id) : `${entry.group?.name}[${entry.group?.memberSessionIDs.join(",")}]`));
const layouts = (peer: Peer): Frame[] => peer.frames.filter((frame) => frame.type === "dockLayoutSnapshot");

/** The app: a client that keeps a projection view and the dock, with its layout handed over to the Host. */
async function app(real: RealHost, entries: unknown[] = []): Promise<Peer> {
  const client = await real.open();
  await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "dockLayout"], profile: "core" }, 60_000);
  await client.request({ type: "seedDockLayout", layout: { entries } }, 60_000);
  return client;
}

async function create(client: Peer, real: RealHost, sessionId: string, fields: Record<string, unknown> = {}): Promise<Frame> {
  return await client.request({ type: "createEmptyPickleSession", sessionId, context: contextPacket(`context-${sessionId}`, real.supportDir), ...fields }, 120_000);
}

async function later(check: () => void | Promise<void>, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((done) => setTimeout(done, 50));
    }
  }
}

/** The index of the first layout snapshot that has the session in a group named `group`, and of the session's first projection frame. */
function order(peer: Peer, sessionId: string, group: string): { layout: number; frame: number } {
  return {
    layout: peer.frames.findIndex((frame) => frame.type === "dockLayoutSnapshot" && shapeOf(frame).some((entry) => entry.startsWith(`${group}[`) && entry.includes(sessionId))),
    frame: peer.frames.findIndex((frame) => frame.type === "sessionProjectionSnapshot" && frame.sessionId === sessionId),
  };
}

describe("the CLI's group commands through the Host", () => {
  it("lists, creates, fills, empties, and removes groups of Pickles that live in different daemons, and archives a group through each member's owner", async () => {
    host = await startRealHost({ env: { PICKY_AGENTD_MOCK_ASYNC_TRACKING: "1" } });
    const client = await app(host);
    await create(client, host, "s-one");
    await create(client, host, "s-two");
    const cli = await host.open();

    const made = await groupsReply(cli, { type: "manageDockGroups", groupAction: "create", name: "  Research  ", sessionIds: ["s-one"] }, 60_000);
    expect(made.type).toBe("dockGroupsSnapshot");
    const groupId = (made.groups as Array<{ id: string }>)[0]!.id;
    expect(made.groups).toMatchObject([{ name: "Research", memberSessionIds: ["s-one"], collapsed: false }]);
    expect((made.groups as Array<{ color: number }>)[0]!.color).not.toBe(6);
    // No commandId on the snapshot: the CLI matches it by type alone. The ack follows.
    expect(made).not.toHaveProperty("commandId");
    await later(() => expect(cli.frames.filter((frame) => frame.type === "ack")).toHaveLength(1));
    await later(() => expect(shapeOf(layouts(client).at(-1))).toEqual(["s-two", "Research[s-one]"]));

    const added = await groupsReply(cli, { type: "manageDockGroups", groupAction: "addMembers", groupId, sessionIds: ["s-two"] }, 60_000);
    expect(added.groups).toMatchObject([{ id: groupId, memberSessionIds: ["s-one", "s-two"] }]);
    const listed = await groupsReply(cli, { type: "listDockGroups" }, 60_000);
    expect(listed.groups).toMatchObject([{ id: groupId, memberSessionIds: ["s-one", "s-two"] }]);

    const refused = await groupsReply(cli, { type: "manageDockGroups", groupAction: "removeMembers", groupId, sessionIds: ["nobody"] }, 60_000);
    expect(refused).toMatchObject({ type: "error", message: `Pickle session nobody is not a member of group ${groupId}.` });

    // Each member archives in the daemon that holds it (both run in a child), and the group goes once both settled.
    const archived = await groupsReply(cli, { type: "manageDockGroups", groupAction: "archiveGroup", groupId, archiveMode: "stopThenArchive" }, 120_000);
    expect(archived).toMatchObject({ type: "dockGroupsSnapshot", groups: [] });
    await later(() => expect(shapeOf(layouts(client).at(-1))).toEqual(["s-one", "s-two"]));
    const sessions = (await cli.request({ type: "listPickles" }, 60_000)).sessions as Array<{ id: string; archived?: boolean }>;
    expect(sessions.map((session) => [session.id, session.archived === true]).sort()).toEqual([["s-one", true], ["s-two", true]]);
  }, 300_000);
});

describe("a Pickle created into a group", () => {
  // parity: P21-110, P23-176
  it("is in the group for every client before its first frame, when the HUD's command names the group", async () => {
    host = await startRealHost();
    const client = await app(host, [{ kind: "group", group: { id: "g-1", name: "Work", colorRaw: 6, memberSessionIDs: [], isCollapsed: false } }]);
    const watcher = await host.open();
    await watcher.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "dockLayout"], profile: "core" }, 60_000);

    await create(client, host, "s-new", { dockGroupId: "g-1" });

    await later(() => expect(order(watcher, "s-new", "Work").frame).toBeGreaterThan(-1));
    for (const peer of [client, watcher]) {
      const { layout, frame } = order(peer, "s-new", "Work");
      expect(layout).toBeGreaterThan(-1);
      expect(layout).toBeLessThan(frame);
    }
    // The session's first frame did not move it: the layout holds it once, in the group.
    await later(() => expect(shapeOf(layouts(client).at(-1))).toEqual(["Work[s-new]"]));
  }, 300_000);

  it("is in the group for every client before its first frame, when `picky pickle-create --group` names it, joining a group by name and creating one when none has it", async () => {
    host = await startRealHost();
    const client = await app(host, [{ kind: "group", group: { id: "g-1", name: "Release", colorRaw: 6, memberSessionIDs: [], isCollapsed: false } }]);
    const control = await host.open("/host");
    const primary = await Peer.open(`ws://127.0.0.1:${((await control.request({ type: "listPickleDaemons" })).primary as { port: number }).port}`, host.token);

    const joinedId = await createFromCli(primary, host, "joins", "  release ");
    const createdId = await createFromCli(primary, host, "creates", "Brand new");

    await later(() => expect(shapeOf(layouts(client).at(-1)).join()).toContain(`Brand new[${createdId}]`));
    expect(order(client, joinedId, "Release").layout).toBeGreaterThan(-1);
    expect(order(client, joinedId, "Release").layout).toBeLessThan(order(client, joinedId, "Release").frame);
    expect(order(client, createdId, "Brand new").layout).toBeGreaterThan(-1);
    expect(order(client, createdId, "Brand new").layout).toBeLessThan(order(client, createdId, "Brand new").frame);
    expect(shapeOf(layouts(client).at(-1))).toEqual([`Release[${joinedId}]`, `Brand new[${createdId}]`]);
  }, 300_000);

  it("leaves the group as it was when the creation fails, and the other group members where they are", async () => {
    host = await startRealHost();
    const client = await app(host, [{ kind: "group", group: { id: "g-1", name: "Work", colorRaw: 6, memberSessionIDs: [], isCollapsed: false } }]);
    await create(client, host, "s-kept", { dockGroupId: "g-1" });
    await later(() => expect(shapeOf(layouts(client).at(-1))).toEqual(["Work[s-kept]"]));

    const failed = await client.requestRaw({ type: "createEmptyPickleSession", sessionId: "s-broken", dockGroupId: "g-1", context: contextPacket("context-broken", await folderNobodyCanMake(host.supportDir)) }, 120_000);

    expect(failed.type).toBe("error");
    await later(() => expect(shapeOf(layouts(client).at(-1))).toEqual(["Work[s-kept]"]));
  }, 300_000);
});

/** Sends a group command the way the CLI does and waits for what it matches on: the snapshot (no command id), or the error with its id. */
async function groupsReply(cli: Peer, command: Record<string, unknown>, ms = 60_000): Promise<Frame> {
  const from = cli.frames.length;
  const id = cli.fire(command);
  return await cli.waitFor((frame) => frame.type === "dockGroupsSnapshot" || (frame.type === "error" && frame.commandId === id), from, ms);
}

/** `picky pickle-create --group <name>` as the CLI sends it, to the primary, which the Host's creation then serves. */
async function createFromCli(primary: Peer, real: RealHost, title: string, group: string): Promise<string> {
  const id = primary.fire({ type: "createPickleFromExternal", title, instructions: "do it", captureContext: false, cwd: real.supportDir, group });
  const ack = await primary.waitFor((frame) => frame.type === "externalEntryAck" && frame.commandId === id, 0, 120_000);
  expect(ack.errorMessage).toBeUndefined();
  return ack.sessionId as string;
}
