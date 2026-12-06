import { createHash } from "node:crypto";
import { basename, resolve } from "node:path";
import type { PickyAgentSession, PickySessionMessage } from "../protocol.js";

export type PickleStatisticsCategory = "fix" | "research" | "create" | "review" | "unclassified";

export interface PickleClassificationEntry {
  category: PickleStatisticsCategory;
  fingerprint: string;
  classifiedAt: string;
  attempts: number;
}

export interface PickleClassifications {
  version: 1;
  entries: Record<string, PickleClassificationEntry>;
}

export interface PickleStatisticsRecord {
  id: string;
  title: string;
  project: string;
  cwd?: string;
  createdAt: string;
  lastActivityAt: string;
  /** Session status when last seen; badges only count finished work. */
  status?: string;
  followUpCount: number;
  delegationCount: number;
  reviewCount: number;
  category: PickleStatisticsCategory;
  /** Unique files reported as changed or recorded by successful write/edit tools. */
  changedFileCount: number;
  /** Reports, links, and files attached as Pickle results. */
  artifactCount: number;
  toolCallCount: number;
  subagentCount: number;
  /** Sum of each turn's span from instruction to the last agent message. Idle time between turns is excluded. */
  activeDurationMs: number;
  /** Input, output, and cache tokens from this Pickle's own Pi transcript, with the subagent usage recorded in it. */
  totalTokens: number;
}

/**
 * Who spent the tokens: the always-on main agent, a Pickle, a Task worker the main agent delegated to,
 * a cron job that runs without a session, or the memory cleanup.
 */
export type PickleUsageOwner = "main" | "pickle" | "task" | "cron" | "memoryCleanup";

