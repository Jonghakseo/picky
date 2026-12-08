import { calculateCost, type Usage } from "@earendil-works/pi-ai";
import { getModel } from "@earendil-works/pi-ai/compat";
import type { UsageCostEstimator } from "../domain/pickle-statistics.js";

/**
 * Prices usage that recorded no cost at the API list price of Pi's built-in model table, with Pi's own formula
 * (tiers by request size, cache reads and writes). A model Pi does not know, such as a custom provider's, has no price.
 * Used for history and journals written before costs were kept; replies Pi priced keep the cost Pi recorded.
 */
export const estimateUsageCostUsd: UsageCostEstimator = (usage) => {
  let model;
  try {
    model = getModel(usage.provider as never, usage.model as never);
  } catch {
    return undefined;
  }
  if (!model?.cost) return undefined;
  const piUsage: Usage = {
    input: usage.inputTokens,
    output: usage.outputTokens,
    cacheRead: usage.cacheReadTokens,
    cacheWrite: usage.cacheWriteTokens,
    totalTokens: usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const total = calculateCost(model, piUsage).total;
  return Number.isFinite(total) && total >= 0 ? total : undefined;
};
