/** PickyTests/PickyReportSidePanelTests.swift, and the outline, search and window rules of PickyReportViewer.swift. */
import { beforeAll, describe, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import {
  backTitle, closeTab, firstWindowFrame, goBack, matchingBlocks, openPage, openReportSymbol, openTab, outlineOf, reportButtonInset, reportFileName, reportSummary, reportTime, reportWindowFrame, REPORT_WINDOW,
  sameBlock, sectionSummary, sidePanelFrame, stepMatch, tabTitle, zoomed, type PanelPage, type ReportDocument, type ReportTabs,
} from "./report";

beforeAll(() => setLocale("ko"));
const document = (id: string, markdown = "", title = id): ReportDocument => ({ id, sessionId: "s", title, markdown });

describe("a report's name", () => {
  // parity: P07-165
  it("has the time in 24 hours in every language", () => {
    const at = new Date(2026, 11, 6, 22, 5).toISOString();
    expect([reportTime(at, "ko"), reportTime(at, "en"), reportTime(new Date(2026, 11, 6, 0, 5).toISOString(), "en")]).toEqual(["22:05", "22:05", "00:05"]);
  });

  // parity: P07-166
  it("adds the first heading or line as plain text", () => {
    expect(reportSummary("intro\n\n## **결과** `x` [문서](https://a.b)")).toBe("결과 x 문서");
    expect(reportSummary("```\n| a |\n- keep SESSION_COOKIE and _this_")).toBe("keep SESSION_COOKIE and this");
    expect(reportSummary(`# ${"가".repeat(41)}`)).toBe(`${"가".repeat(39)}\u2026`);
    expect([reportSummary("\n \n"), tabTitle(document("a", "", "10:15 응답"))]).toEqual([undefined, "10:15 응답"]);
    expect(tabTitle(document("a", "# 요약", "10:15 응답"))).toBe("10:15 응답 \u00b7 요약");
  });

  // parity: P07-167
  it("makes a file name that Windows takes too", () => {
    expect(reportFileName({ kind: "agent_text", id: "msg:1/2?" })).toBe("response-msg-1-2.md");
    expect(reportFileName({ kind: "system", id: "..", notifyType: "info" })).toBe("notify-report.md");
  });
});

describe("the side panel", () => {
  const report: PanelPage = { kind: "report", id: "r", sessionId: "s", document: document("r", "", "10:15 응답") };
  const work: PanelPage = { kind: "workProcess", id: "w", sessionId: "s" };
  const call = (id: string): PanelPage => ({ kind: "toolCalls", id, sessionId: "s", backTitle: "bash" });

  // parity: P07-157, P07-176, P08-002, P08-005, P08-006
  it("stacks what is opened inside it and starts again from outside", () => {
    const path = openPage(openPage([], work, "outside"), call("c1"), "panel");
    expect(path.map((page) => page.id)).toEqual(["w", "c1"]);
    expect(openPage(path, call("c2"), "outside").map((page) => page.id)).toEqual(["c2"]);
    expect(openPage([report], report, "outside")).toEqual([]);
    expect(openPage(path, { ...call("x"), sessionId: "other" }, "panel").map((page) => page.id)).toEqual(["x"]);
  });

  // parity: P07-177
  it("goes back one page and names it", () => {
    const path = [report, work, call("c")];
    expect([backTitle([report]), backTitle([report, work]), backTitle([call("a"), call("b")])]).toEqual([undefined, "10:15 응답", "bash"]);
    expect([goBack(path).length, goBack([report]).length]).toEqual([2, 1]);
  });

  const area = { x: 0, y: 0, width: 1440, height: 900 };
  // parity: P07-169, P07-170
  it("sits beside the card, away from a side dock or on the roomier side", () => {
    const card = { x: 800, y: 100, width: 446, height: 640 };
    expect(sidePanelFrame(card, area, "right")).toEqual({ side: "left", frame: { x: 190, y: 100, width: 600, height: 640 } });
    expect(sidePanelFrame({ ...card, x: 190 }, area, "left")).toEqual({ side: "right", frame: { x: 646, y: 100, width: 600, height: 640 } });
    expect(sidePanelFrame({ ...card, x: 480 }, area, "right")?.frame).toMatchObject({ x: 8, width: 462 });
    expect(sidePanelFrame({ ...card, x: 480 }, area, "top")?.side).toBe("right");
    expect(sidePanelFrame({ ...card, y: 300 }, area, "right")?.frame.height).toBe(592);
  });

  // parity: P07-159, P07-160, P08-003
  it("has no place under 420 points, and the button says where a report opens", () => {
    expect(sidePanelFrame({ x: 437, y: 0, width: 446, height: 640 }, area, "right")).toBeUndefined();
    expect(sidePanelFrame({ x: 438, y: 0, width: 446, height: 640 }, area, "right")?.frame.width).toBe(420);
    expect([openReportSymbol("left"), openReportSymbol("right"), openReportSymbol(undefined)]).toEqual(["sidebar.left", "sidebar.right", "macwindow"]);
  });

  // parity: P07-161
  it("makes a short bubble tall enough for the button", () => {
    expect([reportButtonInset(20, 13, 1), reportButtonInset(200, 13, 1), reportButtonInset(20, 13, 1, 2)]).toEqual([19, 0, 44]);
  });
});

describe("the report window", () => {
  // parity: P07-183, P07-191
  it("refreshes an open message's tab and selects the one before a closed one", () => {
    let state: ReportTabs | undefined = openTab({ tabs: [] }, document("a"));
    state = openTab(openTab(state, document("b")), document("c"));
    state = openTab(state, document("a", "new"));
    expect([state.tabs.map((tab) => tab.id), state.selected, state.tabs[0]!.markdown]).toEqual([["a", "b", "c"], "a", "new"]);
    state = closeTab({ ...state, selected: "c" }, "c")!;
    expect(state.selected).toBe("b");
    state = closeTab(state, "a")!;
    expect([state.selected, closeTab(state, "b")]).toEqual(["b", undefined]);
  });

  // parity: P07-184, P07-186
  it("opens at the top right, returns to its own place, and moves off another window's corner", () => {
    const saved = firstWindowFrame(REPORT_WINDOW, { x: 0, y: 0, width: 1440, height: 860 });
    expect(saved).toEqual({ x: 556, y: 24, width: 860, height: 680 });
    expect(firstWindowFrame(REPORT_WINDOW, { x: 0, y: 0, width: 800, height: 600 })).toMatchObject({ width: 752, height: 552 });
    const next = { ...saved, x: saved.x + 28, y: saved.y + 28 };
    expect(reportWindowFrame(saved, undefined, [{ ...saved, x: saved.x + 3 }])).toEqual(next);
    expect(reportWindowFrame(saved, undefined, [saved, next])).toMatchObject({ x: saved.x + 56 });
    expect(reportWindowFrame(saved, next, [next])).toEqual(next);
  });
});

describe("reading a report", () => {
  const blocks = [{ text: "제목", level: 1 }, { text: "One paragraph" }, { text: "하나", level: 2 }, { text: "two" }, { text: "둘", level: 2 }, { text: "two" }];
  // parity: P07-199, P07-200
  it("marks blocks that hold the words and steps around both ends", () => {
    expect([matchingBlocks(blocks, " TWO "), matchingBlocks(blocks, "하나".normalize("NFD")), matchingBlocks(blocks, " ")]).toEqual([[3, 5], [2], []]);
    expect([stepMatch(1, 2, 1), stepMatch(0, 2, -1), stepMatch(0, 0, 1)]).toEqual([0, 1, 0]);
  });

  // parity: P07-179
  it("names the sections of its top level", () => {
    expect(sectionSummary(outlineOf(blocks))).toBe("제목");
    expect(sectionSummary(outlineOf(blocks.slice(1)))).toBe("하나 \u00b7 둘");
    expect(sectionSummary([])).toBeUndefined();
  });

  // parity: P07-207
  it("finds the block that was being read after the text changed", () => {
    const after = [{ text: "new" }, ...blocks];
    expect([sameBlock(blocks, 5, after), sameBlock(blocks, 3, after), sameBlock(blocks, 1, [{ text: "x" }])]).toEqual([6, 4, 0]);
  });

  // parity: P07-198
  it("zooms in tenths between 0.7 and 2.5", () => {
    expect([zoomed(1, 1), zoomed(1.1, 1), zoomed(0.7, -1), zoomed(2.5, 1)]).toEqual([1.1, 1.2, 0.7, 2.5]);
  });
});
