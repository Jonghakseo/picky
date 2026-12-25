/** Memories and their cleanup (`PickyHubMemoryTests`, `PickyHubMemoryDreamingTests`). */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { setLocale, t } from "../../i18n";
import { momentText } from "../plugins/shared/text";
import { DONE } from "../plugins/shared/result";
import { canSaveRule, changeReason, changeSummary, cleanupLine, isApplicable, isRuleTooLong, lockToOffer, ruleMeta, rulesLine, showsLine, unusedFacts, type AppliedBatch, type CleanupChange, type CleanupState } from "./model/cleanup";
import { canSaveDraft, draftScopes, lockSummary, memoryGroups, memoryPath, newDraft, scopeOptions, usageLine, validFilter, type MemoryEntry, type MemorySnapshot } from "./model/presentation";
import { createMemory, memoryFailureText } from "./model/store";

beforeAll(() => {
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});

const entry = (memoryId: string, part: Partial<MemoryEntry> = {}): MemoryEntry => ({ memoryId, scope: "user", projectId: null, topic: "general", title: memoryId, content: "", tier: "profile", ...part });
const inProject = (memoryId: string, projectId: string, part: Partial<MemoryEntry> = {}) => entry(memoryId, { scope: "project", projectId, ...part });
const snapshot = (entries: MemoryEntry[], part: Partial<MemorySnapshot> = {}): MemorySnapshot => ({ baseDir: "/h/.pi/memory", entries, projects: [{ projectId: "p10", displayName: "app 10" }, { projectId: "p9", displayName: "app 9" }], readErrors: [], ...part });
const flush = async (): Promise<void> => { for (let turn = 0; turn < 20; turn += 1) await Promise.resolve(); };
const NOV_9 = "2026-11-09T09:00:00.000Z";

describe("the list", () => {
  const all = snapshot([inProject("c", "p10"), entry("note", { tier: "note", content: "Use SHORT titles", topic: "git" }), entry("core"), entry("log", { tier: "log" }), entry("core2"), inProject("d", "p9")]);
  const ids = (part: object = {}) => memoryGroups(all, { query: "", scope: "all", ...part }).map(({ id, entries }) => [id, entries.map(({ memoryId }) => memoryId)]);

  // parity: P09-187
  it("has the shared ones first, then projects by name, and by importance inside", () => {
    expect(ids()).toEqual([["user", ["core", "core2", "log", "note"]], ["project:p9", ["d"]], ["project:p10", ["c"]]]);
  });

  // parity: P09-188
  it("finds every word, in the title, the text or the topic", () => {
    expect([ids({ query: " short  GIT " }), ids({ query: "short missing" })]).toEqual([[["user", ["note"]]], []]);
  });

  // parity: P09-189
  it("filters by scope and importance, counts each, and forgets a project that is gone", () => {
    expect([ids({ scope: "project:p9" }), ids({ tier: "log" })]).toEqual([[["project:p9", ["d"]]], [["user", ["log"]]]]);
    expect(scopeOptions(all).map(({ title }) => title)).toEqual(["All scopes (6)", "Shared (4)", "app 10 (1)", "app 9 (1)"]);
    expect([validFilter({ query: "x", scope: "project:gone" }, all).scope, validFilter({ query: "x", scope: "project:p9" }, all).scope]).toEqual(["all", "project:p9"]);
  });

  // parity: P09-195
  it("says what is known about a memory's use", () => {
    const usage = (part: object) => usageLine(entry("a", { usage: { savedAt: null, savedAtApprox: false, lastRecalledAt: null, recallCount: 0, trackedSince: null, lastIndexedAt: null, indexedSessionCount: 0, indexedSinceUseCount: 0, usedAfterIndexCount: 0, keptAt: null, ...part } }));
    const savedAt = "2026-11-01T09:00:00.000Z";
    expect([usage({ savedAt, recallCount: 3, lastRecalledAt: NOV_9 }), usage({ savedAt, savedAtApprox: true, trackedSince: NOV_9 }), usage({}), usageLine(entry("a"))]).toEqual(["Saved Nov 1, 2026 \u00b7 Reads: 3, last Nov 9, 2026", "Saved Nov 1, 2026 or earlier \u00b7 Not read since Nov 9, 2026", undefined, undefined]);
  });

  // parity: P09-190, P09-194
  it("names the locks that are on and the file it is in", () => {
    expect([lockSummary(entry("a", { locks: { move: true, edit: false, delete: true } })), lockSummary(entry("a"))]).toEqual(["Don't move \u00b7 Don't delete", undefined]);
    expect([memoryPath(inProject("a", "p9", { topic: "git" }), "/h/.pi/memory", "/h"), memoryPath(entry("a"), "/x")]).toEqual(["~/.pi/memory/projects/p9/git.md", "/x/user/general.md"]);
  });

  // parity: P09-197
  it("starts a new one in the filtered project, as Core, under general", () => {
    expect([newDraft({ query: "", scope: "project:p9" }), newDraft({ query: "", scope: "user" })]).toEqual([{ scope: "project", projectId: "p9", topic: "general", title: "", content: "", tier: "profile" }, expect.objectContaining({ scope: "user", projectId: null })]);
    expect([canSaveDraft({ ...newDraft({ query: "", scope: "all" }), title: "a", content: " " }), canSaveDraft({ ...newDraft({ query: "", scope: "all" }), title: "a", content: "b" })]).toEqual([false, true]);
    expect(draftScopes(all.projects, { ...newDraft({ query: "", scope: "project:gone" }) }).at(-1)).toEqual({ value: "gone", title: "Only gone" });
  });
});

