import { describe, expect, it } from "vitest";

import { beginEdit, draftAfterSentDuringEdit, editedRowExists } from "./queue-edit";

describe("starting an edit", () => {
  it("keeps what the user was writing so cancel or save can give it back", () => {
    expect(beginEdit(null, { kind: "queue", itemId: "q1" }, "half-written note").restoredDraft).toBe("half-written note");
  });

  it("keeps the first draft when the user switches to another row mid-edit", () => {
    const first = beginEdit(null, { kind: "queue", itemId: "q1" }, "half-written note");
    const second = beginEdit(first, { kind: "scheduled", scheduledId: "d1" }, "text of row q1");
    expect(second).toEqual({ target: { kind: "scheduled", scheduledId: "d1" }, restoredDraft: "half-written note" });
  });

  it("keeps an empty draft empty", () => {
    expect(beginEdit(null, { kind: "queue", itemId: "q1" }, "").restoredDraft).toBe("");
  });
});

describe("the message going out during its edit", () => {
  const edit = beginEdit(null, { kind: "queue" as const, itemId: "q1", text: "look here" }, "half-written note");

  it("drops the words that were sent, so sending the added file does not repeat them", () => {
    expect(draftAfterSentDuringEdit(edit, " look here ", 1)).toEqual({ draft: "half-written note", unsent: true });
  });

  it("keeps changed words with the draft from before the edit", () => {
    expect(draftAfterSentDuringEdit(edit, "look there", 0)).toEqual({ draft: "look there\nhalf-written note", unsent: true });
  });

  it("keeps the words when a save got no answer, since nobody knows what went out", () => {
    expect(draftAfterSentDuringEdit({ ...edit, unconfirmed: true }, "look here", 0).draft).toBe("look here\nhalf-written note");
  });

  it("has nothing unsent when nothing was changed", () => {
    expect(draftAfterSentDuringEdit(edit, "look here", 0)).toEqual({ draft: "half-written note", unsent: false });
  });
});

describe("the row being edited", () => {
  const session = {
    queuedFollowUps: [{ id: "q1", text: "next" }],
    scheduledMessages: [{ id: "d1", text: "later", dueAt: "2026-11-09T10:00:00.000Z" }],
  } as unknown as Parameters<typeof editedRowExists>[1];

  it("exists while the Pickle still holds it", () => {
    expect(editedRowExists({ kind: "queue", itemId: "q1" }, session)).toBe(true);
    expect(editedRowExists({ kind: "scheduled", scheduledId: "d1" }, session)).toBe(true);
  });

  it("is gone once the Pickle took the follow-up or the timer fired", () => {
    expect(editedRowExists({ kind: "queue", itemId: "q2" }, session)).toBe(false);
    expect(editedRowExists({ kind: "scheduled", scheduledId: "d2" }, { ...session, scheduledMessages: [] })).toBe(false);
  });

  // A stop moves queued messages into the held list; editing one there must not end as "already sent".
  it("exists while a stop holds it", () => {
    const held = { ...session, queuedFollowUps: [], heldInputs: [{ id: "h1", kind: "steering", text: "this screen", enqueuedAt: "2026-11-09T09:00:00.000Z", heldAt: "2026-11-09T09:00:01.000Z" }] } as unknown as Parameters<typeof editedRowExists>[1];
    expect(editedRowExists({ kind: "queue", itemId: "h1" }, held)).toBe(true);
  });

  it("is assumed to exist before the first snapshot arrives", () => {
    expect(editedRowExists({ kind: "queue", itemId: "q1" }, undefined)).toBe(true);
  });
});