/** One hour of usage inside the last day. Computed per snapshot, never stored. */
export interface PickleRecentUsageSample {
  /** ISO 8601 UTC start of the hour. */
  hourStart: string;
  provider: string;
  model: string;
  project?: string;
  owner?: PickleUsageOwner;
  inputTokens: number;
  outputTokens: number;
  cacheTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface OwnedPiUsageEntry {
  entry: PiUsageEntry;
  owner: PickleUsageOwner;
  project?: string;
}

export interface PickleUsageSample {
  day: string;
  provider: string;
  model: string;
  project?: string;
  /** Set on snapshot samples; stored per-Pickle history omits it. */
  owner?: PickleUsageOwner;
  inputTokens: number;
  outputTokens: number;
  /** Cache read plus cache write tokens. */
  cacheTokens: number;
  /**
   * The two parts of `cacheTokens`. History written before the split was
   * recorded omits both; such samples stay separate so the cache hit rate can
   * leave them out instead of guessing.
   */
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/** An assistant entry's Pi JSONL ID is stable when Pi forks a transcript. */
export interface PiUsageEntry {
  messageId: string;
  timestamp: number | string | undefined;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

const REVIEW_AGENT_PATTERN = /review|verif|challeng|audit|critic/i;
const AGENT_WORK_MESSAGE_KINDS = new Set<PickySessionMessage["kind"]>([
  "agent_text",
  "agent_thinking",
  "agent_question",
  "agent_error",
  "agent_activity",
  "subagent_invocation",
]);

export function projectNameForCwd(cwd: string | undefined, homeDir?: string): string {
  const trimmed = cwd?.trim();
  if (!trimmed || trimmed === "~") return "Picky";
  const normalized = trimmed.replace(/\/+$/, "");
  if (!normalized) return "Picky";
  if (homeDir && normalized === homeDir.replace(/\/+$/, "")) return "Home";
  return basename(normalized) || "Picky";
}

export function pickleStatisticsRecord(
  session: PickyAgentSession,
  classification: PickleClassificationEntry | undefined = undefined,
  options: { homeDir?: string } = {},
): PickleStatisticsRecord {
  const messageJournalAvailable = session.messageJournalAvailable !== false;
  const messages = messageJournalAvailable ? session.messages ?? [] : [];
  const userMessageCount = messages.filter((message) => message.kind === "user_text" && message.originatedBy === "user").length;
  const initialInstruction = messages.find((message) => (
    message.kind === "user_text"
    && (message.originatedBy === "user" || message.originatedBy === "main_agent")
  ));
  const delegationCount = messages.filter((message) => message.kind === "user_text" && message.originatedBy === "main_agent").length;
  const reviewCount = (session.subagentRuns ?? []).filter((run) => REVIEW_AGENT_PATTERN.test(run.agent)).length;

  return {
    id: session.id,
    title: session.title,
    project: projectNameForCwd(session.cwd, options.homeDir),
    ...(session.cwd ? { cwd: session.cwd } : {}),
    createdAt: session.createdAt,
    lastActivityAt: session.updatedAt,
    status: session.status,
    followUpCount: Math.max(0, userMessageCount - (initialInstruction?.originatedBy === "user" ? 1 : 0)),
    delegationCount,
    reviewCount,
    category: classification?.category ?? "unclassified",
    ...resultCounts(session),
    activeDurationMs: activeDurationMs(messages),
    totalTokens: 0,
  };
}

function resultCounts(session: PickyAgentSession): Pick<PickleStatisticsRecord, "changedFileCount" | "artifactCount" | "toolCallCount" | "subagentCount"> {
  return {
    changedFileCount: changedFileCount(session),
    artifactCount: session.artifacts?.length ?? 0,
    toolCallCount: session.tools?.length ?? 0,
    subagentCount: session.subagentRuns?.length ?? 0,
  };
}

function changedFileCount(session: PickyAgentSession): number {
  // Normalize relative/absolute aliases without consulting the current filesystem:
  // changed or deleted files may no longer exist when history is read.
  const key = (path: string) => resolve(session.cwd ?? "/", path);
  const paths = new Set((session.changedFiles ?? []).map((file) => key(file.path)));
  for (const tool of session.tools ?? []) {
    if (tool.status !== "succeeded" || (tool.name !== "write" && tool.name !== "edit")) continue;
    const path = mutationPath(tool.argsPreview);
    if (path) paths.add(key(path));
  }
  return paths.size;
}

function mutationPath(argsPreview: string | undefined): string | undefined {
  if (!argsPreview) return undefined;
  try {
    const args: unknown = JSON.parse(argsPreview);
    if (args && typeof args === "object" && "path" in args && typeof args.path === "string") return args.path;
  } catch {
    // Tool previews often truncate content/edits after a complete leading path.
    // Only accept a full JSON string in the first top-level field; never repair
    // a truncated path or mistake text inside content for an argument.
    const match = /^\s*\{\s*"path"\s*:\s*("(?:[^"\\]|\\.)*")\s*[,}]/.exec(argsPreview);
    if (match) {
      try { return JSON.parse(match[1]!) as string; } catch { /* Invalid JSON escape; no reliable path. */ }
    }
  }
  return undefined;
}

/**
 * A turn starts at a user or main-agent instruction and ends at the last agent
 * message before the next instruction. Waiting for the user between turns is
 * not work, so it never counts.
 */
export function activeDurationMs(messages: readonly PickySessionMessage[]): number {
  let total = 0;
  let turnStart: number | undefined;
  let turnEnd: number | undefined;
  const closeTurn = () => {
    if (turnStart !== undefined && turnEnd !== undefined && turnEnd > turnStart) total += turnEnd - turnStart;
  };
  const ordered = messages
    .map((message) => ({ message, time: Date.parse(message.createdAt) }))
    .filter((entry) => Number.isFinite(entry.time))
    .sort((lhs, rhs) => lhs.time - rhs.time);
  for (const { message, time } of ordered) {
    const isInstruction = message.kind === "user_text"
      && (message.originatedBy === "user" || message.originatedBy === "main_agent");
    if (isInstruction) {
      closeTurn();
      turnStart = time;
      turnEnd = undefined;
    } else if (turnStart !== undefined && AGENT_WORK_MESSAGE_KINDS.has(message.kind)) {
      turnEnd = time;
    }
  }
  closeTurn();
  return total;
}

export function usageSampleTokens(sample: Pick<PickleUsageSample, "inputTokens" | "outputTokens" | "cacheTokens">): number {
  return sample.inputTokens + sample.outputTokens + sample.cacheTokens;
}

export function aggregateUsageSamples(entries: readonly PiUsageEntry[], project: string | undefined): PickleUsageSample[] {
  const totals = new Map<string, PickleUsageSample>();
  for (const entry of entries) {
    const day = localDay(entry.timestamp);
    if (!day) continue;
    const key = [day, entry.provider, entry.model, project ?? ""].join("\u0000");
    const current = totals.get(key) ?? {
      day,
      provider: entry.provider,
      model: entry.model,
      ...(project ? { project } : {}),
      inputTokens: 0,
      outputTokens: 0,
      cacheTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    current.inputTokens += entry.inputTokens;
    // Pi's Usage.reasoning is a breakdown of output, not additional output.
    current.outputTokens += entry.outputTokens;
    current.cacheTokens += entry.cacheReadTokens + entry.cacheWriteTokens;
    current.cacheReadTokens = (current.cacheReadTokens ?? 0) + entry.cacheReadTokens;
    current.cacheWriteTokens = (current.cacheWriteTokens ?? 0) + entry.cacheWriteTokens;
    totals.set(key, current);
  }
  return sortedUsageSamples(totals.values());
}

export function mergeUsageSamples(samples: readonly PickleUsageSample[]): PickleUsageSample[] {
  const totals = new Map<string, PickleUsageSample>();
  for (const sample of samples) {
    const split = hasCacheSplit(sample);
    // Unsplit history never merges into split samples, or its input would
    // silently join the hit-rate denominator.
    const key = [sample.day, sample.provider, sample.model, sample.project ?? "", sample.owner ?? "", split ? "split" : "unsplit"].join("\u0000");
    const current = totals.get(key) ?? {
      day: sample.day,
      provider: sample.provider,
      model: sample.model,
      ...(sample.project ? { project: sample.project } : {}),
      ...(sample.owner ? { owner: sample.owner } : {}),
      inputTokens: 0,
      outputTokens: 0,
      cacheTokens: 0,
      ...(split ? { cacheReadTokens: 0, cacheWriteTokens: 0 } : {}),
    };
    current.inputTokens += sample.inputTokens;
    current.outputTokens += sample.outputTokens;
    current.cacheTokens += sample.cacheTokens;
    if (split) {
      current.cacheReadTokens = (current.cacheReadTokens ?? 0) + (sample.cacheReadTokens ?? 0);
      current.cacheWriteTokens = (current.cacheWriteTokens ?? 0) + (sample.cacheWriteTokens ?? 0);
    }
    totals.set(key, current);
  }
  return sortedUsageSamples(totals.values());
}

const HOUR_MS = 60 * 60 * 1000;
export const RECENT_USAGE_WINDOW_MS = 24 * HOUR_MS;

/** Sums entries from the last 24 hours (up to `nowMs`) by UTC hour, provider, model, project, and owner. */
export function aggregateRecentUsageSamples(entries: readonly OwnedPiUsageEntry[], nowMs: number): PickleRecentUsageSample[] {
  const cutoff = nowMs - RECENT_USAGE_WINDOW_MS;
  const totals = new Map<string, PickleRecentUsageSample>();
  for (const { entry, owner, project } of entries) {
    const time = timestampMs(entry.timestamp);
    if (time === undefined || time <= cutoff || time > nowMs) continue;
    const hourStart = new Date(Math.floor(time / HOUR_MS) * HOUR_MS).toISOString();
    const key = [hourStart, entry.provider, entry.model, project ?? "", owner].join("\u0000");
    const current = totals.get(key) ?? {
      hourStart,
      provider: entry.provider,
      model: entry.model,
      ...(project ? { project } : {}),
      owner,
      inputTokens: 0,
      outputTokens: 0,
      cacheTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    current.inputTokens += entry.inputTokens;
    current.outputTokens += entry.outputTokens;
    current.cacheTokens += entry.cacheReadTokens + entry.cacheWriteTokens;
    current.cacheReadTokens += entry.cacheReadTokens;
    current.cacheWriteTokens += entry.cacheWriteTokens;
    totals.set(key, current);
  }
  return [...totals.values()].sort((lhs, rhs) => (
    lhs.hourStart.localeCompare(rhs.hourStart)
    || lhs.provider.localeCompare(rhs.provider)
    || lhs.model.localeCompare(rhs.model)
    || (lhs.project ?? "").localeCompare(rhs.project ?? "")
    || (lhs.owner ?? "").localeCompare(rhs.owner ?? "")
  ));
}

/** The local calendar day, as usage samples label their day. */
export function localDayOf(timestampMsValue: number): string | undefined {
  return localDay(timestampMsValue);
}

export function classificationFingerprint(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

function sortedUsageSamples(samples: Iterable<PickleUsageSample>): PickleUsageSample[] {
  return [...samples].sort((lhs, rhs) => (
    lhs.day.localeCompare(rhs.day)
    || lhs.provider.localeCompare(rhs.provider)
    || lhs.model.localeCompare(rhs.model)
    || (lhs.project ?? "").localeCompare(rhs.project ?? "")
    || (lhs.owner ?? "").localeCompare(rhs.owner ?? "")
    || Number(hasCacheSplit(lhs)) - Number(hasCacheSplit(rhs))
  ));
}

function hasCacheSplit(sample: PickleUsageSample): boolean {
  return sample.cacheReadTokens !== undefined && sample.cacheWriteTokens !== undefined;
}

function timestampMs(timestamp: PiUsageEntry["timestamp"]): number | undefined {
  const time = typeof timestamp === "number" ? timestamp : typeof timestamp === "string" ? Date.parse(timestamp) : undefined;
  return time !== undefined && Number.isFinite(time) ? time : undefined;
}

function localDay(timestamp: PiUsageEntry["timestamp"]): string | undefined {
  const time = timestampMs(timestamp);
  if (time === undefined) return undefined;
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return undefined;
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}