const change = (part: Partial<CleanupChange> = {}): CleanupChange => ({ id: "c", kind: "delete", principle: "stale", title: "c", reason: "", evidence: "", removes: [entry("a")], adds: [], stale: false, ...part });
const batch = (part: Partial<AppliedBatch> = {}): AppliedBatch => ({ backupId: "b", appliedAt: NOV_9, changeCount: 2, source: "review", ...part });
const run = (outcome: string, finishedAt = NOV_9, part: object = {}): any => ({ finishedAt, outcome, sessionsReviewed: 0, memoriesReviewed: 0, autoAppliedCount: 0, proposedCount: 0, lockedOutCount: 0, errorMessage: null, ...part });
const cleanup = (part: Partial<CleanupState> = {}): CleanupState => ({ available: true, enabled: true, running: null, lastRun: null, proposal: null, undo: null, pendingCompactions: 0, paused: false, lastUndo: null, rules: [], ...part });
const proposal = (...changes: CleanupChange[]) => ({ id: "p", createdAt: NOV_9, sessionsReviewed: 1, memoriesReviewed: 1, changes });

describe("cleanup's line", () => {
  const line = (part: Partial<CleanupState>) => { const { kind, action, offersUndo } = cleanupLine(cleanup(part)); return [kind, action, offersUndo]; };
  const [before, after] = ["2026-11-08T09:00:00.000Z", "2026-11-10T09:00:00.000Z"];

  // parity: P09-201
  it("tells the latest thing that happened", () => {
    expect([
      line({}), line({ running: { startedAt: NOV_9, sessionCount: 0 }, proposal: proposal(change()) }), line({ proposal: proposal(change()), undo: batch() }), line({ undo: batch(), lastRun: run("autoApplied", after) }), line({ undo: batch(), lastRun: run("noChanges", after) }), line({ undo: batch(), lastRun: run("noChanges", before) }),
      line({ lastUndo: { at: after, restored: 1, skipped: 0 }, lastRun: run("proposed") }), line({ lastUndo: { at: before, restored: 1, skipped: 0 }, lastRun: run("failed") }), line({ lastRun: run("failed", after), undo: batch() }),
    ]).toEqual([["neverRun", "run", false], ["running", "stop", false], ["pending", "review", false], ["applied", "run", true], ["lastRun", "run", true], ["applied", "run", true], ["undone", "run", false], ["failed", "retry", false], ["failed", "retry", true]]);
    expect(cleanupLine(cleanup({ lastRun: run("failed", NOV_9, { errorMessage: "No model." }) })).text).toBe(t("hub.memory.dreaming.status.failed", momentText(NOV_9), "No model."));
    expect(cleanupLine(cleanup({ lastRun: run("cancelled") })).text).toMatch(/Stopped$/);
    expect([showsLine(cleanup({ enabled: false })), showsLine(cleanup({ enabled: false, undo: batch() }))]).toEqual([false, true]);
  });

  // parity: P09-202
  it("counts what waits, and says when it gave up", () => {
    expect([1, 3].map((pendingCompactions) => cleanupLine(cleanup({ pendingCompactions })).detail)).toEqual(["1 conversation waiting for the next cleanup", "3 conversations waiting for the next cleanup"]);
    expect(cleanupLine(cleanup({ lastRun: run("failed"), undo: batch({ appliedAt: before }), paused: true }))).toMatchObject({ detail: t("hub.memory.dreaming.status.paused"), offersUndo: false });
  });

  // parity: P09-212
  it("says how many memories an undo left as they were", () => {
    expect([0, 2].map((skipped) => cleanupLine(cleanup({ lastUndo: { at: NOV_9, restored: 1, skipped } })).text)).toEqual(["Cleanup undone", expect.stringContaining("2 memories")]);
  });

  // parity: P09-204
  it("sums suggestions up in a fixed order", () => {
    expect(changeSummary([change({ kind: "add" }), change({ kind: "merge" }), change({ kind: "update" }), change({ kind: "merge" }), change({ kind: "sort" as any })])).toBe("Merge 2 \u00b7 Rewrite 2 \u00b7 New 1");
  });

  // parity: P09-213
  it("counts rules, locked memories and what the locks ruled out", () => {
    const rule = { id: "r", text: "x", createdAt: NOV_9, origin: null };
    expect(rulesLine(cleanup(), 0)).toEqual({ hasRules: false, text: "Cleanup rules", detail: t("hub.memory.dreaming.rules.hint") });
    expect(rulesLine(cleanup({ rules: [rule], lastRun: run("noChanges", NOV_9, { lockedOutCount: 2 }) }), 1)).toEqual({ hasRules: true, text: "1 cleanup rule", detail: "1 locked memory \u00b7 Last cleanup: locks ruled out 2 suggestions" });
    expect(rulesLine(cleanup({ rules: [rule] }), 0).detail).toBeUndefined();
  });

  // parity: P09-214, P09-215
  it("dates a rule, names its suggestion, and holds it to 500 characters", () => {
    expect([ruleMeta({ id: "r", text: "x", createdAt: NOV_9, origin: "Old rule" }), ruleMeta({ id: "r", text: "x", createdAt: NOV_9, origin: null })]).toEqual([`${momentText(NOV_9)} \u00b7 Feedback on \u201cOld rule\u201d`, `${momentText(NOV_9)} \u00b7 Written here`]);
    expect([canSaveRule(" "), canSaveRule(` ${"x".repeat(500)} `), canSaveRule("x".repeat(501)), isRuleTooLong("x".repeat(501))]).toEqual([false, true, false, true]);
    expect(readFileSync(path.join(process.cwd(), "src/features/memory-dreaming/principles.ts"), "utf8")).toContain("MAX_CLEANUP_RULE_CHARS = 500");
  });

  // parity: P09-207
  it("adds the measured facts to a deletion for lack of use", () => {
    const removes = [entry("a", { cleanup: { reason: "unused", idleDays: 40, indexedSessions: 12 } })];
    expect([unusedFacts(change({ principle: "unused", removes })), unusedFacts(change({ removes })), unusedFacts(change({ principle: "unused", removes, stale: true }))]).toEqual(["Its title was listed in 12 conversations over 40 days, and none read it.", undefined, undefined]);
  });

  // parity: P09-206, P09-208, P23-205, P23-206
  it("offers the lock that would have stopped a suggestion, and none can be chosen once stale or locked", () => {
    expect((["merge", "update", "move", "delete", "add", "redact"] as const).map((kind) => lockToOffer(change({ kind })))).toEqual(["edit", "edit", "move", "delete", undefined, undefined]);
    expect([change(), change({ stale: true }), change({ locked: "move" })].map(isApplicable)).toEqual([true, false, false]);
    expect(changeReason(change({ kind: "redact" }))).toBe(t("hub.memory.dreaming.redact.reason"));
  });
});

