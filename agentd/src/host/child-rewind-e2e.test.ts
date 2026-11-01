/**
 * Message rewind in a Pickle's own child, through the Host with real processes (mock runtime): the picker's rows, the
 * rewind, and its undo all travel Host -> child and back, because the Pickle lives in the child that holds its lease.
 */
import { afterEach, describe, expect, it } from "vitest";
import { contextPacket, startRealHost, type Frame, type Peer, type RealHost } from "./__tests__/real-host.js";

let host: RealHost | undefined;
afterEach(async () => { await host?.stop(); host = undefined; });

const ID = "session-rewind-child";

async function listTargets(client: Peer): Promise<Array<{ entryId: string; role: string; preview: string; selectable?: boolean }>> {
  const from = client.frames.length;
  const id = client.fire({ type: "listRewindTargets", sessionId: ID });
  const snapshot = await client.waitFor((frame: Frame) => frame.type === "rewindTargetsSnapshot" && frame.requestId === id, from, 60_000);
  return snapshot.targets as Array<{ entryId: string; role: string; preview: string; selectable?: boolean }>;
}

describe("message rewind in a Pickle's child", () => {
  it("lists answers too, rewinds to one, offers the undo, takes it, and refuses a second undo", async () => {
    host = await startRealHost({ env: { PICKY_AGENTD_MOCK_COMPLETE_TURNS: "1" } });
    const client = await host.open();
    await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
    await client.request({ type: "createEmptyPickleSession", sessionId: ID, context: contextPacket("rewind", host.supportDir) }, 120_000);
    const beforeTurns = client.frames.length;
    await client.request({ type: "followUp", sessionId: ID, text: "first question" }, 60_000);
    await client.request({ type: "followUp", sessionId: ID, text: "second question" }, 60_000);
    // Rewind compares Pi's branch with the HUD journal, so both answers must be journaled first.
    await client.waitFor((frame) => frame.type === "sessionProjectionTransaction" && frame.sessionId === ID
      && JSON.stringify(frame.mutations).includes("\"finalAnswer\":\"Mock response to: second question\""), beforeTurns, 30_000);

    const targets = await listTargets(client);
    expect(targets.map((target) => [target.role, target.preview])).toEqual([
      ["user", "first question"],
      ["assistant", "Mock response to: first question"],
      ["user", "second question"],
      ["assistant", "Mock response to: second question"],
    ]);
    expect(targets.at(-1)?.selectable).toBe(false);

    const refused = await client.requestRaw({ type: "rewindSession", sessionId: ID, entryId: targets[3]!.entryId }, 60_000);
    expect(refused).toMatchObject({ type: "error" });

    const from = client.frames.length;
    await client.request({ type: "rewindSession", sessionId: ID, entryId: targets[1]!.entryId }, 60_000);
    const rewound = await client.waitFor((frame) => frame.type === "sessionRewound" && frame.sessionId === ID, from, 30_000);
    expect(rewound).toMatchObject({ removedMessageCount: 1, undoAvailable: true });
    expect(rewound.editorText).toBeUndefined();
    expect((await listTargets(client)).map((target) => target.preview)).toEqual(["first question", "Mock response to: first question"]);

    const beforeUndo = client.frames.length;
    await client.request({ type: "undoRewind", sessionId: ID }, 60_000);
    await client.waitFor((frame) => frame.type === "sessionRewindUndone" && frame.sessionId === ID, beforeUndo, 30_000);
    expect((await listTargets(client)).map((target) => target.preview)).toEqual([
      "first question", "Mock response to: first question", "second question", "Mock response to: second question",
    ]);

    expect(await client.requestRaw({ type: "undoRewind", sessionId: ID }, 60_000)).toMatchObject({ type: "error" });
  }, 300_000);
});
