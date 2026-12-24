import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_BUFFERED_TRANSACTIONS, RECOVERY_DEADLINE_MS, SessionRecovery, type OrderedSnapshot, type OrderedTransaction } from "./session-recovery";

function harness() {
  const applied: number[] = [];
  const requests: string[] = [];
  const stalled: string[] = [];
  const recovery = new SessionRecovery<OrderedSnapshot, OrderedTransaction>({
    requestSnapshot: (_sessionId, requestId) => void requests.push(requestId),
    applySnapshot: ({ revision }) => void applied.push(-revision),
    applyTransaction: ({ revision }) => void applied.push(revision),
    onStalled: (sessionId) => void stalled.push(sessionId),
  });
  const snapshot = (revision: number, options: { epoch?: string; requestId?: string } = {}) => recovery.receiveSnapshot({ sessionId: "a", epoch: "e1", revision, ...options });
  const update = (baseRevision: number, epoch = "e1") => recovery.receiveTransaction({ sessionId: "a", epoch, baseRevision, revision: baseRevision + 1 });
  return { recovery, applied, requests, stalled, snapshot, update };
}

/** Applied snapshots are negative revisions, applied updates positive ones. */
describe("the order of one session's updates", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  // parity: P22-044
  it("applies what continues and ignores duplicates and late ones", () => {
    const { applied, requests, snapshot, update } = harness();
    snapshot(3);
    update(3);
    update(3);
    update(2);
    update(4);
    expect(applied).toEqual([-3, 4, 5]);
    expect(requests).toEqual([]);
  });

  // parity: P22-043
  it("gives up a request when the Host restarted meanwhile and asks for the new epoch", () => {
    const { applied, requests, snapshot, update } = harness();
    snapshot(3);
    update(7);
    update(1, "e2");
    expect(requests).toHaveLength(2);
    snapshot(8, { requestId: requests[0]! });
    expect(applied).toEqual([-3]);
    snapshot(1, { requestId: requests[1]!, epoch: "e2" });
    expect(applied).toEqual([-3, -1, 2]);
  });

  // parity: P22-042
  it("retries one refusal and stalls on the second", () => {
    const { recovery, requests, stalled, snapshot, update } = harness();
    snapshot(1);
    update(5);
    recovery.requestRefused("a", requests[0]!);
    expect(requests).toHaveLength(2);
    expect(stalled).toEqual([]);
    recovery.requestRefused("a", requests[1]!);
    expect(requests).toHaveLength(2);
    expect(stalled).toEqual(["a"]);
  });

  // parity: P22-042
  it("stalls when no answer comes in time or too many updates wait", () => {
    const late = harness();
    late.snapshot(1);
    late.update(5);
    vi.advanceTimersByTime(RECOVERY_DEADLINE_MS - 1);
    expect(late.stalled).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(late.stalled).toEqual(["a"]);

    const full = harness();
    full.snapshot(1);
    for (let index = 0; index < MAX_BUFFERED_TRANSACTIONS; index += 1) full.update(5 + index);
    expect(full.stalled).toEqual([]);
    full.update(5 + MAX_BUFFERED_TRANSACTIONS);
    expect(full.stalled).toEqual(["a"]);
    expect(full.requests).toHaveLength(1);
  });

  it("goes on with what it holds when only a refresh failed", () => {
    const { recovery, applied, requests, stalled, snapshot, update } = harness();
    snapshot(1);
    recovery.refresh("a");
    update(1);
    vi.advanceTimersByTime(RECOVERY_DEADLINE_MS);
    update(2);
    expect(applied).toEqual([-1, 2, 3]);
    expect(stalled).toEqual([]);
    snapshot(1, { requestId: requests[0]! });
    expect(applied).toEqual([-1, 2, 3]);
  });
});
