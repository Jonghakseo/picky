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

  it("prices one large reply at its request-size tier, and a summed day of history at the base rate", () => {
    // claude-haiku-5-5: $0.1 input per million, $0.5 above 100K input tokens in one request.
    const usage = { provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 200_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    expect(estimateUsageCostUsd(usage)).toBeCloseTo(0.1);
    expect(estimateUsageCostUsd({ ...usage, summed: true })).toBeCloseTo(0.02);
  });

  it("has no price for a model Pi does not know", () => {
    expect(estimateUsageCostUsd({
      provider: "my-local", model: "llama", inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0,
    })).toBeUndefined();
  });
});
