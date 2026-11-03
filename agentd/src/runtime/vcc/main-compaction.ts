import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import type { Message } from "@earendil-works/pi-ai";
import {
  migrateSessionEntries,
  parseSessionEntries,
  type FileEntry,
  type InlineExtension,
  type SessionBeforeCompactEvent,
  type SessionBeforeCompactResult,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { memoConversationSummary } from "../../domain/main-agent-policy.js";
import { MAIN_CONVERSATION_HISTORY_TOOL, carriedEpochSummary, isMainBootstrapText, mainUserMessageText } from "../../domain/main-conversation-text.js";
import { stripRecallNotes } from "./core/format.js";
import { compileRankedWithState, readCompactionState, summarySections, type CompactionState } from "./core/summarize.js";
import { calibrateCharsPerToken, estimateMessageContentChars, estimateMessageContentTokens, estimateTokensFromChars } from "./core/token-estimate.js";
import type { CompactionMessage } from "./types.js";

/**
 * Compacts the main agent's Pi session with the vcc-ko summarizer whether or not the user installed
 * the vcc-ko plugin, and summarizes a main session file the same way when Picky rolls it into a new
 * session. The cut follows vcc-ko's hook (`src/hooks/before-compact.ts`: `buildOwnCut`,
 * `applyTailBudget`, `resolveSmartKeepUserTurns` with smart keep on); what differs is the input.
 * The summarizer sees the user's words without the captured screen context Picky wraps around them,
 * Task results and Pickle completions as notices instead of requests, and no bootstrap turn.
 */

export const PICKY_MAIN_COMPACTION_EXTENSION_NAME = "picky-main-compaction";
/** Same id as the plugin so either one can merge the other's cumulative file state. */
const COMPACTOR = "pi-vcc-ko";
const NOTICE_CUSTOM_TYPE = "picky-notice";
export const MAIN_HISTORY_NOTE = `Earlier messages of this conversation, including ones this summary leaves out, can be searched with \`${MAIN_CONVERSATION_HISTORY_TOOL}\`.`;

// vcc-ko's hook constants.
const MIN_SMART_TAIL_TOKENS = 5_000;
const MAX_SMART_TAIL_TOKENS = 25_000;
const OVERSIZED_TAIL_FACTOR = 2.5;
const RANKED_BRIEF_BUDGET_TOKENS = 1100;
const RANKED_BRIEF_CEILING_TOKENS = 2000;
const RANKED_BRIEF_TOKENS_PER_BLOCK = 15;
const DEFAULT_CHARS_PER_TOKEN = 4;

type LooseMessage = { role: string; content?: unknown; timestamp?: unknown; [key: string]: unknown };
type LooseEntry = {
  id: string;
  type: string;
  parentId?: string | null;
  timestamp?: string;
  message?: LooseMessage;
  firstKeptEntryId?: string;
  summary?: string;
  details?: unknown;
  customType?: string;
  content?: unknown;
  display?: boolean;
};
interface LiveMessage { id: string; message: LooseMessage }

/** Pi's session entries, read loosely: every field this file uses is checked where it is read. */
function looseEntries(entries: readonly unknown[]): LooseEntry[] {
  return entries.filter((entry): entry is LooseEntry =>
    Boolean(entry) && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string" && typeof (entry as { type?: unknown }).type === "string");
}

type Cut =
  | { ok: true; messages: LooseMessage[]; firstKeptEntryId: string; compactAll: boolean; fellBackToCompactAll: boolean }
  | { ok: false };

// ── Cut (vcc-ko `collectLiveMessages` / `buildOwnCut`) ─────────────────────────

function toLiveMessage(entry: LooseEntry): LooseMessage | undefined {
  if (entry.type === "message" && entry.message) return entry.message;
  if (entry.type === "custom_message") return { role: "custom", customType: entry.customType, content: entry.content, display: entry.display };
  if (entry.type === "branch_summary") return { role: "branchSummary", summary: entry.summary };
  return undefined;
}

/** Messages after the last compaction's kept entry; a missing or empty kept id restarts right after that compaction. */
function collectLiveMessages(branch: readonly LooseEntry[]): LiveMessage[] {
  let compactionIndex = -1;
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    if (branch[index]!.type === "compaction") { compactionIndex = index; break; }
  }
  const keptId = compactionIndex >= 0 ? branch[compactionIndex]!.firstKeptEntryId : undefined;
  let start = 0;
  if (compactionIndex >= 0) {
    const keptIndex = keptId ? branch.findIndex((entry) => entry.id === keptId) : -1;
    start = keptIndex >= 0 ? keptIndex : compactionIndex + 1;
  }
  const live: LiveMessage[] = [];
  for (const entry of branch.slice(start)) {
    if (entry.type === "compaction") continue;
    const message = toLiveMessage(entry);
    if (message) live.push({ id: entry.id, message });
  }
  return live;
}

function buildCut(live: readonly LiveMessage[], keepUserTurns: number): Cut {
  if (live.length <= 2) return { ok: false };
  const compactAll = (fellBackToCompactAll: boolean): Cut => ({ ok: true, messages: live.map((item) => item.message), firstKeptEntryId: "", compactAll: true, fellBackToCompactAll });
  const keep = Math.max(0, Math.floor(keepUserTurns));
  if (keep === 0) return compactAll(false);
  const userIndices = live.flatMap((item, index) => (item.message.role === "user" ? [index] : []));
  const target = userIndices.length - keep;
  const cutIndex = target >= 0 ? userIndices[target]! : -1;
  // No safe boundary: summarize everything; the empty kept id makes the next cut start after this compaction.
  if (cutIndex <= 0) return compactAll(true);
  return { ok: true, messages: live.slice(0, cutIndex).map((item) => item.message), firstKeptEntryId: live[cutIndex]!.id, compactAll: false, fellBackToCompactAll: false };
}

function tailTokens(live: readonly LiveMessage[], from: number, charsPerToken: number): number {
  let chars = 0;
  for (const item of live.slice(from)) chars += estimateMessageContentChars(item.message.content);
  return estimateTokensFromChars(chars, charsPerToken);
}

/** vcc-ko `resolveSmartKeepUserTurns`: keep more turns while the kept tail stays small. */
function smartKeepUserTurns(live: readonly LiveMessage[], charsPerToken: number): number {
  const tokensFor = (keep: number): number | undefined => {
    const cut = buildCut(live, keep);
    if (!cut.ok || cut.compactAll) return undefined;
    return tailTokens(live, live.findIndex((item) => item.id === cut.firstKeptEntryId), charsPerToken);
  };
  const base = tokensFor(1);
  if (base === undefined || base > MIN_SMART_TAIL_TOKENS) return 1;
  const totalUserTurns = live.filter((item) => item.message.role === "user").length;
  let selected = 1;
  for (let keep = 2; keep <= totalUserTurns; keep += 1) {
    const tokens = tokensFor(keep);
    if (tokens === undefined || tokens > MAX_SMART_TAIL_TOKENS) break;
    selected = keep;
  }
  return selected;
}

/** vcc-ko `findBudgetCutIndex`: the newest boundary whose tail reaches the budget, never on a tool result. */
function budgetCutIndex(live: readonly LiveMessage[], charsPerToken: number): number {
  let tokens = 0;
  let crossed = -1;
  for (let index = live.length - 1; index >= 0; index -= 1) {
    tokens += estimateMessageContentTokens(live[index]!.message.content, charsPerToken);
    if (tokens >= MAX_SMART_TAIL_TOKENS) { crossed = index; break; }
  }
  if (crossed < 0) return -1;
  for (let index = Math.max(crossed, 1); index < live.length; index += 1) {
    if (live[index]!.message.role !== "toolResult") return index;
  }
  return -1;
}

/** vcc-ko `applyTailBudget`: rescue a cut with no user anchor, or one whose kept tail is far over budget. */
function withTailBudget(live: readonly LiveMessage[], cut: Cut, charsPerToken: number): Cut {
  if (!cut.ok) return cut;
  const budgetCut = (index: number): Cut => ({ ok: true, messages: live.slice(0, index).map((item) => item.message), firstKeptEntryId: live[index]!.id, compactAll: false, fellBackToCompactAll: false });
  if (cut.compactAll) {
    if (!cut.fellBackToCompactAll) return cut;
    const index = budgetCutIndex(live, charsPerToken);
    return index < 0 ? cut : budgetCut(index);
  }
  const tailStart = cut.messages.length;
  if (tailTokens(live, tailStart, charsPerToken) <= MAX_SMART_TAIL_TOKENS * OVERSIZED_TAIL_FACTOR) return cut;
  const index = budgetCutIndex(live, charsPerToken);
  return index <= tailStart ? cut : budgetCut(index);
}

// ── Summarizer input ─────────────────────────────────────────────────────────

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part: unknown) => (part && typeof part === "object" && (part as { type?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string" ? [(part as { text: string }).text] : []))
    .join("\n");
}

/**
 * What the summarizer reads for main messages: the user's words, notices as notices, and no
 * bootstrap turn (or the `OK` that answers it). Images are dropped: a summary cannot keep them.
 */
export function mainSummarizerMessages(messages: readonly LooseMessage[]): CompactionMessage[] {
  const view: CompactionMessage[] = [];
  let skipBootstrapReply = false;
  for (const message of messages) {
    if (message.role === "user") {
      const text = messageText(message.content);
      skipBootstrapReply = isMainBootstrapText(text);
      const read = skipBootstrapReply ? undefined : mainUserMessageText(text);
      if (!read) continue;
      view.push(read.role === "user"
        ? ({ role: "user", content: read.text, timestamp: typeof message.timestamp === "number" ? message.timestamp : Date.now() } as Message)
        : { role: "custom", customType: NOTICE_CUSTOM_TYPE, content: read.text });
      continue;
    }
    if (skipBootstrapReply && message.role === "assistant") { skipBootstrapReply = false; continue; }
    skipBootstrapReply = false;
    view.push(message as CompactionMessage);
  }
  return view;
}

function withoutHistoryNote(summary: string): string {
  return summary.split(MAIN_HISTORY_NOTE).join("").trim();
}

/** A summary to merge into: the last compaction's, else the memo the bootstrap carried from the previous session. */
function previousSummaryOf(branch: readonly LooseEntry[], fromCompaction: string | undefined): string | undefined {
  if (fromCompaction?.trim()) return withoutHistoryNote(fromCompaction);
  for (const entry of branch) {
    if (entry.type !== "message" || entry.message?.role !== "user") continue;
    const text = messageText(entry.message.content);
    if (!isMainBootstrapText(text)) return undefined;
    const memo = carriedEpochSummary(text);
    const carried = memo ? memoConversationSummary(memo) : undefined;
    return carried ? withoutHistoryNote(carried) || undefined : undefined;
  }
  return undefined;
}

function previousStateOf(branch: readonly LooseEntry[]): CompactionState | undefined {
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index]!;
    const details = entry.details as { compactor?: unknown; state?: unknown } | undefined;
    if (entry.type === "compaction" && details?.compactor === COMPACTOR) return readCompactionState(details.state);
  }
  return undefined;
}

