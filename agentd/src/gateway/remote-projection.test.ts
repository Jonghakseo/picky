/**
 * The phone gets a trimmed session. Trimming is only safe if, after the phone's
 * own reducer folds the snapshot and the following transactions, the
 * conversation and the presence line read exactly what the full session says.
 */
import { describe, expect, it } from "vitest";
import {
  applySessionProjectionSnapshot,
  applySessionProjectionTransaction,
  materializeSessionProjection,
} from "../domain/session-projection-reducer.js";
import type { PickyAgentSession, PickySessionProjectionMutation, PickyToolActivity } from "../protocol.js";
import { REMOTE_OMITTED_FIELDS, remoteSnapshotProjection, remoteTransactionMutations } from "./remote-projection.js";

const SESSION_ID = "session-remote";

function tool(toolCallId: string, status: PickyToolActivity["status"]): PickyToolActivity {
  return { toolCallId, name: "bash", status, preview: `run ${toolCallId}` } as PickyToolActivity;
}

function fullSession(): PickyAgentSession {
  return {
    id: SESSION_ID,
    title: "긴 Pickle",
    status: "running",
    createdAt: "2026-10-22T00:00:00.000Z",
    updatedAt: "2026-10-22T00:10:00.000Z",
    revision: 10,
    logs: Array.from({ length: 500 }, (_, index) => `log line ${index}`),
    tools: [
      ...Array.from({ length: 300 }, (_, index) => tool(`old-${index}`, "succeeded")),
      tool("long-running", "running"),
      tool("old-tail", "failed"),
    ],
    subagentRuns: [],
    artifacts: [],
    changedFiles: [],
    messages: [
      { id: "m1", kind: "user_text", text: "고쳐 줘", createdAt: "2026-10-22T00:00:01.000Z" },
      { id: "m2", kind: "agent_text", text: "보고 있어요", createdAt: "2026-10-22T00:00:02.000Z" },
    ],
  } as unknown as PickyAgentSession;
}

/** What the phone's store does on `session.snapshot`, then on each `session.transaction`. */
function phoneFold(
  snapshot: { projection: PickyAgentSession; omittedFields: readonly string[] },
  transactions: PickySessionProjectionMutation[][],
) {
  let state = applySessionProjectionSnapshot(undefined, {
    sessionId: SESSION_ID,
    revision: 10,
    omittedFields: snapshot.omittedFields,
    projection: snapshot.projection,
  });
  transactions.forEach((mutations, index) => {
    const next = applySessionProjectionTransaction(state, { sessionId: SESSION_ID, revision: 11 + index, mutations });
    if (!next) throw new Error("transaction dropped");
    state = next;
  });
  const session = materializeSessionProjection(state);
  if (!session) throw new Error("no session");
  return session;
}

const LIVE_TRANSACTIONS: PickySessionProjectionMutation[][] = [
  [{ type: "logAppend", line: "new log" }, { type: "toolUpsert", tool: tool("fresh", "running") }],
  [{ type: "messageAppend", message: { id: "m3", kind: "agent_text", text: "다 했어요", createdAt: "2026-10-22T00:00:03.000Z" } } as PickySessionProjectionMutation],
  [{ type: "logsSet", logs: ["reset"] }],
  [{ type: "toolUpsert", tool: tool("fresh", "succeeded") }],
];

describe("the session a phone receives", () => {
  const full = phoneFold({ projection: fullSession(), omittedFields: [] }, LIVE_TRANSACTIONS);
  const remote = phoneFold(
    { projection: remoteSnapshotProjection(fullSession()), omittedFields: REMOTE_OMITTED_FIELDS },
    LIVE_TRANSACTIONS.map(remoteTransactionMutations),
  );

  it("shows the same conversation as the full session", () => {
    expect(remote.messages).toEqual(full.messages);
    expect(remote.messages?.map((message) => message.id)).toEqual(["m1", "m2", "m3"]);
  });

  it("keeps every running tool and the newest one, which is all the presence line reads", () => {
    const running = (session: PickyAgentSession) => session.tools.filter((item) => item.status === "running");
    expect(running(remote)).toEqual(running(full));
    expect(remote.tools.at(-1)).toEqual(full.tools.at(-1));
    expect(remote.tools.map((item) => item.toolCallId)).toEqual(["long-running", "old-tail", "fresh"]);
  });

  it("carries no log lines, in the snapshot or after live updates", () => {
    expect(remote.logs).toEqual([]);
  });

  it("forwards a transaction that held only log lines as an empty one, so the revision chain stays whole", () => {
    expect(remoteTransactionMutations([{ type: "logAppend", line: "x" }])).toEqual([]);
  });

  it("trims a full tool list the same way as a snapshot", () => {
    const [mutation] = remoteTransactionMutations([{ type: "toolsSet", tools: fullSession().tools }]);
    expect(mutation).toEqual({ type: "toolsSet", tools: [tool("long-running", "running"), tool("old-tail", "failed")] });
  });
});
