import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryFileStore, type MemoryDraft, type MemoryEntry } from "../memory/memory-store.js";
import type { ArchivedPickle } from "./archive-sources.js";
import type { CompactionRecord } from "./compaction-sources.js";
import { MemoryDreamingService } from "./dreaming-service.js";
import { MemoryDreamingStore } from "./dreaming-store.js";
import type { MemoryDreamingState } from "./schema.js";

const NOW = Date.parse("2026-12-24T03:36:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NO_CHANGES = JSON.stringify({ changes: [] });

let root: string;
let memory: MemoryFileStore;
let now: number;
let compactions: CompactionRecord[];
let pickles: ArchivedPickle[];
let busy: boolean;
let calls: number;
let reply: (prompt: string) => string | Promise<string>;

function service(): MemoryDreamingService {
  return new MemoryDreamingService({
    memory,
    store: new MemoryDreamingStore(path.join(root, "state")),
    completer: { complete: async (input) => { calls += 1; return reply(input.prompt); } },
    compactions: {
      compactions: async () => compactions,
      workingFolders: async () => [],
      activity: async () => (busy ? { lastActivityAt: now, anyRunning: true } : { lastActivityAt: now - HOUR, anyRunning: false }),
    },
    archives: {
      pickles: async () => pickles,
      summarize: async (file) => ({ kind: "summary", summary: `summary ${file}`, lastEntryId: `${file}-end`, lastAt: new Date(now).toISOString() }),
    },
    projectIdOf: async () => "local-0000",
    repositoryRootOf: async (cwd) => cwd,
    now: () => new Date(now),
    logger: () => {},
  });
}

let sequence = 0;
/** Adds `count` main-conversation compactions written now. */
function compact(count = 1): void {
  for (let index = 0; index < count; index += 1) {
    sequence += 1;
    compactions.push({ id: `s${sequence}:m`, sessionTitle: `Talk ${sequence}`, at: new Date(now + index).toISOString(), summary: `summary ${sequence}` });
  }
}

async function tickAt(time: number, dreaming: MemoryDreamingService): Promise<MemoryDreamingState> {
  now = time;
  await dreaming.tick();
  return dreaming.snapshot();
}

/** A run that ended at `NOW`, with one conversation queued after it and a Pickle working from then on. */
async function ranThenBusy(dreaming: MemoryDreamingService): Promise<void> {
  compact();
  await tickAt(NOW, dreaming);
  expect(calls).toBe(1);
  busy = true;
  now = NOW + MINUTE;
  compact();
}

function draft(title: string, content: string, overrides: Partial<MemoryDraft> = {}): MemoryDraft {
  return { scope: "user", projectId: null, topic: "general", title, content, tier: "profile", ...overrides };
}
const update = (entry: MemoryEntry, content: string, title: string) => ({ kind: "update", principle: "stale", removeIds: [entry.memoryId], memory: draft(entry.title, content), title, reason: "", evidence: "" });
const add = (memoryTitle: string, content: string, title: string) => ({ kind: "add", principle: "new", removeIds: [], memory: draft(memoryTitle, content), title, reason: "", evidence: "" });
const remove = (entry: MemoryEntry, title: string) => ({ kind: "delete", principle: "lowValue", removeIds: [entry.memoryId], memory: null, title, reason: "", evidence: "" });
const propose = (...changes: unknown[]) => () => JSON.stringify({ changes });
const titles = (state: MemoryDreamingState) => state.proposal?.changes.map((change) => change.title);

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "picky-dreaming-deadline-"));
  memory = new MemoryFileStore({ baseDir: () => path.join(root, "memory") });
  now = NOW;
  compactions = [];
  pickles = [];
  busy = false;
  calls = 0;
  reply = () => NO_CHANGES;
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("the daily deadline", () => {
  it("starts a cleanup within a day of the last one although a Pickle never stops working", async () => {
    const dreaming = service();
    await ranThenBusy(dreaming);

    for (let time = NOW + 10 * MINUTE; time < NOW + 24 * HOUR; time += HOUR) await tickAt(time, dreaming);
    expect(calls).toBe(1);
    const waiting = await dreaming.snapshot();

    const state = await tickAt(NOW + 24 * HOUR, dreaming);
    expect(calls).toBe(2);
    expect(waiting.schedule).toEqual({ waitingFor: "quiet", notBefore: null, runBy: "2026-12-25T03:46:00.000Z" });
    expect(state.runs.map((run) => run.trigger)).toEqual(["deadline", "quiet"]);
  });

  it("counts from the first queued conversation when cleanup has never run, across restarts", async () => {
    busy = true;
    await tickAt(NOW, service());
    now = NOW + 5 * HOUR;
    compact();
    await tickAt(NOW + 5 * HOUR, service());
    await tickAt(NOW + 29 * HOUR - MINUTE, service());
    expect(calls).toBe(0);
    await tickAt(NOW + 29 * HOUR, service());
    expect(calls).toBe(1);
  });

  it("catches up at the first check after Picky was closed past the deadline", async () => {
    await ranThenBusy(service());
    const state = await tickAt(NOW + 72 * HOUR, service());
    expect(calls).toBe(2);
    expect(state.runs[0]?.trigger).toBe("deadline");
  });

  it("never runs while cleanup is off or nothing is queued", async () => {
    const dreaming = service();
    compact();
    await tickAt(NOW, dreaming);
    expect((await tickAt(NOW + 48 * HOUR, dreaming)).schedule).toEqual({ waitingFor: "conversations", notBefore: null, runBy: null });
    expect(calls).toBe(1);

    compact();
    await dreaming.setEnabled(false);
    expect((await tickAt(NOW + 96 * HOUR, dreaming)).schedule).toBeNull();
    expect(calls).toBe(1);
  });

  it("tries again once a day after repeated failures, and no more often", async () => {
    const dreaming = service();
    reply = () => { throw new Error("429"); };
    compact();
    await tickAt(NOW, dreaming); // fails, next after 12h
    await tickAt(NOW + 12 * HOUR, dreaming); // fails, next after 24h
    let state = await tickAt(NOW + 36 * HOUR, dreaming); // third failure
    expect(calls).toBe(3);
    expect(state).toMatchObject({ paused: true, schedule: { waitingFor: "retry", runBy: "2026-12-26T15:46:00.000Z" } });

    compact(12); // a full queue does not get around the pause
    await tickAt(NOW + 60 * HOUR - MINUTE, dreaming);
    expect(calls).toBe(3);
    await tickAt(NOW + 60 * HOUR, dreaming);
    expect(calls).toBe(4);
    await tickAt(NOW + 84 * HOUR - MINUTE, dreaming);
    expect(calls).toBe(4);

    reply = () => NO_CHANGES;
    state = await tickAt(NOW + 84 * HOUR, dreaming);
    expect(calls).toBe(5);
    expect(state).toMatchObject({ paused: false, pendingCompactions: 0 });
  });

  it.each([true, false])("runs within a day of the clock being set right, after times were stored while it was ahead (ran before: %s)", async (ranBefore) => {
    const ahead = NOW + 30 * 24 * HOUR;
    now = ahead;
    compact();
    busy = !ranBefore;
    await tickAt(ahead, service());
    expect(calls).toBe(ranBefore ? 1 : 0);
    busy = true;
    now = ahead + MINUTE;
    compact();

    await tickAt(NOW, service());
    for (let time = NOW + HOUR; time < NOW + 24 * HOUR; time += HOUR) await tickAt(time, service());
    expect(calls).toBe(ranBefore ? 1 : 0);
    await tickAt(NOW + 24 * HOUR, service());
    expect(calls).toBe(ranBefore ? 2 : 1);
  });

  it("still starts when the conversations' activity cannot be read", async () => {
    const dreaming = service();
    await ranThenBusy(dreaming);
    const broken = new MemoryDreamingService({ ...(dreaming as unknown as { options: ConstructorParameters<typeof MemoryDreamingService>[0] }).options,
      compactions: { compactions: async () => compactions, workingFolders: async () => [], activity: async () => { throw new Error("unreadable"); } } });
    await tickAt(NOW + 24 * HOUR, broken);
    expect(calls).toBe(2);
  });
});

