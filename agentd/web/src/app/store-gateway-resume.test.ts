/**
 * A phone that comes back to a room it kept on the device, end to end: the page's real store and saved copy over
 * IndexedDB (`fake-indexeddb`), and the real gateway with its daemon pool on a socket that answers as the Host does.
 * Whatever happened on the Mac while the phone was away, the phone gets only what changed and ends with the room a
 * whole snapshot gives a phone that kept nothing.
 */
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PickyAgentSession, PickySessionMessage } from "../../../src/protocol";
import { RemoteClientMessageSchema, type RemoteServerMessage } from "../../../src/remote/protocol";
import type { ClientHandle, GatewayCore } from "../../../src/gateway/core";
import { connectedGateway, waitUntil, type FakeSessionHost } from "../../../src/gateway/__tests__/fake-session-host";
import { openOfflineCache } from "./offline-cache";
import { OfflineCopy } from "./offline-copy";
import { AppStore } from "./store";
import type { Transport, TransportHandlers } from "./transport";

function message(id: string, text: string): PickySessionMessage {
  return { id, kind: "agent_text", text, createdAt: "2026-12-17T10:05:00Z" } as PickySessionMessage;
}

function longRoom(id: string, count: number): PickyAgentSession {
  return {
    id,
    title: `Pickle ${id}`,
    status: "running",
    cwd: "/tmp/work",
    createdAt: "2026-12-17T09:00:00.000Z",
    updatedAt: "2026-12-17T09:00:00.000Z",
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    subagentRuns: [{ id: "r1", agent: "worker", status: "completed", result: "a long report ".repeat(300) }],
    messages: Array.from({ length: count }, (_, index) => message(`${id}-m${index}`, `reply ${index} `.repeat(20))),
  } as unknown as PickyAgentSession;
}

/** One page of the PWA on the gateway: what the phone sent and received is checked as the gateway's socket would. */
function page(core: GatewayCore, factory: IDBFactory | undefined) {
  let handlers: TransportHandlers | undefined;
  const received: Array<{ type: string; sessionId?: string; chars: number }> = [];
  const client: ClientHandle = {
    deviceId: "dev_1",
    visible: true,
    openRooms: new Set(),
    // What this page's `hello` says (`gateway-transport.ts`).
    appliesKept: true,
    send: (sent: RemoteServerMessage) => {
      const text = JSON.stringify(sent);
      received.push({ type: sent.type, ...("sessionId" in sent ? { sessionId: sent.sessionId } : {}), chars: text.length });
      handlers?.message(JSON.parse(text) as RemoteServerMessage);
    },
    close: () => {},
  };
  const transport = {
    start: (value: TransportHandlers) => {
      handlers = value;
      core.addClient(client);
      value.status("open");
      // What the gateway answers `hello` with that the copy keeps: the room list.
      client.send({ type: "rooms", ...core.rooms() });
    },
    stop: () => {
      handlers = undefined;
      core.removeClient(client);
    },
    send: (raw: unknown) => {
      // What the gateway's socket accepts: the phone's message through the gateway's own schema.
      const sent = RemoteClientMessageSchema.parse(JSON.parse(JSON.stringify(raw)));
      if (sent.type === "room.open") void core.openRoom(client, sent.roomId, false, sent.have, sent.known);
      else if (sent.type === "room.resync") void core.openRoom(client, sent.roomId, true);
      else if (sent.type === "room.close") client.openRooms.delete(sent.roomId);
    },
  } as unknown as Transport;
  const store = new AppStore(transport);
  store.device.value = { id: "dev_1", name: "iPhone" };
  const cache = factory ? openOfflineCache(factory as unknown as globalThis.IDBFactory) : undefined;
  const offline = cache ? new OfflineCopy(store, cache) : undefined;
  offline?.start();
  return { store, cache, offline, received, close: () => store.stop() };
}

/** What a phone with nothing kept shows of the room. */
async function wholeRoom(core: GatewayCore, roomId: string): Promise<PickyAgentSession | undefined> {
  const fresh = page(core, undefined);
  fresh.store.start();
  fresh.store.openRoom(roomId);
  await waitUntil(() => fresh.store.runtime(roomId).value.awaitingLive === undefined, "the fresh phone never got the room");
  fresh.close();
  return fresh.store.runtime(roomId).value.session;
}

let factory: IDBFactory;
const cleanups: Array<() => Promise<void>> = [];

