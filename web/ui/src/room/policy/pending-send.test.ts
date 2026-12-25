import { describe, expect, it } from "vitest";

import type { PickyQueueItem, PickySessionMessage } from "@src/protocol";
import type { RemoteMainMessage } from "@src/remote/protocol";
import { ACCEPTED_LINGER_MS, isDelivered, pendingSend, settlePendingSends, showsPendingBubble, visiblePendingSends, type PendingTarget } from "./pending-send";

function user(id: string, text: string): PickySessionMessage {
  return { id, kind: "user_text", text, createdAt: "2026-12-12T09:00:00.000Z" };
}

function queued(id: string, text: string): PickyQueueItem {
  return { id, text: `<envelope>${text}</envelope>`, displayText: text, enqueuedAt: "2026-12-12T09:00:00.000Z" };
}

const image = { name: "screen.png", previewUrl: "blob:screen" };

describe("which sends show a sending bubble (PickyComposerAcknowledgementPolicy)", () => {
  // parity: P02-186
  it("shows one for plain text and skills, not for shell commands or slash commands that write their own receipt", () => {
    expect(showsPendingBubble("릴리즈 노트를 다듬어 줘", 0, false)).toBe(true);
    expect(showsPendingBubble("/skill:review 이 PR 봐 줘", 0, false)).toBe(true);
    expect(showsPendingBubble("!git status", 0, false)).toBe(false);
    expect(showsPendingBubble("/compact", 0, false)).toBe(false);
    // With images `!` is not a shell command (the gateway puts the image paths before it).
    expect(showsPendingBubble("!중요 이 화면 봐 줘", 1, false)).toBe(true);
    // The Picky room has no shell or slash commands.
    expect(showsPendingBubble("/compact", 0, true)).toBe(true);
  });
});

