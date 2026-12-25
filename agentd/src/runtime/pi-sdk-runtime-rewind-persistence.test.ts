import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readPiTerminalSessionMessages } from "../application/pi-session-syncer.js";
import { PiSdkRuntimeSession } from "./pi-sdk-runtime-session.js";
import { REWIND_MARKER_TYPE } from "./pi-rewind-marker.js";

// Real Pi AgentSession over a real JSONL file. Only the model is absent (rewinding never calls it).
let dir: string;
let manager: SessionManager;
let handle: PiSdkRuntimeSession;
let sessionFile: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "picky-rewind-persist-"));
  manager = SessionManager.create(dir, join(dir, "sessions"));
  const { session } = await createAgentSession({ cwd: dir, agentDir: join(dir, "agent"), sessionManager: manager, noTools: "all" } as never);
  handle = new PiSdkRuntimeSession("rewind-persist", { session, setRebindSession: () => {} } as never);
  sessionFile = manager.getSessionFile()!;
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const user = (text: string) => manager.appendMessage({ role: "user", content: text, timestamp: Date.now() } as never);
const assistant = (text: string, stopReason = "stop") => manager.appendMessage({
  role: "assistant",
  content: text ? [{ type: "text", text }] : [],
  api: "test", provider: "test", model: "test",
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason,
  timestamp: Date.now(),
} as never);

/** Reopens the file the way a restart or a woken child does and returns what the model would see. */
function reopen() {
  const reopened = SessionManager.open(sessionFile);
  const context = reopened.buildSessionContext().messages.map((message) => {
    const content = (message as { content: unknown }).content;
    return Array.isArray(content) ? (content as Array<{ text?: string }>).map((block) => block.text ?? "").join("") : String(content);
  });
  return { reopened, context };
}

function seedTwoTurns() {
  const u1 = user("first question");
  const a1 = assistant("first answer");
  const u2 = user("second question");
  const a2 = assistant("second answer");
  return { u1, a1, u2, a2 };
}