beforeEach(() => {
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  factory = new IDBFactory();
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

async function gatewayWith(room: PickyAgentSession): Promise<{ core: GatewayCore; host: FakeSessionHost }> {
  const gateway = await connectedGateway([{ projection: room }]);
  cleanups.push(gateway.stop);
  return gateway;
}

/** Reads the device's copy until it holds the room at `revision`. */
async function copyAt(roomId: string, revision: number) {
  const cache = openOfflineCache(factory as unknown as globalThis.IDBFactory)!;
  const deadline = Date.now() + 5_000;
  for (;;) {
    const copy = await cache.loadSession(roomId);
    if (copy?.cursor?.revision === revision && (await cache.loadRoomList()) !== undefined) return copy;
    if (Date.now() > deadline) throw new Error(`the copy never reached revision ${revision}`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

/** A first visit: the room opened, a live reply while on screen, and the copy written to the device. */
async function firstVisit(core: GatewayCore, host: FakeSessionHost, roomId: string) {
  const first = page(core, factory);
  first.store.start();
  first.store.openRoom(roomId);
  await waitUntil(() => first.store.runtime(roomId).value.session !== undefined, "the first visit never got the room");
  host.commit(roomId, [{ type: "messageAppend", message: message(`${roomId}-live`, "while on screen") }]);
  await waitUntil(() => first.store.runtime(roomId).value.revision === host.revision, "the live reply never arrived");
  // The app writes what is waiting when it goes to the background.
  first.offline!.flush();
  const copy = await copyAt(roomId, host.revision);
  first.close();
  return copy;
}

/** The phone comes back: a new page reads the device's copy, as a launch does, and opens the room. */
async function comeBack(core: GatewayCore, roomId: string) {
  const back = page(core, factory);
  expect(await back.offline!.restore()).toBe("dev_1");
  back.store.start();
  back.store.openRoom(roomId);
  await waitUntil(() => back.store.runtime(roomId).value.awaitingLive === undefined, "the room never came back");
  return back;
}

describe("a phone that comes back to a room it kept on the device", () => {
  it("gets only what it missed while the gateway still has it", async () => {
    const { core, host } = await gatewayWith(longRoom("p1", 150));
    await firstVisit(core, host, "p1");
    host.commit("p1", [{ type: "messageAppend", message: message("p1-away", "while the phone was away") }]);
    host.commit("p1", [{ type: "metaPatch", patch: { lastSummary: "Done" } }]);
    await waitUntil(() => core.daemons.entry("p1")?.revision === host.revision, "the gateway never got the frames");

    const back = await comeBack(core, "p1");
    const answers = back.received.filter((entry) => entry.sessionId === "p1");
    expect(answers.map((entry) => entry.type)).toEqual(["session.resumed"]);
    expect(answers[0].chars).toBeLessThan(1_000);
    expect(back.store.runtime("p1").value.session).toEqual(await wholeRoom(core, "p1"));
  });

  it("gets only the messages after what it kept once the Pickle's daemon restarted", async () => {
    const before = longRoom("p1", 150);
    const { core, host } = await gatewayWith(before);
    await firstVisit(core, host, "p1");
    const kept = host.sessions.get("p1")!;
    host.epoch = "host-2";
    host.sessions.set("p1", {
      ...kept,
      projection: { ...before, messages: [...before.messages!, message("p1-live", "while on screen"), message("p1-away", "after the restart")] },
    });
    host.dropClients();
    await waitUntil(() => core.daemons.entry("p1")?.epoch === "host-2", "the new epoch never arrived");

    const back = await comeBack(core, "p1");
    const answers = back.received.filter((entry) => entry.sessionId === "p1");
    expect(answers.map((entry) => entry.type)).toEqual(["session.snapshot"]);
    const whole = await wholeRoom(core, "p1");
    expect(back.store.runtime("p1").value.session).toEqual(whole);
    // A whole snapshot of this room is tens of kilobytes; only the new reply and the room's small sections travelled.
    expect(answers[0].chars).toBeLessThan(3_000);
  });

  it("ends with the Mac's room when a rewind removed what it kept", async () => {
    const before = longRoom("p1", 100);
    const { core, host } = await gatewayWith(before);
    await firstVisit(core, host, "p1");
    for (let index = 99; index >= 60; index -= 1) host.commit("p1", [{ type: "messageRemove", messageId: `p1-m${index}` }]);
    await waitUntil(() => core.daemons.entry("p1")?.revision === host.revision, "the gateway never got the rewind");

    const back = await comeBack(core, "p1");
    const room = back.store.runtime("p1").value.session;
    expect(room).toEqual(await wholeRoom(core, "p1"));
    expect(room?.messages?.map((entry) => entry.id)).not.toContain("p1-m60");
  });

  it("asks for the whole room when what it kept is not what it claims", async () => {
    const { core, host } = await gatewayWith(longRoom("p1", 80));
    await firstVisit(core, host, "p1");
    // The device's copy changed under it (another tab, a write cut short): an early reply differs from the Mac's.
    const copy = await copyAt("p1", host.revision);
    const tampered = { ...copy.session, messages: copy.session.messages!.map((entry, index) => (index === 3 ? { ...entry, text: "not what the Mac has" } : entry)) };
    host.epoch = "host-2";
    host.dropClients();
    await waitUntil(() => core.daemons.entry("p1")?.epoch === "host-2", "the new epoch never arrived");

    const back = page(core, factory);
    back.store.showSavedCopy({ loadSession: async () => ({ ...copy, session: tampered }) });
    back.store.start();
    back.store.openRoom("p1");
    await waitUntil(() => back.store.runtime("p1").value.awaitingLive === undefined, "the room never came back");
    expect(back.store.runtime("p1").value.session).toEqual(await wholeRoom(core, "p1"));
    expect(back.store.runtime("p1").value.session?.messages?.[3]?.text).not.toBe("not what the Mac has");
  });
});