describe("the sending bubble hands over to the conversation", () => {
  const before: PendingTarget = { messages: [user("u-old", "확인해 줘")], queued: [] };

  // parity: P03-075, P21-134, P22-104
  it("stays until a new message with the same text is journaled, then there is only that message", () => {
    const sent = pendingSend("p1", "확인해 줘", [], before);
    // The same words sent earlier are not this send.
    expect(visiblePendingSends([sent], before, 0)).toEqual([sent]);
    const after: PendingTarget = { messages: [user("u-old", "확인해 줘"), user("u-new", "확인해 줘\r\n")], queued: [] };
    expect(isDelivered(sent, after)).toBe(true);
    expect(visiblePendingSends([sent], after, 0)).toEqual([]);
  });

  it("hands over to a queued steer or follow-up the Pickle holds", () => {
    const busy: PendingTarget = { messages: [], queued: [queued("q-old", "다음엔 표로")] };
    const sent = pendingSend("p1", "다음엔 표로", [], busy);
    expect(isDelivered(sent, busy)).toBe(false);
    expect(isDelivered(sent, { messages: [], queued: [queued("q-old", "다음엔 표로"), queued("q-new", "다음엔 표로")] })).toBe(true);
  });

  it("matches a message with images by its start, since the gateway appends their paths", () => {
    const sent = pendingSend("p1", "이 화면 봐 줘", [image], before);
    expect(isDelivered(sent, { messages: [user("u-new", "이 화면 봐 줘\n/Users/you/Remote/uploads/a.png")] })).toBe(true);
    const textOnly = pendingSend("p2", "이 화면 봐 줘", [], before);
    expect(isDelivered(textOnly, { messages: [user("u-new", "이 화면 봐 줘\n/Users/you/x.png")] })).toBe(false);
  });

  it("matches a `!` message with images, whose paths the gateway puts first", () => {
    const sent = pendingSend("p1", "!중요 이 화면 봐 줘", [image], before);
    expect(isDelivered(sent, { messages: [user("u-new", "/Users/you/Remote/uploads/a.png\n!중요 이 화면 봐 줘")] })).toBe(true);
  });

  it("hands one row to one bubble, so the same words sent twice keep the second bubble until its row", () => {
    const first = { ...pendingSend("p1", "계속", [], before), acceptedAt: 1_000 };
    const second = pendingSend("p2", "계속", [], before);
    const oneRow: PendingTarget = { messages: [user("u-old", "확인해 줘"), user("u-a", "계속")], queued: [] };
    expect(visiblePendingSends([first, second], oneRow, 1_500).map((sent) => sent.id)).toEqual(["p2"]);
    const twoRows: PendingTarget = { messages: [user("u-old", "확인해 줘"), user("u-a", "계속"), user("u-b", "계속")], queued: [] };
    expect(visiblePendingSends([first, second], twoRows, 1_500)).toEqual([]);
    // Once the first bubble is gone, its row is one the second already knew.
    const settled = settlePendingSends([first, second], oneRow, 1_500);
    expect(settled.map((sent) => sent.id)).toEqual(["p2"]);
    expect(visiblePendingSends(settled, oneRow, 1_500).map((sent) => sent.id)).toEqual(["p2"]);
    expect(visiblePendingSends(settled, twoRows, 1_500)).toEqual([]);
  });

  // parity: P21-134
  it("keeps a queued send's row through the moment it becomes a message, so a later send of the same words waits for its own", () => {
    const start: PendingTarget = { messages: [user("u-old", "확인해 줘")], queued: [] };
    const first = { ...pendingSend("p1", "계속", [], start), acceptedAt: 1_000 };
    // The first "계속" is queued behind the running turn; the second goes out after it.
    const queuedFirst: PendingTarget = { messages: start.messages, queued: [queued("q-a", "계속")] };
    let held = settlePendingSends([first], queuedFirst, 1_100);
    expect(visiblePendingSends(held, queuedFirst, 1_100)).toEqual([]);
    held = [...held, pendingSend("p2", "계속", [], queuedFirst)];
    expect(visiblePendingSends(held, queuedFirst, 1_200).map((sent) => sent.id)).toEqual(["p2"]);
    held = settlePendingSends(held, queuedFirst, 1_200);
    // The queued item turns into the first message: it is the first send's, the second bubble stays.
    const firstJournaled: PendingTarget = { messages: [...(start.messages ?? []), user("u-a", "계속")], queued: [] };
    expect(visiblePendingSends(held, firstJournaled, 1_300).map((sent) => sent.id)).toEqual(["p2"]);
    held = settlePendingSends(held, firstJournaled, 1_300);
    expect(held.map((sent) => sent.id)).toEqual(["p2"]);
    expect(visiblePendingSends(held, firstJournaled, 1_400).map((sent) => sent.id)).toEqual(["p2"]);
    // Its own message hands it over.
    const bothJournaled: PendingTarget = { messages: [...(firstJournaled.messages ?? []), user("u-b", "계속")], queued: [] };
    expect(settlePendingSends(held, bothJournaled, 1_500)).toEqual([]);
  });

  // parity: P21-134
  it("lets a queued send go a few seconds after its row left the queue without a message (removed from the queue)", () => {
    const sent = pendingSend("p1", "계속", [], { messages: [], queued: [] });
    const queuedNow: PendingTarget = { messages: [], queued: [queued("q-a", "계속")] };
    let held = settlePendingSends([sent], queuedNow, 1_000);
    const emptied: PendingTarget = { messages: [], queued: [] };
    held = settlePendingSends(held, emptied, 2_000);
    expect(held.map((item) => item.id)).toEqual(["p1"]);
    expect(visiblePendingSends(held, emptied, 2_000)).toEqual([]);
    expect(settlePendingSends(held, emptied, 2_000 + ACCEPTED_LINGER_MS)).toEqual([]);
  });

  it("hands over in the Picky room to the user message the gateway relays", () => {
    const main: RemoteMainMessage[] = [{ id: "m1", role: "assistant", text: "안녕하세요", createdAt: "2026-12-12T09:00:00.000Z" }];
    const sent = pendingSend("p1", "알람 맞춰 줘", [], { mainMessages: main });
    expect(isDelivered(sent, { mainMessages: main })).toBe(false);
    expect(isDelivered(sent, { mainMessages: [...main, { id: "m2", role: "user", text: "알람 맞춰 줘", createdAt: "2026-12-12T09:00:01.000Z" }] })).toBe(true);
  });

  // parity: P22-106
  it("leaves a few seconds after the Mac accepted a send whose row never appears", () => {
    const sent = { ...pendingSend("p1", "확인해 줘", [], before), acceptedAt: 1_000 };
    expect(visiblePendingSends([sent], before, 1_000 + ACCEPTED_LINGER_MS - 1)).toEqual([sent]);
    expect(visiblePendingSends([sent], before, 1_000 + ACCEPTED_LINGER_MS)).toEqual([]);
  });

  it("waits as long as the send does while the Mac has not answered (a resend after a reconnect keeps it)", () => {
    const sent = pendingSend("p1", "확인해 줘", [], before);
    expect(visiblePendingSends([sent], before, 60 * 60_000)).toEqual([sent]);
  });
});
