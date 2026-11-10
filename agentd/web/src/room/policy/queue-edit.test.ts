import { describe, expect, it } from "vitest";

import { beginEdit, editedRowExists } from "./queue-edit";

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

  it("is assumed to exist before the first snapshot arrives", () => {
    expect(editedRowExists({ kind: "queue", itemId: "q1" }, undefined)).toBe(true);
  });
});
