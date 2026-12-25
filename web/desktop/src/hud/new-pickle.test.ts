import { expect, it } from "vitest";
import { runningLabel } from "../dock/glyphs";
import { GROUP_COLOR_ORDER, groupAccent, relativeTime } from "../dock/text";
import { DisplayStore } from "./display-state";
import { folderName, folderSections, newGroupColor } from "./NewPickle";

// parity: P05-151, P20-083
it("lists each folder once: pinned, 3 frequent, then 5 recent or 3 beside pinned ones", () => {
  const recent = ["a", "b", "c", "d", "e", "f", "g"];
  expect(folderSections({ pinned: [], frequent: ["w", "x", "y", "z"], recent: ["x", ...recent] })).toEqual({ pinned: [], frequent: ["w", "x", "y"], recent: ["a", "b", "c", "d", "e"] });
  expect(folderSections({ pinned: ["b"], frequent: ["b", "x"], recent })).toEqual({ pinned: ["b"], frequent: ["x"], recent: ["a", "c", "d"] });
});

// parity: P05-153
it("names a folder and its parent on either system", () => {
  expect([folderName("/Users/me/shop/"), folderName("C:\\work\\shop"), folderName("/shop")]).toEqual([{ name: "shop", parent: "/Users/me" }, { name: "shop", parent: "C:\\work" }, { name: "shop", parent: "/" }]);
});

// parity: P04-079
it("suggests an accent the fewest groups use, never gray", () => {
  expect(newGroupColor([0, 1, 2, 3, 4], 0.9)).toBe(5);
  expect([0, 0.5, 0.999].map((random) => newGroupColor([6, 6], random))).toEqual([0, 3, 5]);
});

// parity: P04-071, P22-003, P22-005
it("lists the seven colors gray first, and draws an unknown one as teal", () => {
  expect(GROUP_COLOR_ORDER.map(groupAccent)).toEqual(["gray", "amber", "teal", "blue", "purple", "pink", "red"].map((name) => `var(--ds-group-${name})`));
  expect([0, 1, 2, 3, 4, 5, 6].map(groupAccent)).toEqual(["teal", "amber", "blue", "pink", "purple", "red", "gray"].map((name) => `var(--ds-group-${name})`));
  expect(groupAccent(42)).toBe("var(--ds-group-teal)");
});

// parity: P04-066
it("counts running members from two, and stops at nine", () => {
  expect([1, 2, 9, 10].map(runningLabel)).toEqual([undefined, "2", "9", "9+"]);
});

// parity: P04-027, P26-175
it("tells the time in whole units of the page's language", () => {
  const now = Date.parse("2026-12-20T00:00:00Z");
  const ago = (seconds: number, locale: string) => relativeTime(new Date(now - seconds * 1_000).toISOString(), now, locale);
  expect([ago(90, "ko"), ago(7_300, "en"), ago(86_400 * 15, "ko"), ago(86_400 * 230, "en")]).toEqual(["1분 전", "2 hours ago", "2주 전", "7 months ago"]);
});

// parity: P22-008, P05-093, P05-105, P05-107, P05-138, P05-176, P20-069, P20-074, P20-076, P20-077, P20-078
it("remembers each display's own choices, and survives what it cannot read", () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
  new DisplayStore("left", storage).update({ preset: "large", pinned: true, collapsed: { g: true }, position: { side: "top", anchorPercent: 40 }, cardSize: { width: 500, height: 400 }, fontScale: 1.2 });
  expect(new DisplayStore("left", storage).state.value).toEqual({ fontScale: 1.2, preset: "large", pinned: true, collapsed: { g: true }, position: { side: "top", anchorPercent: 40 }, cardSize: { width: 500, height: 400 } });
  expect(new DisplayStore("right", storage).state.value).toMatchObject({ preset: "medium", pinned: false, collapsed: {}, position: { side: "right", anchorPercent: 22 } });
  // Whole points, and no size no screen has.
  kept.set("picky.display.left", '{"cardSize":{"width":500.4,"height":99999}}');
  expect(new DisplayStore("left", storage).state.value.cardSize).toEqual({ width: 500, height: 10_000 });
  kept.set("picky.display.left", '{"cardSize":{"width":"wide"}}');
  expect(new DisplayStore("left", storage).state.value.cardSize).toBeUndefined();
  kept.set("picky.display.left", '{"preset":"huge","position":{"side":"inside"}}');
  expect(new DisplayStore("left", storage).state.value).toMatchObject({ preset: "medium", position: { side: "right", anchorPercent: 22 } });
});