describe("the model", () => {
  const world = () => {
    let state = cleanup();
    const answer = vi.fn(async (): Promise<any> => ({ ok: true, value: state }));
    const port = {
      list: vi.fn(async (): Promise<any> => ({ ok: true, value: snapshot([entry("a", { locks: { move: true, edit: false, delete: false } }), entry("b")]) })), save: vi.fn(async (): Promise<any> => DONE), remove: vi.fn(async (): Promise<any> => DONE), setLocks: vi.fn(async (): Promise<any> => DONE),
      cleanup: Object.fromEntries(["read", "setEnabled", "run", "cancel", "apply", "discard", "undo", "addRule", "updateRule", "removeRule"].map((name) => [name, vi.fn(answer)])) as any,
    };
    return { port, model: createMemory(port), setState: (part: Partial<CleanupState>) => { state = cleanup(part); return state; } };
  };

  // parity: P09-186
  it("reads the list on every visit", async () => {
    const { model, port } = world();
    model.open();
    await flush();
    model.open();
    await flush();
    expect([port.list.mock.calls.length, port.cleanup.read.mock.calls.length]).toEqual([2, 2]);
  });

  // parity: P09-198, P22-242
  it("words each refusal, and reads the list again when the memory was changed elsewhere", async () => {
    const { model, port } = world();
    const save = async (failure: object) => { port.save.mockResolvedValue({ ok: false, failure }); return model.save(newDraft({ query: "", scope: "all" })); };
    const rejected = (code?: string) => ({ kind: "rejected", code, detail: "Disk full." });
    expect([await save(rejected("duplicateTitle")), await save(rejected("busy")), await save(rejected("invalid")), await save({ kind: "disconnected" }), await save(rejected())]).toEqual([t("hub.memory.error.duplicateTitle"), t("hub.memory.error.busy"), t("hub.memory.error.invalid"), t("hub.plugins.error.disconnected"), "Disk full."]);
    expect(port.list).not.toHaveBeenCalled();
    expect(await save(rejected("notFound"))).toBe(t("hub.memory.error.notFound"));
    expect(port.list).toHaveBeenCalledTimes(1);
    const remove = async (code: string) => { port.remove.mockResolvedValue({ ok: false, failure: rejected(code) }); await model.remove(entry("a")); return model.state.value.feedback; };
    expect([await remove("notFound"), await remove("busy"), await remove("invalid")]).toEqual([t("hub.memory.error.notFound"), t("hub.memory.error.busy"), t("hub.memory.error.invalid")].map((words) => ({ text: t("hub.memory.error.delete", words), isError: true })));
    expect(memoryFailureText({ kind: "timedOut" })).toBe(t("hub.memory.error.timedOut"));
  });

  // parity: P09-199
  it("says what became of a memory", async () => {
    const { model } = world();
    const texts: (string | undefined)[] = [];
    await model.save({ ...newDraft({ query: "", scope: "all" }), title: " New " });
    texts.push(model.state.value.feedback?.text);
    await model.save({ ...newDraft({ query: "", scope: "all" }), title: "Old" }, entry("a"));
    texts.push(model.state.value.feedback?.text);
    await model.remove(entry("a"));
    texts.push(model.state.value.feedback?.text);
    expect(texts).toEqual(["Added \u201cNew\u201d.", "Saved \u201cOld\u201d.", "Deleted \u201ca\u201d."]);
  });

  // parity: P09-196, P09-210
  it("changes one lock and leaves the others, for each memory of a suggestion", async () => {
    const { model, port } = world();
    await model.refresh();
    await model.lockChange(change({ removes: [entry("a"), entry("b")] }), "delete", true);
    expect(port.setLocks.mock.calls).toEqual([["a", { move: true, edit: false, delete: true }], ["b", { move: false, edit: false, delete: true }]]);
    expect(port.cleanup.read).toHaveBeenCalledTimes(1);
    port.setLocks.mockResolvedValue({ ok: false, failure: { kind: "rejected", code: "busy", detail: "" } });
    expect(await model.setLock(entry("a"), "edit", true)).toBe(t("hub.memory.error.busy"));
  });

  // parity: P09-203
  it("follows the daemon, and reads the memories again when a cleanup changed some by itself", async () => {
    const { model, port } = world();
    model.receiveCleanup(cleanup({ running: { startedAt: NOV_9, sessionCount: 1 } }));
    model.receiveCleanup(cleanup({ undo: batch({ source: "review" }) }));
    expect(port.list).not.toHaveBeenCalled();
    model.receiveCleanup(cleanup({ running: { startedAt: NOV_9, sessionCount: 1 } }));
    model.receiveCleanup(cleanup({ undo: batch({ backupId: "b2", source: "auto" }) }));
    expect(port.list).toHaveBeenCalledTimes(1);
  });

  // parity: P09-211
  it("says how many suggestions could not be applied", async () => {
    const { model, setState } = world();
    setState({ undo: batch({ changeCount: 1 }) });
    expect(await model.apply(proposal(change()), ["1", "2", "3"])).toBe(true);
    expect(model.state.value.cleanupNotice).toEqual({ text: t("hub.memory.dreaming.feedback.notApplied", 2), isError: false });
    setState({ undo: batch({ changeCount: 1 }) });
    await model.apply(proposal(change()), ["1"]);
    expect(model.state.value.cleanupNotice).toBeUndefined();
  });

  // parity: P09-200
  it("keeps the state a refused command came with", async () => {
    const { model, port } = world();
    port.cleanup.run.mockResolvedValue({ ok: false, failure: { kind: "failed", detail: "No model." }, state: cleanup({ paused: true }) });
    const running = model.runCleanup();
    expect(model.state.value.isSending).toBe(true);
    await running;
    expect(model.state.value).toMatchObject({ isSending: false, cleanup: { paused: true }, cleanupNotice: { text: "Couldn't complete the memory cleanup request. No model.", isError: true } });
  });

  // parity: P09-209
  it("gives back the rule that feedback became", async () => {
    const { model, setState } = world();
    model.receiveCleanup(setState({ rules: [{ id: "r1", text: "x", createdAt: NOV_9, origin: null }] }));
    setState({ rules: [{ id: "r1", text: "x", createdAt: NOV_9, origin: null }, { id: "r2", text: "y", createdAt: NOV_9, origin: "c" }] });
    expect((await model.addRule(" y ", "c"))?.id).toBe("r2");
  });
});
