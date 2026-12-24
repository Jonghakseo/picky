import { describe, expect, it } from "vitest";

import type { PickySessionMessage } from "@src/protocol";
import { stepHistory, submittedUserTexts } from "./history";

const sent = ["first", "second\nline two", "third"];

describe("submitted user texts", () => {
  it("keeps only the person's non-blank messages, oldest first", () => {
    const messages = [
      { kind: "user_text", text: "hello" },
      { kind: "agent_text", text: "hi" },
      { kind: "user_text", text: "   " },
      { kind: "command_receipt", text: "/compact" },
      { kind: "user_text", text: "again" },
    ] as PickySessionMessage[];
    expect(submittedUserTexts(messages)).toEqual(["hello", "again"]);
    expect(submittedUserTexts(undefined)).toEqual([]);
  });
});

describe("input history", () => {
  // parity: P02-140
  it("recalls the newest message from an empty draft and remembers what was typed", () => {
    const step = stepHistory("older", sent, "  ", 2, null);
    expect(step).toEqual({ draft: "third", position: { index: 2, stashedDraft: "  " } });
  });

  it("leaves the arrow to the text field when the draft has words or there is no history", () => {
    expect(stepHistory("older", sent, "typed", 5, null)).toBeNull();
    expect(stepHistory("older", [], "", 0, null)).toBeNull();
    expect(stepHistory("newer", sent, "", 0, null)).toBeNull();
  });

  // parity: P02-140
  it("walks back to older messages and forward again, ending on the draft that was stashed", () => {
    const first = stepHistory("older", sent, "", 0, null);
    const second = stepHistory("older", sent, first!.draft, first!.draft.length, first!.position);
    expect(second?.draft).toBe("second\nline two");
    // The oldest message has nothing before it.
    const oldest = stepHistory("older", sent, "first", 0, { index: 0, stashedDraft: "" });
    expect(oldest).toBeNull();
    const forward = stepHistory("newer", sent, second!.draft, second!.draft.length, second!.position);
    expect(forward?.draft).toBe("third");
    const back = stepHistory("newer", sent, forward!.draft, forward!.draft.length, forward!.position);
    expect(back).toEqual({ draft: "", position: null });
  });

  // parity: P02-140
  it("stops browsing once the recalled message is edited", () => {
    const position = { index: 2, stashedDraft: "" };
    expect(stepHistory("older", sent, "third!", 6, position)).toBeNull();
    expect(stepHistory("newer", sent, "third!", 6, position)).toBeNull();
  });

  // parity: P02-141
  it("moves the caret first inside a multi-line recall and steps only from the first or last line", () => {
    const position = { index: 1, stashedDraft: "" };
    const draft = "second\nline two";
    // On the second line, up belongs to the caret; on the first line it recalls an older message.
    expect(stepHistory("older", sent, draft, draft.length, position)).toBeNull();
    expect(stepHistory("older", sent, draft, 3, position)?.draft).toBe("first");
    // On the first line, down belongs to the caret; on the last line it recalls a newer message.
    expect(stepHistory("newer", sent, draft, 3, position)).toBeNull();
    expect(stepHistory("newer", sent, draft, draft.length, position)?.draft).toBe("third");
  });
});
