import { describe, expect, it } from "vitest";
import type { RemoteMainDelegation, RemoteMainMessage } from "@src/remote/protocol";
import { mainTimeline, type MainTimelineEntry } from "../room/policy/main-tasks";
import { hasEarlier, historyAnchor, historyCardHeight, showsHistory } from "./history";

const at = (second: number): string => new Date(second * 1_000).toISOString();
const message = (role: RemoteMainMessage["role"], second: number): RemoteMainMessage => ({ id: `m${second}`, role, text: "text", createdAt: at(second) });
const decision = (state: RemoteMainDelegation["state"], second: number): RemoteMainDelegation => ({ id: "fix", state, title: "Fix the discount", question: "Hand it to a Pickle?", createdAt: at(second) }) as RemoteMainDelegation;
const timeline = (messages: RemoteMainMessage[], decisions: RemoteMainDelegation[] = []): MainTimelineEntry[] => mainTimeline({ messages, tasks: [], decisions });

const TWO_TURNS = [message("user", 1), message("assistant", 2), message("user", 3), message("assistant", 4)];

describe("the conversation above Quick Input", () => {
  // parity: P14-159, P14-161
  it("opens at the last thing the user said", () => {
    const entries = timeline(TWO_TURNS);
    expect([historyAnchor(entries), hasEarlier(entries)]).toEqual(["m3", true]);
    expect(historyAnchor(timeline(TWO_TURNS.slice(0, 3)))).toBe("m3");
    expect(hasEarlier(timeline(TWO_TURNS.slice(0, 2)))).toBe(false);
    expect([historyAnchor([]), hasEarlier([]), showsHistory([], 148)]).toEqual([undefined, false, false]);
  });

  // parity: P14-161
  it("opens at a question of that turn that still waits, not at an answered or an older one", () => {
    expect(historyAnchor(timeline(TWO_TURNS, [decision("pending", 5)]))).toBe("decision-fix");
    expect(historyAnchor(timeline(TWO_TURNS, [decision("task", 5)]))).toBe("m3");
    expect(historyAnchor(timeline([...TWO_TURNS.slice(0, 2), message("user", 10)], [decision("pending", 3)]))).toBe("m10");
  });

  // parity: P14-160
  it("is 148 tall, less on a small screen or with little room, and gone below 64", () => {
    expect(historyCardHeight()).toBe(148);
    expect(historyCardHeight({ screenHeight: 800, above: 100 })).toBe(100);
    expect(historyCardHeight({ screenHeight: 240, above: 200 })).toBe(108);
    expect([showsHistory(timeline(TWO_TURNS), 64), showsHistory(timeline(TWO_TURNS), 63)]).toEqual([true, false]);
  });
});