interface MainSummaryInput {
  branch: readonly LooseEntry[];
  messages: readonly LooseMessage[];
  previousSummary?: string;
  cwd?: string;
  fileOps?: { readFiles: string[]; modifiedFiles: string[] };
  charsPerToken: number;
}

function compileMainSummary(input: MainSummaryInput): { summary: string; state: CompactionState } | undefined {
  const messages = mainSummarizerMessages(input.messages);
  // Intent is rebuilt from every user turn on the branch, as vcc-ko does, not only this window's.
  const userTurns = mainSummarizerMessages(input.branch.flatMap((entry) => (entry.type === "message" && entry.message?.role === "user" ? [entry.message] : [])))
    .filter((message): message is Message => message.role === "user");
  const previousState = previousStateOf(input.branch);
  const { summary, state } = compileRankedWithState({
    messages,
    sourceIndices: messages.map(() => undefined),
    userMessages: userTurns,
    userSourceIndices: userTurns.map(() => undefined),
    ...(input.previousSummary ? { previousSummary: input.previousSummary } : {}),
    ...(previousState ? { previousState } : {}),
    pathDisplay: { root: input.cwd, home: homedir() },
    ...(input.fileOps ? { fileOps: input.fileOps } : {}),
    ranking: {
      maxBriefChars: Math.round(RANKED_BRIEF_BUDGET_TOKENS * input.charsPerToken),
      maxBriefCharsCeiling: Math.round(RANKED_BRIEF_CEILING_TOKENS * input.charsPerToken),
      briefCharsPerBlock: Math.round(RANKED_BRIEF_TOKENS_PER_BLOCK * input.charsPerToken),
    },
  });
  // vcc's note points at the plugin's `session_recall`, which may not be installed; Picky's history tool always is.
  const text = stripRecallNotes(summary).trim();
  return text ? { summary: `${text}\n\n${MAIN_HISTORY_NOTE}`, state } : undefined;
}

