import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HubStatisticsService } from "./hub-statistics-service.js";
import { memoryCleanupUsageJournalPath, memoryCleanupUsageRecorder } from "./memory-cleanup-usage-journal.js";

describe("memory cleanup usage journal", () => {
  it("shows what the recorder wrote as memory cleanup usage in the Hub statistics", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-memory-cleanup-usage-"));
    try {
      const record = memoryCleanupUsageRecorder(memoryCleanupUsageJournalPath(root));
      const timestamp = Date.now();
      record({ provider: "anthropic", model: "claude", timestamp, inputTokens: 10, outputTokens: 2, cacheReadTokens: 5, cacheWriteTokens: 1 });
      record({ provider: "anthropic", model: "claude", timestamp, inputTokens: 20, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 });
      await expect.poll(async () => (await new HubStatisticsService(root).snapshot()).usageSamples[0]?.inputTokens).toBe(30);

      const snapshot = await new HubStatisticsService(root).snapshot();

      expect(snapshot.usageSamples).toMatchObject([{
        owner: "memoryCleanup", provider: "anthropic", model: "claude", inputTokens: 30, outputTokens: 5, cacheTokens: 6,
      }]);
      expect(snapshot.recentUsageSamples).toMatchObject([{ owner: "memoryCleanup", inputTokens: 30 }]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("never throws when the journal cannot be written", async () => {
    const record = memoryCleanupUsageRecorder("/dev/null/journal.jsonl");

    expect(() => record({ provider: "p", model: "m", timestamp: 0, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 })).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
});
