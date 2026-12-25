import { describe, expect, it } from "vitest";

import { compactionSendKind, compactionState, contextUsageDetail } from "./compaction";

describe("compaction availability", () => {
  // parity: P03-058
  it("is open for a Pickle that is not working, and closed while it works or waits", () => {
    expect(compactionState("completed", undefined)).toBe("available");
    expect(compactionState("blocked", "")).toBe("available");
    expect(compactionState("failed", undefined)).toBe("available");
    expect(compactionState("cancelled", undefined)).toBe("available");
    for (const status of ["queued", "running", "waiting_for_input"] as const) {
      expect(compactionState(status, "Reading files")).toBe("unavailable");
    }
  });

  // parity: P21-156, P22-057
  it("reports a running Pickle whose summary says compacting as already compacting", () => {
    expect(compactionState("running", "Compacting context")).toBe("compacting");
    expect(compactionState("completed", "compacting")).toBe("available");
  });

  // parity: P03-059
  it("sends /compact the way the Mac does: steer after a failure or stop, follow-up otherwise", () => {
    expect(compactionSendKind("failed", undefined)).toBe("steer");
    expect(compactionSendKind("cancelled", undefined)).toBe("steer");
    expect(compactionSendKind("completed", undefined)).toBe("followUp");
    expect(compactionSendKind("blocked", undefined)).toBe("followUp");
  });

  it("sends nothing while the Pickle is busy or already compacting", () => {
    expect(compactionSendKind("running", undefined)).toBeNull();
    expect(compactionSendKind("running", "compacting")).toBeNull();
    expect(compactionSendKind("waiting_for_input", undefined)).toBeNull();
  });
});

describe("context usage detail", () => {
  it("rounds the percent and keeps the token count only when the model reported it", () => {
    expect(contextUsageDetail({ tokens: 48_200, contextWindow: 200_000, percent: 24.4 })).toEqual({ percent: 24, tokens: 48_200, contextWindow: 200_000 });
    expect(contextUsageDetail({ tokens: null, contextWindow: 200_000, percent: 30 })).toEqual({ percent: 30, contextWindow: 200_000 });
  });

  // parity: P03-055, P23-022
  it("leaves the percent unknown right after a compaction", () => {
    expect(contextUsageDetail({ tokens: null, contextWindow: 200_000, percent: null }).percent).toBeNull();
  });
});
