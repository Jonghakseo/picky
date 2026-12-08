import { randomUUID } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { logAgentd } from "../local-log.js";

/** Tokens one memory cleanup model reply spent. Cleanup runs in memory, so no Pi transcript records them. */
export interface MemoryCleanupUsage {
  provider: string;
  model: string;
  timestamp: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** What Pi priced the reply at, in US dollars (`usage.cost.total`). */
  costUsd?: number;
}

export function memoryCleanupUsageJournalPath(appSupportDir: string): string {
  return join(appSupportDir, "Statistics", "memory-cleanup-usage.jsonl");
}

/**
 * Appends one line per reply, shaped like a Pi transcript's assistant message so the statistics service reads the
 * journal with the same parser and caches as any transcript. A write failure is logged and never reaches the cleanup.
 */
export function memoryCleanupUsageRecorder(journalPath: string): (usage: MemoryCleanupUsage) => void {
  return (usage) => {
    const line = JSON.stringify({
      type: "message",
      id: `memory-cleanup-${randomUUID()}`,
      timestamp: new Date(usage.timestamp).toISOString(),
      message: {
        role: "assistant",
        provider: usage.provider,
        model: usage.model,
        usage: {
          input: usage.inputTokens,
          output: usage.outputTokens,
          cacheRead: usage.cacheReadTokens,
          cacheWrite: usage.cacheWriteTokens,
          ...(usage.costUsd === undefined ? {} : { cost: { total: usage.costUsd } }),
        },
      },
    });
    void mkdir(dirname(journalPath), { recursive: true })
      .then(() => appendFile(journalPath, `${line}\n`, "utf8"))
      .catch((error: unknown) => {
        logAgentd("memory cleanup usage journal write failed", { path: journalPath, error: error instanceof Error ? error.message : String(error) });
      });
  };
}