// ── Compaction hook ──────────────────────────────────────────────────────────

/** The main session's `session_before_compact` answer. Exported for tests. */
export function mainCompactionResult(event: Pick<SessionBeforeCompactEvent, "preparation" | "branchEntries" | "reason" | "willRetry">, cwd: string | undefined): SessionBeforeCompactResult | undefined {
  const branch = looseEntries(event.branchEntries);
  const live = collectLiveMessages(branch);
  const liveChars = live.reduce((sum, item) => sum + estimateMessageContentChars(item.message.content), 0);
  const { charsPerToken } = calibrateCharsPerToken(liveChars + (event.preparation.previousSummary?.length ?? 0), event.preparation.tokensBefore);
  const cut = withTailBudget(live, buildCut(live, smartKeepUserTurns(live, charsPerToken)), charsPerToken);
  if (!cut.ok) {
    // Too little to summarize. An overflow still has to shrink the context, so Pi's own compaction does it.
    return event.reason === "overflow" || event.willRetry ? undefined : { cancel: true };
  }
  const { fileOps } = event.preparation;
  const compiled = compileMainSummary({
    branch,
    messages: cut.messages,
    previousSummary: previousSummaryOf(branch, event.preparation.previousSummary),
    cwd,
    fileOps: { readFiles: [...fileOps.read], modifiedFiles: [...fileOps.written, ...fileOps.edited] },
    charsPerToken,
  });
  if (!compiled) return event.reason === "overflow" || event.willRetry ? undefined : { cancel: true };
  return {
    compaction: {
      summary: compiled.summary,
      firstKeptEntryId: cut.firstKeptEntryId,
      tokensBefore: event.preparation.tokensBefore,
      details: {
        compactor: COMPACTOR,
        version: 3,
        producer: "picky-main",
        sections: summarySections(compiled.summary),
        sourceMessageCount: cut.messages.length,
        previousSummaryUsed: Boolean(event.preparation.previousSummary),
        reason: event.reason,
        willRetry: event.willRetry,
        state: compiled.state,
      },
    },
  };
}

