import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { migrateSessionEntries, parseSessionEntries, type FileEntry, type SessionEntry, type SessionHeader } from "@earendil-works/pi-coding-agent";
import { stripRecallNotes } from "./core/format.js";
import { compileRankedWithState } from "./core/summarize.js";
import type { CompactionMessage } from "./types.js";

/** What memory cleanup gets for one archived Pickle. Its shape is declared again on the cleanup side, which may not import this folder's SDK types. */
export type ArchivedSessionSummary =
  | { kind: "summary"; summary: string; lastEntryId: string; lastAt: string }
  | { kind: "tooShort"; lastEntryId?: string }
  | { kind: "unreadable"; reason: string };

/** vcc-ko refuses to compact a window of this many live messages or fewer (`buildOwnCut`: `too_few_live_messages`). */
export const VCC_MAX_REFUSED_LIVE_MESSAGES = 2;

/** The hook's ranked brief budget (`RANKED_BRIEF_*` in vcc-ko's before-compact.ts) at vcc's default 4 characters per token. */
const CHARS_PER_TOKEN = 4;
const RANKING = {
  maxBriefChars: 1100 * CHARS_PER_TOKEN,
  maxBriefCharsCeiling: 2000 * CHARS_PER_TOKEN,
  briefCharsPerBlock: 15 * CHARS_PER_TOKEN,
};

/**
 * Summarizes the current branch of a Pi session file the way vcc-ko would compact it, without compacting anything:
 * the file is only read, and Pi's in-memory migration replaces `SessionManager.open`, which rewrites old files.
 *
 * The range starts after the later of the last real compaction (its `firstKeptEntryId`, as vcc's
 * `collectLiveMessages`) and `afterEntryId`, the last entry an earlier call already summarized. An `afterEntryId` not
 * on the current branch (the user went back in the tree) is ignored. Earlier compaction summaries are left out: they
 * reached cleanup as compactions already.
 */
export async function summarizeArchivedSession(sessionFile: string, afterEntryId: string | undefined): Promise<ArchivedSessionSummary> {
  let entries: FileEntry[];
  try {
    entries = parseSessionEntries(await readFile(sessionFile, "utf8"));
    migrateSessionEntries(entries);
  } catch (error) {
    return { kind: "unreadable", reason: error instanceof Error ? error.message : String(error) };
  }
  const header = entries.find((entry): entry is SessionHeader => entry.type === "session");
  const branch = currentBranch(entries.filter((entry): entry is SessionEntry => entry.type !== "session"));
  const last = branch.at(-1);
  if (!last) return { kind: "tooShort" };

  const window = branch.slice(rangeStart(branch, afterEntryId));
  const live = window.flatMap((entry) => {
    const message = liveMessageOf(entry);
    return message ? [{ entry, message }] : [];
  });
  if (live.length <= VCC_MAX_REFUSED_LIVE_MESSAGES) return { kind: "tooShort", lastEntryId: last.id };

  const messages = live.map((item) => item.message);
  const userMessages = messages.filter((message) => message.role === "user");
  const { summary } = compileRankedWithState({
    messages,
    // No recall refs: cleanup cannot expand them.
    sourceIndices: messages.map(() => undefined),
    userMessages,
    userSourceIndices: userMessages.map(() => undefined),
    pathDisplay: { root: header?.cwd, home: homedir() },
    ranking: RANKING,
  });
  const text = stripRecallNotes(summary).trim();
  if (!text) return { kind: "tooShort", lastEntryId: last.id };
  return { kind: "summary", summary: text, lastEntryId: last.id, lastAt: live.at(-1)!.entry.timestamp };
}

/** Pi's rule: the leaf is the last entry in the file, and the branch is its parent chain. */
function currentBranch(entries: readonly SessionEntry[]): SessionEntry[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const branch: SessionEntry[] = [];
  const seen = new Set<string>();
  let current = entries.at(-1);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    branch.push(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return branch.reverse();
}

function rangeStart(branch: readonly SessionEntry[], afterEntryId: string | undefined): number {
  let start = 0;
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index]!;
    if (entry.type !== "compaction") continue;
    const keptIndex = branch.findIndex((candidate) => candidate.id === entry.firstKeptEntryId);
    start = keptIndex >= 0 ? keptIndex : index + 1;
    break;
  }
  const afterIndex = afterEntryId ? branch.findIndex((entry) => entry.id === afterEntryId) : -1;
  return afterIndex >= 0 ? Math.max(start, afterIndex + 1) : start;
}

/** vcc's `toLiveMessage`: messages, extension messages, and branch summaries carry conversation; compactions do not. */
function liveMessageOf(entry: SessionEntry): CompactionMessage | undefined {
  if (entry.type === "message") return toCompactionMessage(entry.message);
  if (entry.type === "custom_message") return { role: "custom", customType: entry.customType, content: entry.content, display: entry.display };
  if (entry.type === "branch_summary") return { role: "branchSummary", summary: entry.summary };
  return undefined;
}

/** Pi's agent messages and vcc's union describe the same persisted roles; vcc reads them loosely by role. */
function toCompactionMessage(message: unknown): CompactionMessage | undefined {
  if (!message || typeof message !== "object" || typeof (message as { role?: unknown }).role !== "string") return undefined;
  return message as CompactionMessage;
}
