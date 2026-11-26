import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MockRuntime, MockRuntimeSession } from "./mock-runtime.js";
import type { RuntimeEvent } from "./types.js";

describe("MockRuntimeSession queue foundation", () => {
  it("rewinds its in-memory branch, hands back the text of a picked user message, and keeps a picked answer", async () => {
    const session = new MockRuntimeSession("mock-rewind-test");
    const first = session.appendMockTurn("A", "a");
    const second = session.appendMockTurn("B", "b");

    expect(session.listRewindTargets().map((target) => [target.entryId, target.role, target.preview, target.selectable])).toEqual([
      [first.userEntryId, "user", "A", true],
      [first.assistantEntryId, "assistant", "a", true],
      [second.userEntryId, "user", "B", true],
      [second.assistantEntryId, "assistant", "b", false],
    ]);

    await expect(session.rewindToEntry(second.userEntryId)).resolves.toMatchObject({ editorText: "B", cancelled: false });
    expect(session.getActiveBranchTranscript()).toEqual([
      { role: "user", text: "A" },
      { role: "assistant", text: "a" },
    ]);

    const toEmpty = await session.rewindToEntry(first.userEntryId);
    expect(toEmpty).toMatchObject({ editorText: "A", cancelled: false });
    expect(session.getActiveBranchTranscript()).toEqual([]);
    await session.undoRewind(toEmpty.undo!);
    expect(session.getActiveBranchTranscript().map((message) => message.text)).toEqual(["A", "a"]);
  });

  it("keeps the conversation up to a picked answer without touching the input box", async () => {
    const session = new MockRuntimeSession("mock-rewind-answer");
    const first = session.appendMockTurn("A", "a");
    session.appendMockTurn("B", "b");

    const result = await session.rewindToEntry(first.assistantEntryId);

    expect(result.editorText).toBeUndefined();
    expect(session.getActiveBranchTranscript().map((message) => message.text)).toEqual(["A", "a"]);
    await session.undoRewind(result.undo!);
    expect(session.getActiveBranchTranscript().map((message) => message.text)).toEqual(["A", "a", "B", "b"]);
  });

  it("refuses an undo after new input", async () => {
    const session = new MockRuntimeSession("mock-rewind-stale");
    const first = session.appendMockTurn("A", "a");
    session.appendMockTurn("B", "b");
    const result = await session.rewindToEntry(first.assistantEntryId);
    session.appendMockTurn("C", "c");

    await expect(session.undoRewind(result.undo!)).rejects.toThrow("can no longer be undone");
  });

  it("supports exact runtime picker selections and reports effective options", async () => {
    const session = new MockRuntimeSession("mock-runtime-picker");

    await expect(session.listRuntimeOptions()).resolves.toMatchObject({
      models: [
        { provider: "mock", modelId: "gpt-5.5", pattern: "mock/gpt-5.5" },
        { provider: "mock", modelId: "opus-4-7", pattern: "mock/opus-4-7" },
      ],
      thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
      currentModel: { provider: "mock", modelId: "gpt-5.5" },
    });

    await expect(session.setExactModel("mock", "opus-4-7")).resolves.toEqual({
      model: "mock/opus-4-7",
      thinkingLevel: "medium",
    });
    session.setThinkingLevel("max");
    expect(session.getAssistantRunMetadata()).toEqual({ model: "mock/opus-4-7", thinkingLevel: "max" });
    await expect(session.setExactModel("other", "opus-4-7")).rejects.toThrow("Model is not available in this session");
  });

  it("reflects a global exact scope in existing sessions and cycles into it", async () => {
    const runtime = new MockRuntime();
    const handle = await runtime.prewarm!();
    const initial = await handle.listRuntimeOptions!();

    await runtime.setGlobalModelScope!({
      mode: "exact",
      patterns: ["mock/opus-4-7"],
      expectedRevision: initial.globalScope!.revision!,
    });

    await expect(handle.listRuntimeOptions!()).resolves.toMatchObject({
      models: [{ pattern: "mock/opus-4-7" }],
      globalScope: { mode: "exact", patterns: ["mock/opus-4-7"] },
    });
    await expect(handle.cycleModel!("forward")).resolves.toEqual({
      model: "mock/opus-4-7",
      thinkingLevel: "medium",
    });
  });

  it("mirrors queue state and drains it via clearQueue", async () => {
    const session = new MockRuntimeSession("mock-test");

    expect(session.steeringMode).toBe("one-at-a-time");
    expect(session.followUpMode).toBe("one-at-a-time");
    expect(session.getSteeringMessages()).toEqual([]);
    expect(session.getFollowUpMessages()).toEqual([]);

    await session.steer({ text: "review logs", imagePaths: [] });
    await session.followUp({ text: "summarize later", imagePaths: [] });

    expect(session.getSteeringMessages()).toEqual(["review logs"]);
    expect(session.getFollowUpMessages()).toEqual(["summarize later"]);
    expect(session.clearQueue()).toEqual({ steering: ["review logs"], followUp: ["summarize later"] });
    expect(session.getSteeringMessages()).toEqual([]);
    expect(session.getFollowUpMessages()).toEqual([]);
  });
});

describe("MockRuntime resume, as Pi opens a saved session", () => {
  it("hands back a handle for an existing folder and Pi session file, and refuses a Pi session file that is gone", async () => {
    const root = mkdtempSync(join(tmpdir(), "picky-mock-resume-"));
    try {
      const file = join(root, "pi-session.jsonl");
      writeFileSync(file, "");
      const runtime = new MockRuntime({ resumeSessions: true });

      await expect(runtime.resume!(file, { cwd: root })).resolves.toBeDefined();
      await expect(runtime.resume!(join(root, "never-written.jsonl"), { cwd: root })).rejects.toThrow("never-written.jsonl");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("MockRuntimeSession scripted question", () => {
  it("asks a confirm for an input with the marker, waits, and ends the turn with the value it was answered", async () => {
    const session = new MockRuntimeSession("mock-ask");
    session.pickySessionId = "p-1";
    const events: RuntimeEvent[] = [];
    session.subscribe((event) => events.push(event));

    await session.followUp({ text: "check this [mock:ask]", imagePaths: [] });
    await vi.waitFor(() => expect(events.some((event) => event.type === "extension_ui")).toBe(true));
    const asked = events.find((event) => event.type === "extension_ui");
    expect(asked).toMatchObject({ waitsForInput: true, request: { sessionId: "p-1", method: "confirm" } });
    expect(session.getFollowUpMessages()).toEqual([]);
    expect(events.some((event) => event.type === "status" && event.status === "completed")).toBe(false);
    const requestId = String(asked?.type === "extension_ui" ? asked.request.id : "");

    await expect(session.answerExtensionUi("someone-else", { confirmed: true })).rejects.toThrow("Unknown extension UI request");
    await session.answerExtensionUi(requestId, { confirmed: true });
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "status", status: "completed" }));
    expect(events.at(-2)).toEqual({ type: "assistant_delta", delta: 'Mock answer: {"confirmed":true}' });
  });
});
