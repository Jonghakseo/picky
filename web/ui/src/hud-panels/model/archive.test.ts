/** PickyTests/PickyHUDArchiveHoverRevealTests.swift and the rules of Picky/HUD/Archive/. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArchiveQueue, failureText, HoverReveal, type ArchiveMode, type ArchiveResult, type AsyncOutcome } from "./archive";

function queue(...results: ArchiveResult[]) {
  const asked: [string, ArchiveMode | undefined][] = [];
  const archived: string[] = [];
  const made = new ArchiveQueue(async (id, mode) => { asked.push([id, mode]); return results.shift() ?? { ok: true }; }, (id) => archived.push(id));
  return { queue: made, asked, archived };
}
const settle = () => new Promise((done) => setTimeout(done, 0));

describe("archiving", () => {
  // parity: P08-215
  it("asks one question at a time and a Pickle only once", async () => {
    const { queue: line, asked, archived } = queue({ ok: false, kind: "choiceRequired" });
    line.request("a");
    line.request("a");
    line.request("b");
    await settle();
    expect([line.choice, asked, archived]).toEqual(["a", [["a", undefined]], []]);
    await line.choose("stopThenArchive");
    await settle();
    expect([line.choice, asked.slice(1), archived]).toEqual([undefined, [["a", "stopThenArchive"], ["b", undefined]], ["a", "b"]]);
  });

  // parity: P08-214
  it("does nothing when the choice is cancelled, and can be asked again", async () => {
    const { queue: line, asked, archived } = queue({ ok: false, kind: "choiceRequired" });
    line.request("a");
    await settle();
    line.cancelChoice();
    line.request("a");
    await settle();
    expect([asked.length, archived]).toEqual([2, ["a"]]);
  });

  // parity: P08-216
  it("holds the next one while an error is on screen", async () => {
    const { queue: line, archived } = queue({ ok: false, kind: "outcome", outcome: "stale", reason: " Unknown owner " });
    line.request("a");
    line.request("b");
    await settle();
    expect([line.error, archived]).toEqual([{ title: "hud.asyncTasks.archiveError.title", message: "hud.asyncTasks.failure.stale", details: "Unknown owner" }, []]);
    line.dismissError();
    await settle();
    expect([line.error, archived]).toEqual([undefined, ["b"]]);
  });

  it("does not take a second question for an answer after the choice", async () => {
    const { queue: line, archived } = queue({ ok: false, kind: "choiceRequired" }, { ok: false, kind: "choiceRequired" });
    line.request("a");
    await settle();
    await line.choose("continue");
    expect([line.choice, line.error?.message, archived]).toEqual([undefined, "hud.asyncTasks.failure.generic", []]);
  });

  // parity: P08-217, P08-216
  it("suggests archiving without a stop only where that can help", () => {
    const text = (outcome: AsyncOutcome, stoppedFirst: boolean) => failureText({ ok: false, kind: "outcome", outcome }, { kind: "archive", stoppedFirst });
    expect([text("blocked_cleanup", true), text("blocked_cleanup", false), text("unsupported", false)]).toEqual(["hud.asyncTasks.archiveError.cleanup", "hud.asyncTasks.failure.generic", "hud.asyncTasks.archiveError.coverage"]);
    const stop = (outcome: AsyncOutcome) => failureText({ ok: false, kind: "outcome", outcome }, { kind: "stop" });
    expect([stop("blocked_cleanup"), stop("unsupported"), stop("rejected"), stop("blocked_delivery")]).toEqual(["hud.asyncTasks.failure.cleanup", "hud.asyncTasks.failure.unsupported", "hud.asyncTasks.failure.rejected", "hud.asyncTasks.failure.delivery"]);
    expect(failureText({ ok: false, kind: "pending" }, { kind: "stop" })).toBe("hud.asyncTasks.failure.pending");
  });
});

describe("the archive button on a dock row", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  // parity: P08-209
  it("shows after the pointer rested a second, and leaves with it", () => {
    const seen: boolean[] = [];
    const reveal = new HoverReveal((isRevealed) => seen.push(isRevealed));
    reveal.setHovering(true);
    vi.advanceTimersByTime(999);
    reveal.setHovering(false);
    vi.advanceTimersByTime(5_000);
    expect(seen).toEqual([]);
    reveal.setHovering(true);
    vi.advanceTimersByTime(600);
    reveal.setHovering(true);
    vi.advanceTimersByTime(400);
    expect(seen).toEqual([true]);
    reveal.setHovering(false);
    expect(seen).toEqual([true, false]);
  });
});
