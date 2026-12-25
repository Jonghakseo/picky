/** The rules of what stands around the conversation: links, waiting messages, "Latest", the prompt cache and older tool calls. */
import { describe, expect, it } from "vitest";
import type { PickyArtifact, PickyToolActivity } from "@src/protocol";
import type { CommandOutcome } from "../../../client-core/src/page/protocol";
import { RecordedSource } from "../page/source";
import { sessionView } from "../testing/recordings";
import { LINKS } from "../testing/panels";
import { promptCacheNotice } from "./AboveComposer";
import { latestAction } from "./JumpButton";
import { linkBadges, trayArtifacts } from "./links";
import { opensForHeld, panelMaxHeight, scheduledGroups, scheduledSummary } from "./scheduled";
import { allTools, olderTools } from "./tools";

const NOW = Date.parse("2026-12-20T03:00:00Z");
const link = (id: string, url: string, kind = "link"): PickyArtifact => ({ id, kind, title: id, url, updatedAt: "2026-12-20T03:00:00Z" });

describe("the links of a Pickle", () => {
  // parity: P02-076, P03-030, P03-032, P03-033, P21-213
  it("leave out files, what is shown already and all after six, and number what looks alike", () => {
    expect(trayArtifacts(LINKS).map(({ id }) => id)).toEqual(["l1", "l2", "l3", "l4"]);
    expect(linkBadges(LINKS, ["https://github.com/acme/shop/pull/482"]).map(({ id, text }) => [id, text])).toEqual([["l2", "SHOP-12"], ["l3", undefined]]);
    // The same pull request, whatever page of it; not one whose number only begins like it, nor another repository's.
    const pull = (path: string) => linkBadges([link("a", `https://github.com/${path}`, "github")], ["https://github.com/acme/shop/pull/482"]).length;
    expect([pull("acme/shop/pull/482/files"), pull("Acme/Shop/pull/482#discussion_r1"), pull("acme/shop/pull/4820"), pull("acme/other/pull/482")]).toEqual([0, 0, 1, 1]);
    // One that was unlinked has a row of its own for its address; a link to another page of it stays.
    const unlinked = (path: string) => linkBadges([link("a", `https://github.com/acme/shop/pull/${path}`, "github")], [], ["https://github.com/acme/shop/pull/470"]).length;
    expect([unlinked("470"), unlinked("470/files")]).toEqual([0, 1]);
    expect(linkBadges([link("a", "https://linear.app/acme/issue/ENG-7/x", "linear"), link("b", "https://github.com/acme/shop/issues/9", "github")], []).map(({ text }) => text)).toEqual(["ENG-7", "#9"]);
    const slack = (n: number) => link(`s${n}`, `https://acme.slack.com/archives/C${n}`, "slack");
    expect(linkBadges([slack(1), slack(2)], []).map(({ text }) => text)).toEqual(["#1", "#2"]);
    expect(linkBadges([link("a", "https://a.example/1"), link("b", "https://b.example/1"), link("c", "https://a.example/2")], []).map(({ text }) => text)).toEqual(["#1", undefined, "#2"]);
    expect(linkBadges(Array.from({ length: 9 }, (_, index) => link(`${index}`, `https://h${index}.example`)), [])).toHaveLength(6);
  });
});