describe("rewind persistence on a real Pi session file", () => {
  it("keeps the rewound position after the file is reopened when an answer is picked", async () => {
    const { a1 } = seedTwoTurns();

    const result = await handle.rewindToEntry(a1);

    expect(result.editorText).toBeUndefined();
    expect(manager.buildSessionContext().messages).toHaveLength(2);
    const { reopened, context } = reopen();
    expect(context).toEqual(["first question", "first answer"]);
    // The file's last line sits on the kept branch, as a marker, instead of on the discarded answer.
    const leaf = reopened.getEntry(reopened.getLeafId()!)!;
    expect(leaf).toMatchObject({ type: "custom", customType: REWIND_MARKER_TYPE, parentId: a1 });
  });

  it("keeps the rewound position after reopening when a user message is picked, and hands back its text", async () => {
    const { a1, u2 } = seedTwoTurns();

    const result = await handle.rewindToEntry(u2);

    expect(result.editorText).toBe("second question");
    const { reopened, context } = reopen();
    expect(context).toEqual(["first question", "first answer"]);
    expect(reopened.getEntry(reopened.getLeafId()!)).toMatchObject({ customType: REWIND_MARKER_TYPE, parentId: a1 });
  });

  // Pi before 1.8.0 did nothing when the picked entry was the leaf itself, so this row of the picker was dead.
  it("rewinds a newest message that has no answer yet to just before it, and hands back its text", async () => {
    const { a2 } = seedTwoTurns();
    const pending = user("unanswered question");

    const result = await handle.rewindToEntry(pending);

    expect(result.editorText).toBe("unanswered question");
    expect(result.undo).toBeDefined();
    const { reopened, context } = reopen();
    expect(context).toEqual(["first question", "first answer", "second question", "second answer"]);
    expect(reopened.getEntry(reopened.getLeafId()!)).toMatchObject({ customType: REWIND_MARKER_TYPE, parentId: a2 });
  });

  it("rewinds the very first message to an empty conversation that stays empty after reopening", async () => {
    const { u1 } = seedTwoTurns();

    await handle.rewindToEntry(u1);

    expect(reopen().context).toEqual([]);
  });

  it("undoes a rewind to the exact earlier leaf and the file agrees after reopening", async () => {
    const { a1 } = seedTwoTurns();
    const result = await handle.rewindToEntry(a1);

    await handle.undoRewind(result.undo!);

    expect(manager.buildSessionContext().messages).toHaveLength(4);
    const { context } = reopen();
    expect(context).toEqual(["first question", "first answer", "second question", "second answer"]);
  });

  it("undoes back onto a user message that was the leaf, which navigateTree alone would step past", async () => {
    const { a1 } = seedTwoTurns();
    const pending = user("unanswered question");
    const result = await handle.rewindToEntry(a1);
    expect(reopen().context).toEqual(["first question", "first answer"]);

    await handle.undoRewind(result.undo!);

    const { reopened, context } = reopen();
    expect(context.at(-1)).toBe("unanswered question");
    // Pi's in-memory context for the next prompt matches the file.
    expect(manager.buildSessionContext().messages.at(-1)).toMatchObject({ role: "user", content: "unanswered question" });
    expect(reopened.getBranch().some((entry) => entry.id === pending)).toBe(true);
  });

  it("refuses an undo once something was added after the rewind", async () => {
    const { a1 } = seedTwoTurns();
    const result = await handle.rewindToEntry(a1);
    user("a new request");

    await expect(handle.undoRewind(result.undo!)).rejects.toThrow("can no longer be undone");
    expect(reopen().context).toEqual(["first question", "first answer", "a new request"]);
  });

  it("still undoes a rewind after only the model or thinking level was changed", async () => {
    const { a1 } = seedTwoTurns();
    const result = await handle.rewindToEntry(a1);
    manager.appendModelChange("test", "other-model");
    manager.appendThinkingLevelChange("high");

    await handle.undoRewind(result.undo!);

    expect(reopen().context).toEqual(["first question", "first answer", "second question", "second answer"]);
  });

  it("refuses an undo of an older rewind after a newer rewind", async () => {
    seedTwoTurns();
    user("third question");
    assistant("third answer");
    const [, a1, , a2] = manager.getBranch().filter((entry) => entry.type === "message").map((entry) => entry.id);
    const first = await handle.rewindToEntry(a2!);
    const second = await handle.rewindToEntry(a1!);

    await expect(handle.undoRewind(first.undo!)).rejects.toThrow("can no longer be undone");
    // The newer rewind is still undoable and restores the position the older one left.
    await handle.undoRewind(second.undo!);
    expect(reopen().context).toEqual(["first question", "first answer", "second question", "second answer"]);
  });

  it("lists only the active branch, never the branch that was left", async () => {
    const { a1, u2 } = seedTwoTurns();
    await handle.rewindToEntry(a1);
    user("replacement question");
    assistant("replacement answer");

    const targets = handle.listRewindTargets();

    expect(targets.map((target) => [target.role, target.preview])).toEqual([
      ["user", "first question"],
      ["assistant", "first answer"],
      ["user", "replacement question"],
      ["assistant", "replacement answer"],
    ]);
    expect(targets.some((target) => target.entryId === u2)).toBe(false);
  });

  it("makes the newest answer unselectable and a newest user message selectable", () => {
    seedTwoTurns();
    const answered = handle.listRewindTargets();
    expect(answered.at(-1)).toMatchObject({ role: "assistant", selectable: false });
    expect(answered.slice(0, -1).every((target) => target.selectable)).toBe(true);

    user("still waiting");
    const waiting = handle.listRewindTargets();
    expect(waiting.at(-1)).toMatchObject({ role: "user", preview: "still waiting", selectable: true });
    // The earlier answer is no longer the last row, so it can now be picked.
    expect(waiting.at(-2)).toMatchObject({ role: "assistant", selectable: true });
  });

  // parity: P23-073
  it("shows one answer per turn and skips tool-only assistant messages and tool results", () => {
    user("do the thing");
    manager.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "Let me look." }, { type: "toolCall", id: "call-1", name: "read", arguments: {} }],
      api: "test", provider: "test", model: "test",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "toolUse", timestamp: Date.now(),
    } as never);
    const toolResult = manager.appendMessage({ role: "toolResult", toolCallId: "call-1", toolName: "read", content: [{ type: "text", text: "file" }], isError: false, timestamp: Date.now() } as never);
    assistant("All done.");
    user("then cancel this");
    const cancelled = assistant("", "aborted");

    const targets = handle.listRewindTargets();

    expect(targets.map((target) => [target.role, target.preview, target.status])).toEqual([
      ["user", "do the thing", "normal"],
      ["assistant", "All done.", "normal"],
      ["user", "then cancel this", "normal"],
      ["assistant", "", "cancelled"],
    ]);
    expect(targets.some((target) => target.entryId === toolResult)).toBe(false);
    expect(targets.at(-1)?.entryId).toBe(cancelled);
  });

  it("never lets the marker reach the model context, the picker, or the HUD import", async () => {
    const { a1 } = seedTwoTurns();
    await handle.rewindToEntry(a1);

    const { reopened, context } = reopen();
    expect(context).toEqual(["first question", "first answer"]);
    expect(reopened.buildSessionContext().messages.some((message) => JSON.stringify(message).includes(REWIND_MARKER_TYPE))).toBe(false);
    expect(handle.listRewindTargets().map((target) => target.preview)).toEqual(["first question", "first answer"]);
    // Importing the file into the HUD follows the same branch: the discarded turn does not come back.
    const imported = await readPiTerminalSessionMessages(sessionFile);
    expect(imported.messages.map((message) => message.text)).toEqual(["first question", "first answer"]);
    expect(imported.activeLastMessageId).toBe(a1);
  });
});
