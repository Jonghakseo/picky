import { describe, expect, it } from "vitest";
import { dockMail, firstAlarm, vaultNotice } from "./notices";
import { insideArea, resizedFrame } from "./Windows";

describe("rows of the dock", () => {
  // parity: P04-136, P04-141, P16-179, P22-206
  it("show the oldest alarm that rings or was missed, and the newest mail", () => {
    const alarm = (id: string, state: string, fireAt: string) => ({ id, message: id, state, fireAt, createdAt: fireAt }) as never;
    expect(firstAlarm({ alarms: [alarm("later", "scheduled", "2026-01-01T00:00:00Z"), alarm("b", "ringing", "2026-01-03T00:00:00Z"), alarm("a", "missed", "2026-01-02T00:00:00Z")] })).toMatchObject({ id: "a", isRinging: false, others: 1 });
    const item = (id: string) => ({ id, title: id, source: { kind: "cli" } }) as never;
    expect(dockMail({ loaded: true, newCount: 5, arrivals: [item("a"), item("b")], otherArrivals: 24 }, "Picky")).toMatchObject({ itemId: "b", title: "b", others: 24 });
    expect(dockMail({ loaded: true, newCount: 5, arrivals: [], otherArrivals: 0 }, "Picky")).toBeUndefined();
  });
});

it("a credential's notice names who asks and what for", () => {
  const use = { id: "v", itemId: "i", itemName: "GitHub", target: "github.com/login", startedAt: "", firesAt: "" };
  expect(vaultNotice({ ...use, requester: { kind: "pickle", sessionId: "s", label: "Fix" }, route: "browser", secrets: ["password"] }).detail).toBe("vault.notice.detail.browser");
  expect(vaultNotice({ ...use, requester: { kind: "main", sessionId: "s" }, route: "browser" }).detail).toBe("vault.notice.detail");
});

describe("a window's frame", () => {
  const area = { width: 1000, height: 700 };
  const from = { x: 100, y: 100, width: 700, height: 500 };
  // parity: P05-199
  it("comes back into a smaller screen", () => {
    expect(insideArea({ x: 900, y: -40, width: 700, height: 900 }, area)).toEqual({ x: 300, y: 0, width: 700, height: 700 });
  });
  it("keeps the edge across from the one that is dragged, also at its smallest", () => {
    const minimum = { width: 620, height: 420 };
    expect(resizedFrame(from, "nw", { x: 200, y: 50 }, minimum, area)).toEqual({ x: 180, y: 150, width: 620, height: 450 });
    expect(resizedFrame(from, "se", { x: 900, y: 900 }, minimum, area)).toEqual({ x: 100, y: 100, width: 900, height: 600 });
  });
});
