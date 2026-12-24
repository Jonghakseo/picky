import { describe, expect, it } from "vitest";

import type { PickySessionMessage } from "@src/protocol";
import { lastDurableMessageId, lastReadableMessageId, openingAnchorId } from "./read-position";

function message(id: string, kind: PickySessionMessage["kind"], text = "text"): PickySessionMessage {
  return { id, kind, text, createdAt: "2026-12-12T09:00:00.000Z" };
}

function activity(id: string): PickySessionMessage {
  return { ...message(id, "agent_activity"), activitySnapshot: { read: 2, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 } };
}

describe("where a Pickle's room opens (PickyConversationScrollPolicy)", () => {
  // reopenedCardResumesAtTheNewestUnreadReply
  // parity: P03-099
  it("opens on the reply that arrived after the last message read", () => {
    const messages = [message("u-read", "user_text"), message("a-read", "agent_text"), message("a-new", "agent_text")];
    expect(openingAnchorId(messages, "a-read")).toBe("a-new");
  });

  // cardWithNothingUnreadOpensAtTheEndAndRecordsIt
  // parity: P03-100
  it("opens at the end with nothing stored, or nothing new after it", () => {
    const messages = [message("u-read", "user_text"), message("a-last", "agent_text")];
    expect(openingAnchorId(messages, undefined)).toBeUndefined();
    expect(openingAnchorId(messages, "a-last")).toBeUndefined();
  });

  it("opens at the end when the stored message is gone (a rewind)", () => {
    expect(openingAnchorId([message("u1", "user_text"), message("a1", "agent_text")], "a-rewound")).toBeUndefined();
  });

  // pickleTurnStopsAtItsFinalReplyWithTheMessageAboveInView
  // parity: P03-103
  it("passes the turn's short notes for its final reply, and never lands on a thinking row", () => {
    const messages = [
      message("u-read", "user_text"),
      message("a-read", "agent_text"),
      message("u-ask", "user_text"),
      message("a-note-0", "agent_text", "Looking at the proposals first."),
      message("a-note-1", "agent_text", "Comparing them with the stored memories."),
      message("a-new", "agent_text", "New reply"),
      { ...message("act-new", "agent_activity") },
      message("t-1", "agent_thinking"),
    ];
    expect(openingAnchorId(messages, "u-ask")).toBe("a-new");
  });

  it("never opens on the user's own message", () => {
    const messages = [message("a-read", "agent_text"), message("u-new", "user_text", "a long pasted request")];
    expect(lastReadableMessageId(messages, "a-read")).toBeUndefined();
  });

  it("opens on an activity summary only when nothing else arrived", () => {
    expect(lastReadableMessageId([message("a-read", "agent_text"), activity("act")], "a-read")).toBe("act");
    expect(lastReadableMessageId([message("a-read", "agent_text"), message("a-new", "agent_text"), activity("act")], "a-read")).toBe("a-new");
  });
});

describe("what the room remembers when its end is on screen", () => {
  it("is the last message that outlives its turn, not a thinking row", () => {
    expect(lastDurableMessageId([message("u1", "user_text"), message("a1", "agent_text"), message("t1", "agent_thinking")])).toBe("a1");
    expect(lastDurableMessageId([])).toBeUndefined();
  });
});
