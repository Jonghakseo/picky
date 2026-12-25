import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { BuiltPrompt } from "./prompt-builder.js";
import type { PickyContextPacket, PickyTodoState } from "./protocol.js";
import type { AgentRuntime, RewindBranchMessage, RewindResult, RewindTarget, RewindUndoRef, RuntimeEvent, RuntimeSessionHandle, RuntimeSteerResult } from "./runtime/types.js";
import { SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";

const context = (text: string): PickyContextPacket => ({
  id: `context-${text}`,
  source: "text",
  capturedAt: "2026-05-01T00:00:00.000Z",
  transcript: text,
  cwd: "/tmp/project",
  screenshots: [],
  inkMarks: [],
  warnings: [],
});

describe("SessionSupervisor rewind", () => {
  it("removes journal messages after the rewound active branch", async () => {
    const runtime = new RewindRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-rewind-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("seed"));
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Initial done" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");

    await supervisor.followUp(session.id, "A");
    runtime.handle!.emit({ type: "assistant_delta", delta: "a" });
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Completed", finalAnswer: "a" });
    await waitUntil(() => (supervisor.get(session.id)?.messages ?? []).some((message) => message.kind === "agent_text" && message.text === "a"));
    await supervisor.followUp(session.id, "B");
    runtime.handle!.emit({ type: "assistant_delta", delta: "b" });
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Completed", finalAnswer: "b" });
    await waitUntil(() => (supervisor.get(session.id)?.messages ?? []).some((message) => message.kind === "agent_text" && message.text === "b"));

    const rewoundEvents: Array<{ editorText?: string; removedIds: string[] }> = [];
    supervisor.on("sessionRewound", (_sessionId, editorText, removedIds) => rewoundEvents.push({ editorText, removedIds }));
    runtime.handle!.rewindBranches.set("entry-b", [{ role: "user", text: "A" }, { role: "assistant", text: "a" }]);
    runtime.handle!.rewindEditorTexts.set("entry-b", "B");

    await supervisor.rewind.rewindToEntry(session.id, "entry-b");

    expect((supervisor.get(session.id)?.messages ?? []).map((message) => [message.kind, message.text])).toEqual([
      ["user_text", "A"],
      ["agent_text", "a"],
    ]);
    expect(rewoundEvents.at(-1)).toMatchObject({ editorText: "B" });
    expect(rewoundEvents.at(-1)?.removedIds).toHaveLength(2);

    runtime.handle!.rewindBranches.set("entry-a", []);
    runtime.handle!.rewindEditorTexts.set("entry-a", "A");
    await supervisor.rewind.rewindToEntry(session.id, "entry-a");

    expect(supervisor.get(session.id)?.messages ?? []).toEqual([]);
    expect(rewoundEvents.at(-1)).toMatchObject({ editorText: "A" });
  });

  it("clears todo state when the rewound active branch has no todo entry", async () => {
    const runtime = new RewindRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-rewind-todo-clear-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("seed"));
    const todoState: PickyTodoState = {
      updatedAt: "2026-07-14T01:00:00.000Z",
      tasks: [{ id: "todo-1", content: "Old branch task", status: "in_progress" }],
    };
    runtime.handle!.emit({ type: "todo_state", todoState });
    await waitUntil(() => supervisor.get(session.id)?.todoState?.updatedAt === todoState.updatedAt);
    runtime.handle!.rewindBranches.set("entry-root", []);
    runtime.handle!.rewindEditorTexts.set("entry-root", "seed");
    runtime.handle!.todoStates.set("entry-root", undefined);
    const todoEvents: Array<PickyTodoState | undefined> = [];
    supervisor.on("todoStateUpdated", (_sessionId, state) => todoEvents.push(state));

    await supervisor.rewind.rewindToEntry(session.id, "entry-root");

    expect(supervisor.get(session.id)?.todoState).toBeUndefined();
    expect(todoEvents).toEqual([undefined]);
  });

  it("reconciles when the Pi branch carries leading entries the journal never recorded", async () => {
    const runtime = new RewindRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-rewind-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("seed"));
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Initial done" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");

    await supervisor.followUp(session.id, "A");
    runtime.handle!.emit({ type: "assistant_delta", delta: "a" });
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Completed", finalAnswer: "a" });
    await waitUntil(() => (supervisor.get(session.id)?.messages ?? []).some((message) => message.kind === "agent_text" && message.text === "a"));
    await supervisor.followUp(session.id, "B");
    runtime.handle!.emit({ type: "assistant_delta", delta: "b" });
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Completed", finalAnswer: "b" });
    await waitUntil(() => (supervisor.get(session.id)?.messages ?? []).some((message) => message.kind === "agent_text" && message.text === "b"));

    const rewoundEvents: Array<{ editorText?: string; removedIds: string[] }> = [];
    supervisor.on("sessionRewound", (_sessionId, editorText, removedIds) => rewoundEvents.push({ editorText, removedIds }));
    // The real Pi branch includes a kickoff/handoff entry the HUD journal never recorded. The
    // reconcile must anchor on the last branch message (assistant "a"), not require a 1:1 match.
    runtime.handle!.rewindBranches.set("entry-b", [
      { role: "user", text: "kickoff-not-in-journal" },
      { role: "user", text: "A" },
      { role: "assistant", text: "a" },
    ]);
    runtime.handle!.rewindEditorTexts.set("entry-b", "B");

    await supervisor.rewind.rewindToEntry(session.id, "entry-b");

    expect((supervisor.get(session.id)?.messages ?? []).map((message) => [message.kind, message.text])).toEqual([
      ["user_text", "A"],
      ["agent_text", "a"],
    ]);
    expect(rewoundEvents.at(-1)).toMatchObject({ editorText: "B" });
    expect(rewoundEvents.at(-1)?.removedIds).toHaveLength(2);
  });

  describe("undo", () => {
    async function twoTurns() {
      const runtime = new RewindRuntime();
      const dir = await mkdtemp(join(tmpdir(), "picky-agentd-rewind-undo-"));
      const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
      await supervisor.load();
      const session = await supervisor.create(context("seed"));
      runtime.handle!.emit({ type: "status", status: "completed", summary: "Initial done" });
      await waitUntil(() => supervisor.get(session.id)?.status === "completed");
      for (const [question, answer] of [["A", "a"], ["B", "b"]] as const) {
        await supervisor.followUp(session.id, question);
        runtime.handle!.emit({ type: "assistant_delta", delta: answer });
        runtime.handle!.emit({ type: "status", status: "completed", summary: "Completed", finalAnswer: answer });
        await waitUntil(() => (supervisor.get(session.id)?.messages ?? []).some((message) => message.kind === "agent_text" && message.text === answer));
      }
      const journal = () => (supervisor.get(session.id)?.messages ?? []).map((message) => [message.kind, message.text]);
      return { runtime, supervisor, session, journal };
    }

    const rewoundEvents = (supervisor: SessionSupervisor) => {
      const events: Array<{ editorText?: string; removedMessageCount?: number; undoAvailable?: boolean }> = [];
      supervisor.on("sessionRewound", (_id, editorText, _removed, outcome) => events.push({ editorText, ...outcome }));
      return events;
    };

    // parity: P23-076
    it("puts the removed messages back, in order and with their ids, and reports the undo", async () => {
      const { runtime, supervisor, session, journal } = await twoTurns();
      const before = (supervisor.get(session.id)?.messages ?? []).map((message) => message.id);
      const events = rewoundEvents(supervisor);
      const undone: string[][] = [];
      supervisor.on("sessionRewindUndone", (_id, restoredIds) => undone.push(restoredIds));
      runtime.handle!.rewindBranches.set("entry-b", [{ role: "user", text: "A" }, { role: "assistant", text: "a" }]);
      runtime.handle!.rewindEditorTexts.set("entry-b", "B");
      runtime.handle!.undoRefs.set("entry-b", { markerEntryId: "marker-1", previousLeafId: "leaf-b" });
      runtime.handle!.rewindTargets = [
        { entryId: "entry-a", role: "user", preview: "A", imageCount: 0, status: "normal", selectable: true, previewKind: "text" },
        { entryId: "entry-a-reply", role: "assistant", preview: "a", imageCount: 0, status: "normal", selectable: true, previewKind: "text" },
        { entryId: "entry-b", role: "user", preview: "B", imageCount: 0, status: "normal", selectable: true, previewKind: "text" },
        { entryId: "entry-b-reply", role: "assistant", preview: "b", imageCount: 0, status: "normal", selectable: false, previewKind: "text" },
      ];

      await supervisor.rewind.rewindToEntry(session.id, "entry-b");
      expect(journal()).toEqual([["user_text", "A"], ["agent_text", "a"]]);
      expect(events.at(-1)).toMatchObject({ editorText: "B", removedMessageCount: 1, undoAvailable: true });

      runtime.handle!.branchAfterUndo = [{ role: "user", text: "A" }, { role: "assistant", text: "a" }, { role: "user", text: "B" }, { role: "assistant", text: "b" }];
      await supervisor.rewind.undo(session.id);

      expect((supervisor.get(session.id)?.messages ?? []).map((message) => message.id)).toEqual(before);
      expect(journal()).toEqual([["user_text", "A"], ["agent_text", "a"], ["user_text", "B"], ["agent_text", "b"]]);
      expect(runtime.handle!.undoneRefs).toEqual([{ markerEntryId: "marker-1", previousLeafId: "leaf-b" }]);
      expect(undone).toHaveLength(1);
      expect(undone[0]).toHaveLength(2);
      await expect(supervisor.rewind.undo(session.id)).rejects.toThrow("no rewind to undo");
    });

    it("refuses an undo after the user sent something else", async () => {
      const { runtime, supervisor, session } = await twoTurns();
      runtime.handle!.rewindBranches.set("entry-b", [{ role: "user", text: "A" }, { role: "assistant", text: "a" }]);
      runtime.handle!.undoRefs.set("entry-b", { markerEntryId: "marker-1", previousLeafId: "leaf-b" });
      await supervisor.rewind.rewindToEntry(session.id, "entry-b");

      await supervisor.followUp(session.id, "C");
      runtime.handle!.emit({ type: "input_delivery", role: "user", text: "C", originatedBy: "user" });
      await waitUntil(() => (supervisor.get(session.id)?.messages ?? []).some((message) => message.text === "C"));

      await expect(supervisor.rewind.undo(session.id)).rejects.toThrow("can no longer be undone");
      expect(runtime.handle!.undoneRefs).toEqual([]);
    });

    it("offers no undo when the runtime recorded no marker, and counts only messages the user sent", async () => {
      const { runtime, supervisor, session } = await twoTurns();
      const events = rewoundEvents(supervisor);
      runtime.handle!.rewindBranches.set("entry-b", [{ role: "user", text: "A" }, { role: "assistant", text: "a" }]);

      await supervisor.rewind.rewindToEntry(session.id, "entry-b");

      expect(events.at(-1)).toMatchObject({ undoAvailable: false, removedMessageCount: 1 });
      await expect(supervisor.rewind.undo(session.id)).rejects.toThrow("no rewind to undo");
    });

    it("reports no removal and registers no undo when the journal lost nothing", async () => {
      const { runtime, supervisor, session, journal } = await twoTurns();
      const events = rewoundEvents(supervisor);
      const before = journal();
      // Last branch message has no journal counterpart, so nothing is removed from the journal.
      runtime.handle!.rewindBranches.set("entry-b", [{ role: "user", text: "A" }, { role: "assistant", text: "never journaled" }]);
      runtime.handle!.undoRefs.set("entry-b", { markerEntryId: "marker-1", previousLeafId: "leaf-b" });
      runtime.handle!.rewindTargets = [
        { entryId: "entry-a", role: "user", preview: "A", imageCount: 0, status: "normal", selectable: true, previewKind: "text" },
        { entryId: "entry-b", role: "user", preview: "B", imageCount: 0, status: "normal", selectable: true, previewKind: "text" },
        { entryId: "entry-b-reply", role: "assistant", preview: "b", imageCount: 0, status: "normal", selectable: false, previewKind: "text" },
      ];

      await supervisor.rewind.rewindToEntry(session.id, "entry-b");

      expect(journal()).toEqual(before);
      expect(events.at(-1)).toMatchObject({ undoAvailable: false, removedMessageCount: 0 });
      await expect(supervisor.rewind.undo(session.id)).rejects.toThrow("no rewind to undo");
    });

    it("clears the journal from the first user message when only a kickoff entry stays in the branch", async () => {
      const { runtime, supervisor, session, journal } = await twoTurns();
      const events = rewoundEvents(supervisor);
      runtime.handle!.rewindBranches.set("entry-a", [{ role: "user", text: "kickoff-not-in-journal" }]);
      runtime.handle!.undoRefs.set("entry-a", { markerEntryId: "marker-1", previousLeafId: "leaf-b" });
      runtime.handle!.rewindTargets = [
        { entryId: "entry-a", role: "user", preview: "A", imageCount: 0, status: "normal", selectable: true, previewKind: "text" },
        { entryId: "entry-a-reply", role: "assistant", preview: "a", imageCount: 0, status: "normal", selectable: true, previewKind: "text" },
        { entryId: "entry-b", role: "user", preview: "B", imageCount: 0, status: "normal", selectable: true, previewKind: "text" },
        { entryId: "entry-b-reply", role: "assistant", preview: "b", imageCount: 0, status: "normal", selectable: false, previewKind: "text" },
      ];

      await supervisor.rewind.rewindToEntry(session.id, "entry-a");

      expect(journal().filter(([kind]) => kind === "user_text" || kind === "agent_text")).toEqual([]);
      expect(events.at(-1)).toMatchObject({ undoAvailable: true, removedMessageCount: 2 });
    });

    it("refuses to rewind to the newest answer", async () => {
      const { runtime, supervisor, session, journal } = await twoTurns();
      runtime.handle!.rewindTargets = [{ entryId: "entry-b-reply", role: "assistant", preview: "b", imageCount: 0, status: "normal", selectable: false, previewKind: "text" }];
      const before = journal();

      await expect(supervisor.rewind.rewindToEntry(session.id, "entry-b-reply")).rejects.toThrow("nothing after");
      expect(runtime.handle!.rewoundEntryIds).toEqual([]);
      expect(journal()).toEqual(before);
    });
  });
});