describe("a full queue", () => {
  it("starts a cleanup without waiting for quiet once the shortest interval passed, but not over a waiting proposal", async () => {
    const dreaming = service();
    await ranThenBusy(dreaming); // one queued
    compact(8);
    await tickAt(NOW + 7 * HOUR, dreaming);
    expect(calls).toBe(1); // nine queued: room for one more
    compact(1);
    const state = await tickAt(NOW + 7 * HOUR + 10 * MINUTE, dreaming);
    expect(calls).toBe(2);
    expect(state.runs[0]).toMatchObject({ trigger: "queueFull", sessionsReviewed: 10 });

    compact(10);
    await tickAt(NOW + 13 * HOUR, dreaming); // within the interval
    expect(calls).toBe(2);
    reply = propose(add("a", "a", "A"));
    await tickAt(NOW + 14 * HOUR, dreaming);
    expect(calls).toBe(3);

    compact(10);
    expect((await tickAt(NOW + 21 * HOUR, dreaming)).schedule?.waitingFor).toBe("review");
    expect(calls).toBe(3);
  });
});

describe("a proposal waiting at the deadline", () => {
  let kept: MemoryEntry;
  let contested: MemoryEntry;
  let edited: MemoryEntry;

  beforeEach(async () => {
    kept = await memory.save(draft("kept", "old kept"));
    contested = await memory.save(draft("contested", "old contested"));
    edited = await memory.save(draft("edited", "old edited"));
  });

  /** Leaves a proposal waiting and brings the clock to its deadline with a new conversation queued. */
  async function waiting(dreaming: MemoryDreamingService, ...changes: unknown[]): Promise<MemoryDreamingState> {
    reply = propose(...changes);
    await ranThenBusy(dreaming);
    const state = await dreaming.snapshot();
    now = NOW + 24 * HOUR;
    return state;
  }

  it("keeps the waiting changes, adds the new ones, and lets the new one win on the same memory", async () => {
    const dreaming = service();
    await waiting(dreaming, update(kept, "new kept", "keep me"), update(contested, "first", "first contested"), remove(edited, "delete edited"), add("Use pnpm", "Use pnpm here.", "first add"));
    // The user rewrites a memory a waiting change names: it has a new id now, and is still the same memory.
    const rewritten = await memory.save(draft("edited", "user text"), edited.memoryId);
    reply = propose(update(contested, "second", "second contested"), update(rewritten, "better", "second edited"), add("use pnpm.", "Always pnpm.", "second add"));

    const state = await tickAt(now, dreaming);

    expect(titles(state)).toEqual(["keep me", "second contested", "second edited", "second add"]);
    expect(state.proposal).toMatchObject({ sessionsReviewed: 2 });
    expect(state.lastRun).toMatchObject({ outcome: "proposed", proposedCount: 3 });
  });

  it("leaves the waiting proposal as it is when the run finds nothing, fails, or is stopped", async () => {
    const dreaming = service();
    const before = await waiting(dreaming, update(kept, "new kept", "keep me"));
    reply = () => NO_CHANGES;
    expect((await tickAt(now, dreaming)).proposal).toEqual(before.proposal);

    compact();
    reply = () => { throw new Error("429"); };
    expect((await tickAt(now + 24 * HOUR, dreaming)).proposal).toEqual(before.proposal);

    reply = async () => { await dreaming.cancel(); return NO_CHANGES; };
    const state = await tickAt(now + 24 * HOUR, dreaming);
    expect(state.lastRun?.outcome).toBe("cancelled");
    expect(state.proposal).toEqual(before.proposal);
  });

  it("applies a review opened before the merge to what it showed, and keeps the unseen changes waiting", async () => {
    const dreaming = service();
    const opened = (await waiting(dreaming, update(kept, "new kept", "keep me"), update(contested, "first", "first contested"), remove(edited, "delete edited"))).proposal!;
    // The new run rewrites one suggestion, makes one again unchanged, and adds one.
    reply = propose(update(contested, "second", "second contested"), remove(edited, "delete edited again"), add("fresh", "fresh", "unseen"));
    await tickAt(now, dreaming);

    // After a restart too: the app may still hold the proposal it opened.
    const restarted = service();
    const result = await restarted.applyProposal(opened.id, opened.changes.map((change) => change.id));

    expect(result.applied).toBe(2);
    expect((await memory.list()).entries.map((entry) => entry.content).sort()).toEqual(["new kept", "old contested"]);
    const state = await restarted.snapshot();
    expect(titles(state)).toEqual(["second contested", "unseen"]);
    await expect(restarted.applyProposal(opened.id, [])).rejects.toThrow();
    await restarted.applyProposal(state.proposal!.id, state.proposal!.changes.map((change) => change.id));
    expect((await restarted.snapshot()).proposal).toBeNull();
    expect((await memory.list()).entries.map((entry) => entry.content).sort()).toEqual(["fresh", "new kept", "second"]);
  });

  it("does not let the proposal be decided while a run that read the memories before is still going", async () => {
    const dreaming = service();
    const opened = (await waiting(dreaming, remove(kept, "delete kept"))).proposal!;
    const refused: unknown[] = [];
    reply = async () => {
      await dreaming.discardProposal(opened.id).catch((error: unknown) => refused.push(error));
      await dreaming.applyProposal(opened.id, []).catch((error: unknown) => refused.push(error));
      return propose(remove(kept, "delete kept"))();
    };
    await tickAt(now, dreaming);
    expect(refused).toHaveLength(2);

    // Once it ended, the review opened before still decides, also about the suggestion the run made again.
    await dreaming.discardProposal(opened.id);
    expect((await dreaming.snapshot()).proposal).toBeNull();
  });

  it("discards only what an opened review showed", async () => {
    const dreaming = service();
    const opened = (await waiting(dreaming, update(kept, "new kept", "keep me"))).proposal!;
    reply = propose(add("fresh", "fresh", "unseen"));
    await tickAt(now, dreaming);

    await dreaming.discardProposal(opened.id);

    expect(titles(await dreaming.snapshot())).toEqual(["unseen"]);
  });
});

