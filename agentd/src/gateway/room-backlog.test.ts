/**
 * The catch-up a returning phone gets is the frames it missed, compacted. Compacting must leave the room exactly as the
 * frames would (order of tool calls and messages included), and a phone the kept frames no longer reach gets none.
 */
import { describe, expect, it } from "vitest";
import type { PickyAgentSession, PickySessionMessage, PickySessionProjectionMutation, PickyToolActivity } from "../protocol.js";
import { applySessionProjectionSnapshot, applySessionProjectionTransaction, materializeSessionProjection } from "../domain/session-projection-reducer.js";
import { compactRoomMutations, RoomBacklog } from "./room-backlog.js";

type Mutation = PickySessionProjectionMutation;

function message(id: string, text: string): PickySessionMessage {
  return { id, kind: "agent_text", text, createdAt: "2026-12-17T10:00:00.000Z" } as PickySessionMessage;
}

function tool(toolCallId: string, status: PickyToolActivity["status"], preview?: string): PickyToolActivity {
  return { toolCallId, name: "bash", status, startedAt: "2026-12-17T10:00:00.000Z", ...(preview ? { preview } : {}) } as PickyToolActivity;
}

const start = {
  id: "p1",
  title: "Pickle",
  status: "running",
  lastSummary: "Starting",
  thinkingPreview: "Hmm",
  createdAt: "2026-12-17T09:00:00.000Z",
  updatedAt: "2026-12-17T09:00:00.000Z",
  messages: [message("m1", "first"), message("m2", "second")],
  tools: [tool("t0", "succeeded")],
  logs: [],
  artifacts: [],
  changedFiles: [],
} as unknown as PickyAgentSession;

function fold(mutations: readonly Mutation[]): PickyAgentSession | undefined {
  const state = applySessionProjectionSnapshot(undefined, { sessionId: "p1", revision: 1, omittedFields: ["logs"], projection: start });
  return materializeSessionProjection(applySessionProjectionTransaction(state, { sessionId: "p1", revision: 2, mutations })!);
}

describe("compacting a catch-up", () => {
  it("leaves the room as the frames leave it", () => {
    const frames: Mutation[] = [
      { type: "metaPatch", patch: { lastSummary: "Reading", thinkingPreview: "a" } },
      { type: "toolUpsert", tool: tool("t1", "running") },
      { type: "metaPatch", patch: { thinkingPreview: "ab" } },
      { type: "toolUpsert", tool: tool("t2", "running") },
      { type: "toolUpsert", tool: tool("t1", "succeeded", "ok") },
      { type: "todoSet", todoState: { items: [{ id: "1", text: "one", status: "pending" }] } as never },
      { type: "messageAppend", message: message("m3", "third, draft") },
      { type: "messageReplace", messageId: "m1", message: message("m1", "first, edited") },
      { type: "messageReplace", messageId: "m3", message: message("m3", "third") },
      { type: "messageRemove", messageId: "m2" },
      { type: "messageAppend", message: message("m2", "second, again") },
      { type: "messageReplace", messageId: "m2", message: message("m2", "second, final") },
      { type: "todoSet", todoState: null },
      { type: "finalAnswerSet", finalAnswer: "draft" },
      { type: "metaPatch", patch: { thinkingPreview: null, lastSummary: "Done" } },
      { type: "toolsSet", tools: [tool("t9", "running")] },
      { type: "toolUpsert", tool: tool("t10", "running") },
      { type: "toolUpsert", tool: tool("t9", "succeeded") },
      { type: "finalAnswerSet", finalAnswer: "final" },
      { type: "artifactUpsert", artifact: { id: "a1", kind: "file", title: "out.txt", path: "/tmp/out.txt", createdAt: "2026-12-17T10:00:00.000Z" } as never },
    ];

    const compacted = compactRoomMutations(frames);

    expect(fold(compacted)).toEqual(fold(frames));
    expect(fold(compacted)?.tools.map((entry) => entry.toolCallId)).toEqual(["t9", "t10"]);
    expect(fold(compacted)?.messages?.map((entry) => entry.text)).toEqual(["first, edited", "third", "second, final"]);
    expect(compacted.length).toBeLessThan(frames.length);
  });

  it("keeps a tool call where it first appeared, with what it last said", () => {
    const frames: Mutation[] = [
      { type: "toolUpsert", tool: tool("t1", "running", "1") },
      { type: "toolUpsert", tool: tool("t2", "running") },
      { type: "toolUpsert", tool: tool("t1", "running", "12") },
      { type: "toolUpsert", tool: tool("t1", "succeeded", "123") },
    ];
    expect(compactRoomMutations(frames)).toEqual([
      { type: "toolUpsert", tool: tool("t1", "succeeded", "123") },
      { type: "toolUpsert", tool: tool("t2", "running") },
    ]);
    expect(fold(compactRoomMutations(frames))).toEqual(fold(frames));
  });
});

describe("what a returning phone is sent", () => {
  const frame = (baseRevision: number, lastSummary: string) => ({
    epoch: "e1",
    baseRevision,
    revision: baseRevision + 1,
    mutations: [{ type: "metaPatch", patch: { lastSummary } }] as Mutation[],
  });

  it("is nothing once the kept frames no longer reach back to its revision", () => {
    const backlog = new RoomBacklog({ maxFrames: 2, maxChars: 1_000_000, totalMaxChars: 1_000_000 });
    const base = backlog.restart("p1", "e1", 1);
    for (let revision = 1; revision < 5; revision += 1) backlog.record("p1", frame(revision, `step ${revision}`));

    expect(backlog.catchUp("p1", { epoch: "e1", revision: 1, base })).toBeUndefined();
    expect(backlog.catchUp("p1", { epoch: "e1", revision: 3, base })).toEqual([{ type: "metaPatch", patch: { lastSummary: "step 4" } }]);
    expect(backlog.catchUp("p1", { epoch: "e1", revision: 5, base })).toEqual([]);
  });

  it("is nothing for a room the total bound emptied, except to a phone already at its end", () => {
    const backlog = new RoomBacklog({ maxFrames: 100, maxChars: 1_000_000, totalMaxChars: 200 });
    const quiet = backlog.restart("quiet", "e1", 1);
    backlog.record("quiet", frame(1, "quiet room"));
    backlog.restart("busy", "e1", 1);
    for (let revision = 1; revision < 6; revision += 1) backlog.record("busy", frame(revision, `busy step ${revision}`));

    expect(backlog.heldChars()).toBeLessThanOrEqual(200);
    expect(backlog.catchUp("quiet", { epoch: "e1", revision: 1, base: quiet })).toBeUndefined();
    expect(backlog.catchUp("quiet", { epoch: "e1", revision: 2, base: quiet })).toEqual([]);
  });
});