class RewindRuntime implements AgentRuntime {
  handle?: RewindHandle;

  async create(_prompt: BuiltPrompt, options: { sessionId?: string }): Promise<RuntimeSessionHandle> {
    this.handle = new RewindHandle(options.sessionId ?? "rewind-session");
    return this.handle;
  }
}

class RewindHandle implements RuntimeSessionHandle {
  private listeners = new Set<(event: RuntimeEvent) => void>();
  rewindTargets: RewindTarget[] = [];
  rewindBranches = new Map<string, RewindBranchMessage[]>();
  rewindEditorTexts = new Map<string, string>();
  todoStates = new Map<string, PickyTodoState | undefined>();
  rewoundEntryIds: string[] = [];
  undoneRefs: RewindUndoRef[] = [];
  undoRefs = new Map<string, RewindUndoRef>();
  branchAfterUndo: RewindBranchMessage[] | undefined;
  steeringMode = "one-at-a-time" as const;
  followUpMode = "one-at-a-time" as const;
  isStreaming = false;

  constructor(readonly id: string) {}

  async followUp(_prompt: BuiltPrompt): Promise<void> {}
  async steer(_prompt: BuiltPrompt): Promise<RuntimeSteerResult> { return { handledSynchronously: false }; }
  async abort(): Promise<void> {}
  clearQueue(): { steering: string[]; followUp: string[] } { return { steering: [], followUp: [] }; }
  getSteeringMessages(): readonly string[] { return []; }
  getFollowUpMessages(): readonly string[] { return []; }
  listRewindTargets(): RewindTarget[] { return this.rewindTargets; }
  async rewindToEntry(entryId: string): Promise<RewindResult> {
    this.rewoundEntryIds.push(entryId);
    const undo = this.undoRefs.get(entryId);
    return { editorText: this.rewindEditorTexts.get(entryId), cancelled: false, ...(undo ? { undo } : {}) };
  }
  async undoRewind(undo: RewindUndoRef): Promise<RewindResult> {
    this.undoneRefs.push(undo);
    this.rewoundEntryIds.push("undone");
    return { cancelled: false };
  }
  getActiveBranchTranscript(): RewindBranchMessage[] {
    const entryId = this.rewoundEntryIds.at(-1);
    if (entryId === "undone") return this.branchAfterUndo ?? [];
    return entryId ? (this.rewindBranches.get(entryId) ?? []) : [];
  }
  getTodoStateResolution() {
    const entryId = this.rewoundEntryIds.at(-1);
    return { resolved: true, ...(entryId && this.todoStates.get(entryId) ? { todoState: this.todoStates.get(entryId) } : {}) };
  }
  subscribe(listener: (event: RuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(event: RuntimeEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 1_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