describe("the record of runs", () => {
  it("counts what both full queues dropped, since the last run and per run, and announces it", async () => {
    const dreaming = service();
    const announced: MemoryDreamingState[] = [];
    dreaming.onChange((state) => announced.push(state));
    compact(14);
    const first = await tickAt(NOW, dreaming);
    expect(first.runs[0]?.dropped).toEqual({ compactions: 0, archives: 0 }); // older history the first scan leaves out is not a loss

    busy = true;
    now = NOW + MINUTE;
    compact(12);
    pickles = Array.from({ length: 11 }, (_, index) => ({ id: `p${index}`, title: `p${index}`, archivedAt: new Date(now + index).toISOString(), sessionFile: `p${index}` }));
    announced.length = 0;
    await tickAt(NOW + 2 * MINUTE, dreaming);
    expect(announced).toHaveLength(1);
    expect(announced[0]).toMatchObject({ pendingCompactions: 10, droppedSinceLastRun: { compactions: 2, archives: 0 }, schedule: { waitingFor: "interval", notBefore: "2026-12-24T09:36:00.000Z" } });

    // Six hours after archiving, eleven Pickles arrive at once in a queue of ten.
    const state = await tickAt(NOW + 6 * HOUR + 10 * MINUTE, dreaming);
    expect(state.runs[0]).toMatchObject({ trigger: "queueFull", dropped: { compactions: 2, archives: 1 } });
    expect(state.droppedSinceLastRun).toEqual({ compactions: 0, archives: 0 });
    expect((await service().snapshot()).runs).toEqual(state.runs); // kept across a restart
  });

  it("announces a waiting reason that changed with time alone, once", async () => {
    const dreaming = service();
    await ranThenBusy(dreaming);
    await tickAt(NOW + 10 * MINUTE, dreaming);
    const reasons: (string | undefined)[] = [];
    dreaming.onChange((state) => reasons.push(state.schedule?.waitingFor));
    await tickAt(NOW + 5 * HOUR, dreaming);
    await tickAt(NOW + 5 * HOUR + 10 * MINUTE, dreaming);
    await tickAt(NOW + 6 * HOUR, dreaming);
    await tickAt(NOW + 6 * HOUR + 10 * MINUTE, dreaming);
    expect(reasons).toEqual(["interval", "quiet"]);
  });

  it.each([
    { outcome: "read", fails: false, dropped: 0 },
    { outcome: "failed to read", fails: true, dropped: 3 },
  ])("does not lose count of summaries pushed out while the run $outcome them", async ({ fails, dropped }) => {
    const dreaming = service();
    busy = true;
    compact(9);
    await tickAt(NOW, dreaming); // the first scan sets the cursor; from here a full queue drops
    busy = false;
    now = NOW + MINUTE;
    compact(1);
    reply = async () => {
      compact(3);
      await dreaming.tick(); // a check during the run
      if (fails) throw new Error("429");
      return NO_CHANGES;
    };
    const state = await tickAt(NOW + 2 * MINUTE, dreaming);
    expect(state.runs[0]?.dropped).toEqual({ compactions: dropped, archives: 0 });
    expect(state.pendingCompactions).toBe(fails ? 10 : 3);
  });

  it("keeps the latest 30 runs and says which ones the user started", async () => {
    const dreaming = service();
    for (let index = 0; index < 31; index += 1) {
      compact();
      await tickAt(NOW + index * 7 * HOUR, dreaming);
    }
    now += HOUR;
    await dreaming.runNow();
    await expect.poll(async () => (await dreaming.snapshot()).running).toBeNull();
    const { runs } = await dreaming.snapshot();
    expect(runs).toHaveLength(30);
    expect(runs[0]).toMatchObject({ trigger: "manual", finishedAt: new Date(now).toISOString() });
    expect(runs.slice(1).every((run) => run.trigger === "quiet")).toBe(true);
  });
});

