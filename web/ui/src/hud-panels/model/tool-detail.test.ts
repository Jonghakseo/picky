/** PickyTests/PickyToolHistoryDetailModelTests.swift and PickyToolCallLoadPolicyTests.swift. */
import { describe, expect, it, vi } from "vitest";
import { hasOriginal, isSettled, loadAction, loadNote, PENDING_RETRY_LIMIT, ToolDetail, ToolDetails, type ToolDetailPage, type ToolDetailState } from "./tool-detail";

const answers = (...pages: (ToolDetailPage | Error)[]) => {
  const asked: (string | undefined)[] = [];
  const loader = async (cursor: string | undefined): Promise<ToolDetailPage> => {
    asked.push(cursor);
    const page = pages.shift()!;
    if (page instanceof Error) throw page;
    return page;
  };
  return { asked, loader };
};
const noPause = vi.fn(async () => undefined);
const tool = (toolCallId: string) => ({ toolCallId, name: "bash", status: "succeeded" as const });

describe("reading an original", () => {
  // parity: P08-070, P08-076
  it("shows long results once, after the last page, with the first page's facts", async () => {
    const { asked, loader } = answers({ status: "ready", text: "one ", nextCursor: "c1", details: "{}", structuredResult: "{}", attachmentsOmitted: true }, { status: "ready", text: "two" });
    const detail = new ToolDetail(loader, noPause);
    const seen: [ToolDetailState, string][] = [];
    detail.subscribe(() => seen.push([detail.state, detail.text]));
    await detail.load();
    expect(asked).toEqual([undefined, "c1"]);
    expect(seen).toEqual([["loading", ""], ["ready", "one two"]]);
    expect(detail).toMatchObject({ details: "{}", structuredResult: "{}", attachmentsOmitted: true });
  });

  // parity: P08-071
  it("asks a pending page three times, 250 ms apart", async () => {
    noPause.mockClear();
    const { asked, loader } = answers({ status: "pending" }, { status: "pending" }, { status: "pending" });
    const detail = new ToolDetail(loader, noPause);
    await detail.load();
    expect([detail.state, asked.length, noPause.mock.calls]).toEqual(["pending", 3, [[250], [250]]]);
  });

  // parity: P08-072, P08-074
  it("starts again from the first page after a failure", async () => {
    const { asked, loader } = answers({ status: "ready", text: "a", nextCursor: "old" }, new Error("offline"), { status: "ready", text: "all" });
    const detail = new ToolDetail(loader, noPause);
    await detail.load();
    expect([detail.state, detail.text]).toEqual(["failed", ""]);
    await detail.load();
    expect([asked, detail.state, detail.text]).toEqual([[undefined, "old", undefined], "ready", "all"]);
  });

  // parity: P08-074
  it("ignores the late answer of a read that was cancelled", async () => {
    let answer!: (page: ToolDetailPage) => void;
    const detail = new ToolDetail(() => new Promise((done) => { answer = done; }));
    const reading = detail.load();
    detail.cancel();
    answer({ status: "ready", text: "late" });
    await reading;
    expect([detail.state, detail.text]).toEqual(["idle", ""]);
  });
});

describe("the originals of a Pickle's calls", () => {
  // parity: P08-069
  it("are read once and dropped when the panel closes", async () => {
    const loader = vi.fn(async () => ({ status: "ready" as const, text: "x" }));
    const details = new ToolDetails(loader, "/s.jsonl");
    await details.of("a").result.load();
    const kept = details.of("a").result;
    expect([kept.text, loader.mock.calls]).toEqual(["x", [["a", "result", undefined]]]);
    details.close();
    expect([kept.text, kept.state, details.of("a").result.state]).toEqual(["", "idle", "idle"]);
  });

  // parity: P08-073
  it("close with the session's file, and with a call that left the list", async () => {
    const details = new ToolDetails(async () => ({ status: "ready", text: "x" }), "/s.jsonl");
    const [a, b] = [details.of("a").result, details.of("b").result];
    await Promise.all([a.load(), b.load()]);
    details.update([tool("a")], "/s.jsonl");
    expect([a.text, b.state, b.text]).toEqual(["x", "sourceChanged", ""]);
    details.update([tool("a")], "/fork.jsonl");
    await a.load();
    expect([a.state, details.of("a").result.state]).toEqual(["sourceChanged", "idle"]);
  });

  // parity: P08-075
  it("are unavailable without a session file, and nobody is asked", async () => {
    const loader = vi.fn();
    const detail = new ToolDetails(loader, undefined).of("a").arguments;
    await detail.load();
    expect([detail.state, loader.mock.calls.length]).toEqual(["unavailable", 0]);
  });
});

describe("when the panel reads", () => {
  const at = (state: ToolDetailState, more = {}) => ({ state, isRunning: false, hasOriginal: true, pendingRetries: 0, ...more });

  // parity: P08-052
  it("tries a finished call again until the limit, then settles on the preview", () => {
    expect(loadAction(at("idle"))).toBe("load");
    expect([loadAction(at("pending")), loadNote(at("pending"))]).toEqual(["retryAfterPause", "loading"]);
    const last = at("pending", { pendingRetries: PENDING_RETRY_LIMIT });
    expect([loadAction(last), loadNote(last)]).toEqual(["none", "storedPreviewRetryable"]);
  });

  // parity: P08-053
  it("offers a retry only where one can help", () => {
    expect([loadNote(at("failed")), loadNote(at("unavailable"))]).toEqual(["storedPreviewRetryable", "storedPreviewRetryable"]);
    expect([loadNote(at("unsupported")), loadNote(at("sourceChanged"))]).toEqual(["storedPreview", "storedPreview"]);
  });

  // parity: P08-054, P08-055, P08-056
  it("waits quietly for a running call and never for a composer command", () => {
    expect([loadAction(at("pending", { isRunning: true })), loadNote(at("pending", { isRunning: true }))]).toEqual(["none", "none"]);
    expect([hasOriginal("user-bash-1"), hasOriginal("toolu_1")]).toEqual([false, true]);
    expect([loadAction(at("idle", { hasOriginal: false })), loadNote(at("idle", { hasOriginal: false })), isSettled("idle", false)]).toEqual(["none", "none", true]);
    expect([isSettled("pending", true), isSettled("loading", true), isSettled("ready", true), isSettled("failed", true)]).toEqual([false, false, true, true]);
  });
});
