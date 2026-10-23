import { expect, it } from "vitest";
import type { PickyAgentSession } from "../protocol.js";
import { retainAsyncControlRecords, retainedAsyncControlJournalLength } from "./async-control-retention.js";

type Entry = NonNullable<PickyAgentSession["asyncControlJournal"]>[number];
const entry = (index: number, outcome: Entry["result"]["outcome"] = "settled", resolvedBy?: string): Entry => ({
  fingerprint: "{}", ...(resolvedBy ? { resolvedBy } : {}),
  result: { type: "asyncTaskCommandResult", requestId: `request-${index}`, sessionId: "s", daemonInstanceId: "d", runtimeInstanceId: "r", workRevision: 0, controlGeneration: 0, operationId: `op-${index}`, outcome },
});
const operation = (item: Entry) => ({ requestId: item.result.requestId, operationId: item.result.operationId, outcome: item.result.outcome, controlGeneration: 0 });
const session = (journal: Entry[], releaseOperation?: string) => ({
  asyncControl: { controlGeneration: 0, admissionState: "open" as const, operations: journal.map(operation),
    ...(releaseOperation ? { releasePrepared: { operationId: releaseOperation, releaseToken: "t", sessionId: "s", daemonInstanceId: "d", runtimeInstanceId: "r", archiveIntentId: "i", workRevision: 0, controlGeneration: 0 } } : {}) },
  asyncControlJournal: journal,
});
const ids = (value: ReturnType<typeof session>) => value.asyncControlJournal.map((item) => item.result.operationId);

it("drops the oldest finished entries and their operation records, keeping order", () => {
  const journal = Array.from({ length: 10 }, (_, index) => entry(index));
  const pruned = retainAsyncControlRecords(session(journal), 4);
  expect(ids(pruned)).toEqual(["op-6", "op-7", "op-8", "op-9"]);
  expect(pruned.asyncControl.operations.map((item) => item.operationId)).toEqual(ids(pruned));
});

it("is idempotent and leaves a journal inside the window untouched", () => {
  const journal = Array.from({ length: 10 }, (_, index) => entry(index));
  const once = retainAsyncControlRecords(session(journal), 4);
  expect(retainAsyncControlRecords(once, 4)).toBe(once);
  const small = session(journal.slice(0, 3));
  expect(retainAsyncControlRecords(small, 4)).toBe(small);
});

it("keeps unfinished entries, the release approval's entry, and a blocked entry's resolver however old", () => {
  const journal = [entry(0, "accepted"), entry(1, "blocked_cleanup"), entry(2, "blocked_delivery", "op-3"), entry(3), entry(4), entry(5), entry(6), entry(7), entry(8), entry(9)];
  // op-2 is resolved by op-3, so it is finished; op-0 and op-1 are not. op-4 carries the release approval.
  const pruned = retainAsyncControlRecords(session(journal, "op-4"), 2);
  expect(ids(pruned)).toEqual(["op-0", "op-1", "op-4", "op-8", "op-9"]);
  expect(retainAsyncControlRecords(pruned, 2)).toBe(pruned);
});

it("keeps the resolver of a blocked entry that is still unresolved without it", () => {
  const journal = [entry(0, "blocked_cleanup", "op-1"), entry(1), ...Array.from({ length: 6 }, (_, index) => entry(index + 2))];
  // op-0 names op-1 as its resolver and op-1 is settled, so both are finished and may go together.
  expect(ids(retainAsyncControlRecords(session(journal), 3))).toEqual(["op-5", "op-6", "op-7"]);
  // When the resolver is not in the journal the entry is still blocked and stays.
  const orphan = [entry(0, "blocked_cleanup", "missing"), ...Array.from({ length: 6 }, (_, index) => entry(index + 1))];
  expect(ids(retainAsyncControlRecords(session(orphan), 3))).toEqual(["op-0", "op-4", "op-5", "op-6"]);
});

it("counts what would remain for the capacity guard", () => {
  expect(retainedAsyncControlJournalLength(session(Array.from({ length: 1024 }, (_, index) => entry(index))))).toBe(64);
});