describe("a state file from before the deadline", () => {
  it("loads with its queue, proposal, and last run", async () => {
    await fs.mkdir(path.join(root, "state"), { recursive: true });
    const lastRun = { finishedAt: new Date(NOW).toISOString(), outcome: "proposed", sessionsReviewed: 1, memoriesReviewed: 1, autoAppliedCount: 0, proposedCount: 0, lockedOutCount: 0, errorMessage: null };
    await fs.writeFile(path.join(root, "state", "state.json"), JSON.stringify({
      version: 1, enabledPreference: true, lastRun, undo: null, lastUndo: null, compactionCursor: new Date(NOW).toISOString(), consecutiveFailures: 0,
      proposal: { id: "old", createdAt: new Date(NOW).toISOString(), sessionsReviewed: 1, memoriesReviewed: 1, changes: [{ id: "c", kind: "add", principle: "new", title: "old add", reason: "", evidence: "", removes: [], adds: [draft("x", "x")], stale: false }] },
      pendingCompactions: [{ id: "s:m", sessionTitle: "s", at: new Date(NOW).toISOString(), summary: "s" }],
    }));
    busy = true;
    const dreaming = service();
    expect(await dreaming.snapshot()).toMatchObject({ lastRun, pendingCompactions: 1, runs: [], droppedSinceLastRun: { compactions: 0, archives: 0 }, schedule: { waitingFor: "review" } });
    const state = await tickAt(NOW + 24 * HOUR, dreaming);
    expect(titles(state)).toEqual(["old add"]);
    expect(state.runs).toHaveLength(1);
  });
});