/**
 * Registered after the user's extensions, and Pi keeps the last handler's compaction, so this
 * answer wins over an installed vcc-ko plugin or any other compactor for the main session.
 */
export function createPickyMainCompactionExtension(): InlineExtension {
  return {
    name: PICKY_MAIN_COMPACTION_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      pi.on("session_before_compact", (event, ctx) => mainCompactionResult(event, ctx.cwd));
    },
  };
}

// ── Rollover ─────────────────────────────────────────────────────────────────

/**
 * Summarizes a whole main session file, everything since its last compaction merged into that
 * compaction's summary, for the memo Picky carries into a new session. Reads the file only.
 */
export async function summarizeMainSessionFile(sessionFile: string): Promise<string | undefined> {
  let entries: FileEntry[];
  try {
    entries = parseSessionEntries(await readFile(sessionFile, "utf8"));
    migrateSessionEntries(entries);
  } catch {
    return undefined;
  }
  const cwd = entries.find((entry) => entry.type === "session")?.cwd;
  const branch = looseEntries(currentBranch(entries.filter((entry): entry is SessionEntry => entry.type !== "session")));
  const lastCompaction = [...branch].reverse().find((entry) => entry.type === "compaction");
  const live = collectLiveMessages(branch);
  const previousSummary = previousSummaryOf(branch, lastCompaction?.summary);
  if (live.length === 0) return previousSummary;
  return compileMainSummary({ branch, messages: live.map((item) => item.message), previousSummary, cwd, charsPerToken: DEFAULT_CHARS_PER_TOKEN })?.summary ?? previousSummary;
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
