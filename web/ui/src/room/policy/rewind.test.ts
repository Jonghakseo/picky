import { describe, expect, it } from "vitest";
import {
  parseRewindOutcome,
  parseRewindTargets,
  rewindDisplayText,
  rewindPresentation,
  rewindRelativeTime,
  rewindSelectionMoved,
  rewindShowsImageChip,
  rewindUndoTail,
  type RewindTarget,
} from "./rewind";

const row = (entryId: string, role: "user" | "assistant", fields: Partial<RewindTarget> = {}): RewindTarget => ({ entryId, role, preview: entryId, ...fields });

/** Two turns, the way the daemon lists them: each message, then the answer that closed it. The newest answer cannot be picked. */
const TURNS: RewindTarget[] = [row("u1", "user"), row("a1", "assistant"), row("u2", "user"), row("a2", "assistant", { selectable: false })];

describe("rewindPresentation", () => {
  // parity: P23-074
  it("shows nothing removed until a row is picked, and leaves the newest answer as the current position", () => {
    const none = rewindPresentation(TURNS, undefined);
    expect(none).toMatchObject({ mode: "none", divider: undefined, removedUserMessageCount: 0, summary: { kind: "pickToSeeRemoved" }, confirmTitleKey: "hud.rewind.confirm" });
    expect(none.rowStates).toEqual(["normal", "normal", "normal", "current"]);
  });

  // parity: P23-075
  it("keeps the conversation up to a picked answer and removes the messages after it", () => {
    const keep = rewindPresentation(TURNS, "a1");
    expect(keep.mode).toBe("keepAnswer");
    expect(keep.rowStates).toEqual(["normal", "chosen", "removed", "removed"]);
    expect(keep.divider).toEqual({ placement: "below", entryId: "a1" });
    expect(keep.summary).toEqual({ kind: "removesMessagesAndReplies", messageCount: 1 });
    expect(keep.confirmTitleKey).toBe("hud.rewind.confirm.keep");
  });

  it("sends a picked message back to the input box, and counts it among the messages that leave", () => {
    const edit = rewindPresentation(TURNS, "u1");
    expect(edit.mode).toBe("editMessage");
    expect(edit.divider).toEqual({ placement: "above", entryId: "u1" });
    expect(edit.removedUserMessageCount).toBe(2);
    expect(edit.summary).toEqual({ kind: "messageReturnsLaterRemoved" });
    expect(edit.confirmTitleKey).toBe("hud.rewind.confirm.edit");
  });

  it("words the last message's own cases: nothing after it, or only its reply", () => {
    expect(rewindPresentation([row("u1", "user"), row("a1", "assistant", { selectable: false })], "u1").summary).toEqual({ kind: "messageReturnsReplyRemoved" });
    expect(rewindPresentation([row("u1", "user")], "u1").summary).toEqual({ kind: "messageReturns" });
  });

  it("counts a selection that is not in the list, or not selectable, as none", () => {
    expect(rewindPresentation(TURNS, "a2").mode).toBe("none");
    expect(rewindPresentation(TURNS, "missing").selectedId).toBeUndefined();
  });
});

describe("rewindSelectionMoved", () => {
  it("starts from the nearest end, steps over the unselectable row, and stops at the ends", () => {
    expect(rewindSelectionMoved(TURNS, undefined, -1)).toBe("u2");
    expect(rewindSelectionMoved(TURNS, undefined, 1)).toBe("u1");
    expect(rewindSelectionMoved(TURNS, "a1", 1)).toBe("u2");
    expect(rewindSelectionMoved(TURNS, "u2", 1)).toBe("u2");
    expect(rewindSelectionMoved(TURNS, "u1", -1)).toBe("u1");
    expect(rewindSelectionMoved([row("a", "assistant", { selectable: false })], undefined, 1)).toBeUndefined();
  });
});

describe("parseRewindTargets", () => {
  // parity: P23-073
  it("keeps the rows the daemon sent and drops one that cannot be addressed", () => {
    const parsed = parseRewindTargets({
      targets: [
        { entryId: "u1", role: "user", preview: "hello", imageCount: 2, createdAt: "2026-11-01T00:00:00.000Z" },
        { entryId: "a1", role: "assistant", preview: "", status: "cancelled", selectable: false },
        { role: "user", preview: "no id" },
        { entryId: "x", role: "system", preview: "?" },
      ],
    });
    expect(parsed).toEqual([
      { entryId: "u1", role: "user", preview: "hello", imageCount: 2, createdAt: "2026-11-01T00:00:00.000Z" },
      { entryId: "a1", role: "assistant", preview: "", status: "cancelled", selectable: false },
    ]);
    expect(parseRewindTargets(undefined)).toEqual([]);
    expect(parseRewindTargets({ targets: "nope" })).toEqual([]);
  });
});

