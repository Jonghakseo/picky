import { describe, expect, it } from "vitest";
import {
  anchorIdAfterLoadingMore,
  anchorIdIncluding,
  hiddenTurnCount,
  pinnedAnchorId,
  showsTopMarker,
  visibleStartIndex,
} from "./history-window";

/** `count` turns: a user message `u<n>` followed by a reply `a<n>`, as in the HUD's tests. */
function turns(count: number, startingAt = 1): Array<{ id: string; kind: "user_text" | "agent_text" }> {
  return Array.from({ length: count }, (_, offset) => [
    { id: `u${startingAt + offset}`, kind: "user_text" as const },
    { id: `a${startingAt + offset}`, kind: "agent_text" as const },
  ]).flat();
}

function firstDrawn(messages: ReturnType<typeof turns>, anchor: string | null): string | undefined {
  const start = visibleStartIndex(messages, anchor);
  return messages[start ?? 0]?.id;
}

describe("the room's history window (PickyConversationHistoryWindowPolicy)", () => {
  // parity: P03-069
  it("draws the newest five turns of a long conversation and counts the rest as hidden", () => {
    const messages = turns(20);
    expect(firstDrawn(messages, null)).toBe("u16");
    expect(hiddenTurnCount(messages, null)).toBe(15);
    expect(visibleStartIndex(turns(5), null)).toBeNull();
  });

  // parity: P03-070
  it("brings earlier turns back five at a time, down to the first", () => {
    const messages = turns(13);
    const first = anchorIdAfterLoadingMore(messages, null);
    expect(first).toBe("u4");
    expect(hiddenTurnCount(messages, first)).toBe(3);
    const second = anchorIdAfterLoadingMore(messages, first);
    expect(second).toBe("u1");
    expect(visibleStartIndex(messages, second)).toBeNull();
  });

  // parity: P03-073
  it("keeps the window it opened with while new turns arrive, and trims again on the next open", () => {
    let messages = turns(5);
    const opened = pinnedAnchorId(messages, null);
    messages = [...messages, ...turns(1, 6)];
    const pinned = pinnedAnchorId(messages, opened);
    expect(visibleStartIndex(messages, pinned)).toBeNull();
    expect(hiddenTurnCount(messages, pinnedAnchorId(messages, null))).toBe(1);

    let long = turns(30);
    const expanded = anchorIdAfterLoadingMore(long, null);
    long = [...long, ...turns(5, 31)];
    expect(firstDrawn(long, expanded)).toBe("u21");
  });

  it("re-pins to the base window when the anchor disappears (a compaction rewrote the ids)", () => {
    const messages = turns(20);
    expect(pinnedAnchorId(messages, "gone")).toBe("u16");
    expect(firstDrawn(messages, "gone")).toBe("u16");
  });

  // parity: P03-072
  it("shows the top row only once the window holds five turns or hides some", () => {
    const shows = (messages: ReturnType<typeof turns>, anchor: string | null = null) => {
      const start = visibleStartIndex(messages, anchor);
      return showsTopMarker(hiddenTurnCount(messages, anchor), messages.slice(start ?? 0));
    };
    expect(shows(turns(4))).toBe(false);
    expect(shows(turns(5))).toBe(true);
    const long = turns(8);
    expect(shows(long, anchorIdAfterLoadingMore(long, null))).toBe(true);
  });

  it("widens the window to a question still waiting above it", () => {
    const messages = turns(12);
    const questionIndex = messages.findIndex((message) => message.id === "a3");
    const anchor = anchorIdIncluding(messages, pinnedAnchorId(messages, null), questionIndex);
    expect(anchor).toBe("u3");
    expect(firstDrawn(messages, anchor)).toBe("u3");
    // Already on screen: the window stays as it is.
    const recent = messages.findIndex((message) => message.id === "a11");
    expect(anchorIdIncluding(messages, "u8", recent)).toBe("u8");
  });
});
