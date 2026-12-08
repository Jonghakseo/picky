import { describe, expect, it } from "vitest";
import { estimateUsageCostUsd } from "./usage-cost-estimator.js";

describe("estimateUsageCostUsd", () => {
  it("prices a reply at the list price in Pi's model table, the way Pi priced the replies it recorded", () => {
    // claude-opus-5-5: $4 input, $20 output, $0.2 cache read, $5 cache write per million tokens.
    const cost = estimateUsageCostUsd({
      provider: "anthropic", model: "claude-opus-5-5",
      inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000,
    });
    expect(cost).toBeCloseTo(4 + 20 + 0.2 + 5);
  });

  it("has no price for a model Pi does not know", () => {
    expect(estimateUsageCostUsd({
      provider: "my-local", model: "llama", inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0,
    })).toBeUndefined();
  });
});