describe("messages that wait", () => {
  const timed = (id: string, dueAt: string) => ({ id, text: id, dueAt }) as never;
  // parity: P03-158, P03-160, P03-161, P03-167, P22-119, P23-040
  it("are held ones, then follow-ups, then what is due, by the minute", () => {
    const groups = scheduledGroups(
      { heldInputs: [{ id: "h", text: "h", attachedImagesCount: 1 } as never], queuedFollowUps: [{ id: "f", text: "f" } as never, { text: "no id" } as never], scheduledMessages: [timed("late", "2026-12-20T05:00:00Z"), timed("b", "2026-12-20T03:20:40Z")] },
      [{ id: "c", name: "Cron", at: Date.parse("2026-12-20T03:20:10Z"), rule: "daily" }], NOW, "en",
    );
    expect(groups.map(({ rows }) => rows.map(({ id }) => id))).toEqual([["h"], ["f", "follow-up-1"], ["cron:c", "b"], ["late"]]);
    const held = (id: string, images?: number) => ({ id, text: id, ...(images === undefined ? {} : { attachedImagesCount: images }) }) as never;
    const [stopped] = scheduledGroups({ heldInputs: [held("first", 2), held("second"), held("third", 1)] }, [], NOW, "en");
    expect(stopped!.rows.map(({ id, meta, isActionable }) => [id, meta, isActionable])).toEqual([["first", "hud.scheduled.row.images.other", true], ["second", undefined, true], ["third", "hud.scheduled.row.images.one", true]]);
    expect(groups[1]!.rows.map(({ isActionable }) => isActionable)).toEqual([true, false]);
    expect(groups[2]).toMatchObject({ title: "hud.scheduled.relative.minutes", rows: [{ kind: "cron", meta: "daily" }, { kind: "timed" }] });
  });

  // parity: P03-119, P03-157, P02-205, P02-204
  it("are one line, which names what is held first and opens by itself only for more of it", () => {
    const summary = (...kinds: Array<"held" | "timed" | "cron">) => scheduledSummary([{ id: "g", title: "soon", rows: kinds.map((kind, index) => ({ id: `${index}`, kind, text: "", isActionable: true })) }]);
    expect(summary("held", "timed")).toMatchObject({ symbol: "pause.circle", next: "hud.scheduled.summary.alsoScheduled" });
    expect(summary("held")?.next).toBeUndefined();
    expect([summary("timed")?.symbol, summary("cron")?.symbol, summary("cron", "timed")?.text]).toEqual(["calendar.badge.clock", "clock", "hud.scheduled.summary.withRuns"]);
    expect(scheduledSummary([])).toBeUndefined();
    expect([opensForHeld(0, 1), opensForHeld(2, 2), opensForHeld(2, 1)]).toEqual([true, false, false]);
    expect([panelMaxHeight(600), panelMaxHeight(360)]).toEqual([240, 144]);
  });
});

// parity: P03-106, P03-107
describe("the Latest button", () => {
  it("shows away from the end, and not for a run alone while the newest reply is being read", () => {
    const at = { isAtEnd: false, isHolding: false, hasUnread: false, isRunning: false };
    expect([latestAction({ ...at, isAtEnd: true, hasUnread: true, isRunning: true }), latestAction(at), latestAction({ ...at, hasUnread: true }), latestAction({ ...at, isRunning: true }), latestAction({ ...at, isRunning: true, isHolding: true }), latestAction({ ...at, isRunning: true, isHolding: true, hasUnread: true })])
      .toEqual(["hidden", "hidden", "latest", "runningBelow", "hidden", "runningBelow"]);
  });
});

// parity: P03-172, P03-173
describe("the notice of an expired prompt cache", () => {
  const meta = (more: object = {}) => ({ ...sessionView("one").meta, promptCache: { usedAt: "u1", expiresAt: "2026-12-20T02:59:00Z", freeCompaction: true }, contextUsage: { tokens: 130_000, contextWindow: 200_000, percent: 65 }, ...more });
  // parity: P23-028
  it("is offered once per cache entry, for a long conversation at rest", () => {
    expect(promptCacheNotice(meta(), {}, NOW)).toEqual({ phase: "offer", tokens: 130_000 });
    expect([
      promptCacheNotice(meta(), { dismissed: "u1" }, NOW), promptCacheNotice(meta(), {}, NOW - 120_000), promptCacheNotice(meta({ status: "running" }), {}, NOW),
      promptCacheNotice(meta({ contextUsage: { tokens: 10, contextWindow: 200, percent: 5 } }), {}, NOW), promptCacheNotice(meta({ promptCache: undefined }), {}, NOW),
    ]).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
  it("follows only the compaction it asked for", () => {
    const busy = meta({ status: "running", lastSummary: "Compacting conversation" });
    expect([promptCacheNotice(busy, { compacted: "u1" }, NOW)?.phase, promptCacheNotice(busy, {}, NOW)]).toEqual(["compacting", undefined]);
  });
});

describe("older tool calls", () => {
  const call = (n: number): PickyToolActivity => ({ toolCallId: `t${n}`, name: "read", status: "succeeded", startedAt: new Date(NOW + n * 60_000).toISOString() });
  const page = (older: number) => ({ items: [call(older + 1), call(older + 2)], older });

  // parity: P08-007
  it("are read back to the start of the turn, and no further", async () => {
    const source = new RecordedSource({});
    source.answer = (_name, args): CommandOutcome => ({ ok: true, value: page((args as { before: number }).before - 2) as never });
    const older = olderTools(source, "one");
    const newest = page(6);
    await older.reach({ start: call(4).startedAt! }, newest);
    expect(allTools(older.items.value, newest).map(({ toolCallId }) => toolCallId)).toEqual(["t3", "t4", "t5", "t6", "t7", "t8"]);
    await older.reach({}, newest);
    expect(older.items.value).toHaveLength(6);
    expect(source.sent.map(({ args }) => (args as { before: number }).before)).toEqual([6, 4, 2]);
    older.forget();
    expect(allTools(older.items.value, newest)).toHaveLength(2);
  });
});
