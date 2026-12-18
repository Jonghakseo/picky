/**
 * A phone that holds most of a room gets a snapshot of the rest. Whatever changed between what it holds and the Mac's
 * room (new messages, an edited one, a rewind, a collection replaced), the phone must end with the Mac's room exactly, and
 * a phone whose copy is not what the snapshot assumed must not use it.
 */
import { describe, expect, it } from "vitest";
import type { PickyAgentSession, PickySessionMessage } from "../protocol.js";
import { knownOf, MESSAGE_BLOCK, mergeKept, snapshotAgainst } from "./room-digest.js";

function message(index: number, text = `message ${index}`): PickySessionMessage {
  return { id: `m${index}`, kind: index % 2 === 0 ? "user_text" : "agent_text", text, createdAt: new Date(Date.UTC(2026, 11, 17, 10, 0, index)).toISOString() } as PickySessionMessage;
}

function room(count: number, extra: Partial<PickyAgentSession> = {}): PickyAgentSession {
  return {
    id: "p1",
    title: "Pickle",
    status: "running",
    createdAt: "2026-12-17T09:00:00.000Z",
    updatedAt: "2026-12-17T10:00:00.000Z",
    logs: [],
    tools: [],
    artifacts: [{ id: "a1", kind: "file", title: "out.txt", path: "/tmp/out.txt", createdAt: "2026-12-17T10:00:00.000Z" }],
    changedFiles: [],
    subagentRuns: [{ id: "r1", agent: "worker", status: "completed", task: "a long task ".repeat(200) }],
    messages: Array.from({ length: count }, (_, index) => message(index)),
    ...extra,
  } as unknown as PickyAgentSession;
}

/** The phone's copy of `mac` as it was, sent again through JSON like everything it received. */
function copyOf(session: PickyAgentSession): PickyAgentSession {
  return JSON.parse(JSON.stringify(session)) as PickyAgentSession;
}

function sync(phone: PickyAgentSession, mac: PickyAgentSession) {
  const { projection, kept } = snapshotAgainst(mac, knownOf(phone));
  const result = kept ? mergeKept(phone, projection, kept) : projection;
  return { projection, kept, result, sentMessages: projection.messages?.length ?? 0 };
}

describe("a snapshot for a phone that holds the room", () => {
  it("carries only the messages after what the phone holds, and the phone ends with the Mac's room", () => {
    const phone = copyOf(room(100));
    const mac = { ...room(100), messages: [...room(100).messages!, message(100), message(101)] };
    const { result, kept, sentMessages, projection } = sync(phone, mac);
    expect(result).toEqual(mac);
    expect(kept?.messages.count).toBe(100);
    expect(sentMessages).toBe(2);
    // The large collections it holds as they are are not sent again.
    expect(projection.subagentRuns).toBeUndefined();
    expect(Object.keys(kept?.fields ?? {}).sort()).toEqual(["artifacts", "changedFiles", "subagentRuns"]);
  });

  it("resends from the block an edited message is in, wherever it is", () => {
    const phone = copyOf(room(100));
    const edited = room(100);
    edited.messages![40] = { ...message(40), text: "answered" };
    const { result, kept, sentMessages } = sync(phone, edited);
    expect(result).toEqual(edited);
    expect(kept?.messages.count).toBe(MESSAGE_BLOCK);
    expect(sentMessages).toBe(100 - MESSAGE_BLOCK);
  });

  it("drops what a rewind removed", () => {
    const phone = copyOf(room(100));
    const rewound = room(70);
    const { result, sentMessages } = sync(phone, rewound);
    expect(result).toEqual(rewound);
    expect(result?.messages).toHaveLength(70);
    expect(sentMessages).toBe(70 - 2 * MESSAGE_BLOCK);
  });

  it("takes a replaced collection from the snapshot and keeps the rest", () => {
    const phone = copyOf(room(10));
    const mac = room(10, { artifacts: [] });
    const { result, kept, projection } = sync(phone, mac);
    expect(result).toEqual(mac);
    expect(kept?.fields.artifacts).toBeUndefined();
    expect(projection.artifacts).toEqual([]);
  });

  it("sends every message to a phone that holds none of them", () => {
    const empty = copyOf(room(0, { subagentRuns: [], artifacts: [] }));
    const mac = room(5, { subagentRuns: [{ id: "r2" } as never], artifacts: [{ id: "a2" } as never] });
    const { result, sentMessages } = sync(empty, mac);
    expect(result).toEqual(mac);
    expect(sentMessages).toBe(5);
  });

  it("is a plain snapshot when nothing the phone holds matches", () => {
    const other = copyOf(room(3, { subagentRuns: [], artifacts: [], changedFiles: [{ path: "x" } as never] }));
    const { kept, projection } = sync(other, room(0));
    expect(kept).toBeUndefined();
    expect(projection).toEqual(room(0));
  });

  it("is a no-op catch-up for a phone that holds exactly the Mac's room", () => {
    const mac = room(64);
    const { result, sentMessages } = sync(copyOf(mac), mac);
    expect(result).toEqual(mac);
    expect(sentMessages).toBe(0);
  });

  it("leaves a phone with more messages than the Mac at the Mac's", () => {
    const phone = copyOf(room(65));
    const mac = room(64);
    expect(sync(phone, mac).result).toEqual(mac);
  });
});

describe("a phone whose copy is not what the snapshot assumed", () => {
  it("refuses the snapshot when its messages changed after it said what it holds", () => {
    const phone = copyOf(room(100));
    const { projection, kept } = snapshotAgainst({ ...room(100), messages: [...room(100).messages!, message(100)] }, knownOf(phone));
    // Before the answer came, the phone applied something else.
    const moved = { ...phone, messages: phone.messages!.map((entry, index) => (index === 3 ? { ...entry, text: "changed" } : entry)) };
    expect(mergeKept(moved, projection, kept!)).toBeUndefined();
    expect(mergeKept({ ...phone, messages: phone.messages!.slice(0, 50) }, projection, kept!)).toBeUndefined();
  });

  it("refuses the snapshot when a collection it keeps is not the one the gateway compared", () => {
    const phone = copyOf(room(10));
    const { projection, kept } = snapshotAgainst(room(10), knownOf(phone));
    expect(mergeKept({ ...phone, subagentRuns: [] }, projection, kept!)).toBeUndefined();
    expect(mergeKept(undefined, projection, kept!)).toBeUndefined();
  });
});
