import { describe, expect, it } from "vitest";

import type { RemoteDockGroup, RemoteRoom } from "../../../src/remote/protocol";
import { NO_FILTER, filterRooms, isFiltering, needsAnswerCount, quickSwitchRooms, searchTerms, type RoomFilter } from "./room-filter";
import { buildRoomSections } from "./room-sections";

function room(id: string, overrides: Partial<RemoteRoom> = {}): RemoteRoom {
  return {
    id,
    kind: "pickle",
    title: id,
    status: "completed",
    unread: false,
    pinned: false,
    archived: false,
    groupIds: [],
    pendingQuestion: false,
    backgroundTasks: 0,
    ...overrides,
  };
}

// Dock order as the gateway sends it; the filter must never reorder it.
const rooms = [
  room("main", { kind: "main", title: "Picky", status: "idle", preview: "알람 맞춰 둘게요" }),
  room("s-deploy", { title: "스테이징 배포", status: "waiting_for_input", pendingQuestion: true, groupIds: ["g-ops"], cwd: "/Users/you/src/infra" }),
  room("s-docs", { title: "문서 링크 점검", preview: "깨진 링크 3개를 고쳤어요", cwd: "/Users/you/src/Picky" }),
  room("s-flags", { title: "기능 플래그 정리", status: "waiting_for_input", pendingQuestion: true }),
  room("s-logs", { title: "로그 수집", groupIds: ["g-ops"], cwd: "/Users/you/src/infra" }),
  room("s-i18n", { title: "문구 카탈로그 정리", archived: true }),
  room("s-old", { title: "예전 배포", archived: true, pendingQuestion: true }),
];
const groups: RemoteDockGroup[] = [{ id: "g-ops", name: "운영", color: "teal" }];

function run(filter: Partial<RoomFilter>, composing = false) {
  const full = { ...NO_FILTER, ...filter };
  const terms = searchTerms(full.query, composing);
  return { ...filterRooms(rooms, full, terms), filtering: isFiltering(full, terms) };
}

const ids = (list: readonly RemoteRoom[]) => list.map((item) => item.id);

describe("room list search", () => {
  it("hides what does not match and keeps the dock order of the rest", () => {
    const result = run({ query: "infra" });
    expect(ids(result.active)).toEqual(["s-deploy", "s-logs"]);
    expect(run({ query: "배포" }).active.map((item) => item.id)).toEqual(["s-deploy"]);
  });

  it("looks in the title, the preview and the working folder, whatever the case", () => {
    expect(ids(run({ query: "깨진 링크" }).active)).toEqual(["s-docs"]);
    expect(ids(run({ query: "picky" }).active)).toEqual(["main", "s-docs"]);
    // Every word has to be found, in any of the three.
    expect(ids(run({ query: "infra 로그" }).active)).toEqual(["s-logs"]);
  });

  it("finds a decomposed Korean query (as some keyboards send it) in composed titles", () => {
    expect(ids(run({ query: "정리".normalize("NFD") }).active)).toEqual(["s-flags"]);
  });

  it("also searches the archive while something is typed, and keeps archived results apart", () => {
    const result = run({ query: "정리" });
    expect(ids(result.active)).toEqual(["s-flags"]);
    expect(ids(result.archived)).toEqual(["s-i18n"]);
    expect(run({}).archived).toEqual([]);
  });

  it("goes on with the settled part while a word is still being composed", () => {
    // "핔" is on its way to "피클"; matching it would empty the list for a keystroke.
    expect(searchTerms("배포 핔", true)).toEqual(["배포"]);
    expect(searchTerms("배포 핔", false)).toEqual(["배포", "핔"]);
    expect(ids(run({ query: "ㅂ" }, true).active)).toEqual(ids(rooms.filter((item) => !item.archived)));
  });

  it("finds nothing for a word in no room", () => {
    const result = run({ query: "없는 피클" });
    expect(result.filtering).toBe(true);
    expect(result.active).toEqual([]);
    expect(result.archived).toEqual([]);
  });

  it("is not filtering for blank input", () => {
    expect(run({ query: "   " }).filtering).toBe(false);
  });
});

describe("the needs-answer chip", () => {
  it("counts the rooms waiting for an answer, never archived ones", () => {
    expect(needsAnswerCount(rooms)).toBe(2);
    expect(needsAnswerCount(rooms.map((item) => ({ ...item, pendingQuestion: false })))).toBe(0);
  });

  it("keeps only waiting rooms in dock order, together with the search", () => {
    expect(ids(run({ needsAnswer: true }).active)).toEqual(["s-deploy", "s-flags"]);
    expect(run({ needsAnswer: true }).archived).toEqual([]);
    expect(ids(run({ needsAnswer: true, query: "정리" }).active)).toEqual(["s-flags"]);
    expect(run({ needsAnswer: true, query: "정리" }).archived).toEqual([]);
  });

  it("leaves a group header only where a member is left", () => {
    const result = run({ needsAnswer: true });
    const sections = buildRoomSections(result.active, groups);
    expect(sections.map((entry) => (entry.kind === "group" ? `group:${entry.group.id}:${ids(entry.rooms).join(",")}` : entry.room.id))).toEqual([
      "group:g-ops:s-deploy",
      "s-flags",
    ]);
    const none = buildRoomSections(run({ query: "문서" }).active, groups);
    expect(none.some((entry) => entry.kind === "group")).toBe(false);
  });
});

describe("the quick switcher (⌘K)", () => {
  const shown = (query: string, composing = false) =>
    quickSwitchRooms(rooms, groups, query, composing).map(({ room: found, archived }) => (archived ? `${found.id} (archived)` : found.id));

  it("lists every room that is not archived in the list's drawn order: Picky first, a group's members together", () => {
    // s-logs is in the group s-deploy opened, so it follows s-deploy as the list draws it.
    expect(shown("")).toEqual(["main", "s-deploy", "s-logs", "s-docs", "s-flags"]);
  });

  it("finds rooms with the list's own search, archived matches last and marked", () => {
    expect(shown("배포")).toEqual(["s-deploy", "s-old (archived)"]);
    expect(shown("infra")).toEqual(["s-deploy", "s-logs"]);
  });

  it("keeps the main room first even when the gateway sends it later", () => {
    const later = [...rooms.slice(1), rooms[0]!];
    expect(quickSwitchRooms(later, groups, "").map(({ room: found }) => found.id)[0]).toBe("main");
  });

  it("leaves a Korean syllable still being composed out of the search", () => {
    // "문섳" while typing "문서": only "문" is settled, which also finds the archived catalogue room.
    expect(shown("문섳", true)).toEqual(["s-docs", "s-i18n (archived)"]);
    expect(shown("문섳", false)).toEqual([]);
  });
});
