import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { PickyAgentSession } from "../../protocol.js";
import { redactSecrets } from "./principles.js";

/**
 * One summary a cleanup can learn from: a compaction, or an archived Pickle summarized without compacting it
 * (`kind: "archive"`, archive-sources.ts). `cwd` is absent for the main conversation, which covers user memories only.
 */
export interface CompactionRecord {
  /** Stable across scans and starting with the session id: the session and the compaction message, or the main conversation's compaction time. */
  id: string;
  sessionTitle: string;
  cwd?: string;
  /** The conversation's time: groups run and `laterWins` decides in this order. */
  at: string;
  summary: string;
  kind?: "archive";
  /** Resolved soon after archiving, while the folder still exists. `null` means user memories only. Absent: resolve from `cwd`. */
  projectId?: string | null;
  /** The checkout root found with `projectId`, tried first for the documents. */
  docRoot?: string;
}

/** What a run reads of one summary; a Pickle's runs about 6,500 characters. */
const SUMMARY_MAX_CHARS = 12_000;

/** Every compaction with a summary in the Pickle sessions and the main conversation, oldest first. Secrets are masked. */
export function compactionsIn(sessions: readonly PickyAgentSession[], main: { compactSummary?: string; lastRolloverAt?: string } | undefined): CompactionRecord[] {
  const records: CompactionRecord[] = [];
  for (const session of sessions) {
    for (const message of session.messageJournalAvailable === false ? [] : session.messages ?? []) {
      const summary = message.compaction?.summary?.trim();
      if (!summary) continue;
      records.push({ id: `${session.id}:${message.id}`, sessionTitle: session.title, cwd: session.cwd, at: message.createdAt, summary: clipSummary(summary) });
    }
  }
  const mainSummary = main?.compactSummary?.trim();
  if (mainSummary && main?.lastRolloverAt) {
    records.push({ id: `main:${main.lastRolloverAt}`, sessionTitle: "Picky main conversation", at: main.lastRolloverAt, summary: clipSummary(mainSummary) });
  }
  return records.sort((lhs, rhs) => lhs.at.localeCompare(rhs.at));
}

/** Masks secrets and keeps the first `SUMMARY_MAX_CHARS`, the same for every summary a cleanup reads. */
export function clipSummary(summary: string): string {
  const masked = redactSecrets(summary);
  return masked.length > SUMMARY_MAX_CHARS ? `${masked.slice(0, SUMMARY_MAX_CHARS - 1)}…` : masked;
}

export interface CompactionSources {
  compactions(): Promise<CompactionRecord[]>;
  /** Pickle working folders, most recently active first, so a project id can be traced back to a folder on disk. */
  workingFolders(): Promise<string[]>;
  /** The latest moment anything happened in any conversation, and whether a Pickle is still working. */
  activity(): Promise<{ lastActivityAt: number; anyRunning: boolean }>;
}

/**
 * Reads the primary's own files without taking part in their lifecycle: Pickle sessions through the statistics loader
 * (children write their sessions there too), and the main conversation from `picky.json`. Unreadable files read as nothing.
 */
export function fileCompactionSources(appSupportDir: string, loadSessions: () => Promise<PickyAgentSession[]>): CompactionSources {
  const readMain = async (): Promise<{ compactSummary?: string; lastRolloverAt?: string; messages?: { createdAt?: string }[] } | undefined> => {
    try {
      return JSON.parse(await readFile(join(appSupportDir, "picky.json"), "utf8"));
    } catch {
      return undefined;
    }
  };
  return {
    compactions: async () => compactionsIn(await loadSessions().catch(() => []), await readMain()),
    workingFolders: async () => {
      const sessions = await loadSessions().catch(() => [] as PickyAgentSession[]);
      const sorted = [...sessions].sort((lhs, rhs) => rhs.updatedAt.localeCompare(lhs.updatedAt));
      return [...new Set(sorted.flatMap((session) => (session.cwd ? [session.cwd] : [])))];
    },
    activity: async () => {
      const [sessions, main] = await Promise.all([loadSessions().catch(() => [] as PickyAgentSession[]), readMain()]);
      const times = sessions.map((session) => Date.parse(session.updatedAt));
      const lastMain = main?.messages?.at(-1)?.createdAt;
      if (lastMain) times.push(Date.parse(lastMain));
      const valid = times.filter(Number.isFinite);
      return {
        lastActivityAt: valid.length > 0 ? Math.max(...valid) : 0,
        anyRunning: sessions.some((session) => (session.status === "running" || session.status === "queued") && !session.archived),
      };
    },
  };
}