describe("a row's text", () => {
  it("shows the cleaned text as the daemon sent it", () => {
    expect(rewindDisplayText(row("u1", "user", { preview: "fix the typo" }))).toBe("fix the typo");
  });

  // parity: P23-073, P23-074
  it("names a table and code by what they are, and says when an answer was stopped, failed or is empty", () => {
    const text = (role: "user" | "assistant", more: object) => rewindDisplayText(row("x", role, { preview: "", ...more }));
    expect([text("assistant", { preview: "a | b", previewKind: "table" }), text("assistant", { preview: "x = 1", previewKind: "code", codeLanguage: "py" }), text("assistant", { previewKind: "code" })]).toEqual(["hud.rewind.preview.table", "hud.rewind.preview.codeLanguage \u00b7 x = 1", "hud.rewind.preview.code"]);
    const [cancelled, failed, empty] = [text("assistant", { status: "cancelled" }), text("assistant", { status: "failed" }), text("assistant", { status: "empty", previewKind: "empty" })];
    expect([cancelled, failed]).toEqual(["hud.rewind.preview.cancelled", "hud.rewind.preview.failed"]);
    expect(empty).toMatch(/^hud\.rewind\.preview\./);
    expect(new Set([cancelled, failed, empty]).size).toBe(3);
  });

  it("puts an image chip under text, and lets the text say so when images are all there is", () => {
    expect(rewindShowsImageChip(row("u1", "user", { preview: "look", imageCount: 2 }))).toBe(true);
    expect(rewindShowsImageChip(row("u1", "user", { preview: "", imageCount: 2 }))).toBe(false);
    expect(rewindShowsImageChip(row("u1", "user", { preview: "look" }))).toBe(false);
  });
});

describe("parseRewindOutcome", () => {
  // parity: P23-075
  it("offers the undo with the daemon's count and remembers the message that went back to the input box", () => {
    expect(parseRewindOutcome({ removedMessageCount: 3, undoAvailable: true, editorText: "  redo this  " }, 1)).toEqual({
      editorText: "redo this",
      notice: { removedMessageCount: 3, insertedEditorText: "redo this" },
    });
  });

  it("uses the sheet's own count when the daemon gave none, and never says fewer than one", () => {
    expect(parseRewindOutcome({ undoAvailable: true }, 2).notice?.removedMessageCount).toBe(2);
    expect(parseRewindOutcome({ undoAvailable: true, removedMessageCount: 0 }, 0).notice?.removedMessageCount).toBe(1);
  });

  it("remembers which messages the rewind removed", () => {
    expect(parseRewindOutcome({ undoAvailable: true, removedMessageCount: 1, removedIds: ["u2", "a2"] }, 1).notice?.removedIds).toEqual(["u2", "a2"]);
  });

  it("offers no undo when the daemon does not, or told nothing, but still returns the message", () => {
    expect(parseRewindOutcome({ undoAvailable: false, editorText: "again" }, 1)).toEqual({ editorText: "again" });
    expect(parseRewindOutcome(undefined, 1)).toEqual({});
  });
});

describe("rewindRelativeTime", () => {
  const now = Date.parse("2026-11-10T12:00:00.000Z");

  it("picks the unit by how long ago the row was written", () => {
    const minutes = rewindRelativeTime("2026-11-10T11:55:00.000Z", now, "en");
    const hours = rewindRelativeTime("2026-11-10T09:00:00.000Z", now, "en");
    const days = rewindRelativeTime("2026-11-07T12:00:00.000Z", now, "en");
    expect(minutes).toMatch(/5/);
    expect(hours).toMatch(/3/);
    expect(days).toMatch(/3/);
    expect(new Set([minutes, hours, days]).size).toBe(3);
  });

  it("says nothing for a time that is missing or does not parse", () => {
    expect(rewindRelativeTime(undefined, now, "en")).toBeUndefined();
    expect(rewindRelativeTime("yesterday", now, "en")).toBeUndefined();
  });
});

describe("rewindUndoTail", () => {
  const ids = (...list: string[]) => list.map((id) => ({ id }));

  it("stays the same right after the rewind whether its removal has arrived yet, and while an undo restores those messages", () => {
    const removed = ["u2", "a2"];
    const tail = rewindUndoTail(ids("u1", "a1", "u2", "a2"), removed);
    expect(tail).toBe("a1");
    expect(rewindUndoTail(ids("u1", "a1"), removed)).toBe(tail);
    expect(rewindUndoTail(ids("u1", "a1", "u2", "a2"), removed)).toBe(tail);
  });

  it("skips thinking, which a rewind's stopped turn drops in an update that can come after the answer", () => {
    const thinking = [{ id: "u1" }, { id: "a1" }, { id: "t1", kind: "agent_thinking" }];
    expect(rewindUndoTail(thinking, ["u2"])).toBe(rewindUndoTail(ids("u1", "a1"), ["u2"]));
  });

  it("changes once a new message reaches the conversation from anywhere", () => {
    expect(rewindUndoTail(ids("u1", "a1", "u3"), ["u2"])).not.toBe(rewindUndoTail(ids("u1", "a1"), ["u2"]));
    // Rewound past the first message: nothing is left, and the next message is new.
    expect(rewindUndoTail(ids("u2"), ["u1"])).not.toBe(rewindUndoTail(ids(), ["u1"]));
  });
});
