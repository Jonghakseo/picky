import type { MemoryIndexListing } from "./memory-index.js";
import { memoryEntryId, sanitizeTopic, type MemoryDraft, type MemoryEntry, type MemoryRef, type MemorySaveTime, type MemoryTier } from "./memory-store.js";

/**
 * What the memory tools do, without the Pi SDK: `runtime/picky-memory-extension.ts` registers them and passes each
 * call here. Ported from `main.ts`, `inject.ts`, and the search half of `storage.ts` of
 * `@ryan_nookpi/pi-extension-memory-layer` 0.7.0 (see PROVENANCE.md), so the index and the tool replies read the
 * same as before. Picky adds the access records: which entries a session's index listed, and which were read.
 */

export type ToolMemoryScope = "agent" | "user" | "project";

/** A memory as the tools see it. An `agent` memory belongs to one Pi session, named by `projectId`. */
export interface ToolMemory {
  scope: ToolMemoryScope;
  projectId: string | null;
  topic: string;
  title: string;
  content: string;
  tier: MemoryTier;
}

/** The session-scoped memories of the Pi session a tool call runs in. They live in that session's own entries. */
export interface AgentMemorySession {
  /** The Pi session id, or undefined before the session has one. */
  sessionId(): string | undefined;
  load(): ToolMemory[];
  save(memory: Pick<ToolMemory, "topic" | "title" | "content" | "tier">): void;
  remove(memory: ToolMemory): void;
}

export interface MemoryToolContext {
  cwd: string;
  agent: AgentMemorySession;
}

/** The part of `MemoryFileStore` the tools use. */
export interface MemoryToolStore {
  listFor(projectId: string | null): Promise<MemoryEntry[]>;
  saveTimeOf(entry: Pick<MemoryEntry, "scope" | "projectId" | "topic" | "title" | "content">): Promise<MemorySaveTime | undefined>;
  remember(draft: MemoryDraft): Promise<MemoryEntry>;
  delete(memoryId: string): Promise<void>;
  recordIndexed(sessionKey: string, entries: readonly MemoryRef[]): Promise<void>;
  recordRecall(entry: MemoryRef, indexed: boolean): Promise<void>;
}

export interface MemoryFilters {
  scope?: ToolMemoryScope;
  tier?: MemoryTier;
}

type Counts = { scope?: ToolMemoryScope; tier?: MemoryTier; agent: number; user: number; project: number; topics: number };
type Named = { scope: ToolMemoryScope; tier: MemoryTier; topic: string; title: string };

export type MemoryToolDetails =
  | ({ kind: "remember" } & Named)
  | ({ kind: "recall-id" } & Named)
  | { kind: "recall-query"; total: number; matches: Named[] }
  | ({ kind: "recall-index" } & Counts)
  | ({ kind: "memory-list" } & Counts)
  | ({ kind: "forget" } & Named);

export interface MemoryToolResult {
  text: string;
  details: MemoryToolDetails;
}

export interface MemoryToolboxOptions {
  store: MemoryToolStore;
  /** The memory project of a working folder (`memoryProjectIdOfCwd`). */
  projectIdOf: (cwd: string) => Promise<string>;
  now?: () => number;
  log?: (message: string, fields?: Record<string, string | number>) => void;
}

const TIERS: readonly MemoryTier[] = ["profile", "log", "note"];
const MAX_INDEX_LINES = 200;
const MAX_QUERY_RESULTS = 20;
const DAY_MS = 86_400_000;
/** Memories younger than this read without an age note. */
const AGE_NOTE_MIN_DAYS = 2;

function tierRank(tier: MemoryTier): number {
  return TIERS.indexOf(tier);
}

export function toolMemoryId(memory: ToolMemory): string {
  return memoryEntryId(memory.scope, memory.projectId, memory.topic, memory.title, memory.content);
}

/** One instance per runtime handle: it remembers what the current session's index listed. */
export class MemoryToolbox {
  private readonly projects = new Map<string, Promise<string>>();
  /** Persistent entries the files listed at the last turn (what the session reads, once its updates are told), by ID. */
  private indexed = new Set<string>();
  /** The session whose index listing is already recorded, so later turns do not take the memory lock again. */
  private recordedSession: string | undefined;
  private readonly pending = new Set<Promise<void>>();
  private readonly now: () => number;

  constructor(private readonly options: MemoryToolboxOptions) {
    this.now = options.now ?? Date.now;
  }

  /**
   * The memory index as the files have it now: titles only, profile before log before note, at most
   * `MAX_INDEX_LINES` lines, and the `[Memory Layer]` text made of them. `memory-index.ts` decides what a turn
   * sends of it: a session keeps the list it was given, and later changes are told in a message.
   */
  async indexListing(ctx: MemoryToolContext): Promise<MemoryIndexListing> {
    const entries = (await this.reachable(ctx)).sort(
      (a, b) => tierRank(a.tier) - tierRank(b.tier) || a.scope.localeCompare(b.scope) || a.topic.localeCompare(b.topic) || a.title.localeCompare(b.title),
    );
    const listed = entries.slice(0, MAX_INDEX_LINES - 1);
    const lines = listed.map((entry) => `- [${entry.scope}/${entry.tier}] ${entry.topic}/${entry.title}`);

    const persistent = listed.filter(isPersistent);
    this.indexed = new Set(persistent.map(toolMemoryId));
    const sessionKey = ctx.agent.sessionId();
    // The turn does not wait for a counter. A session is counted once, at its first turn with something listed; a
    // failed write (the lock was busy) is tried again on the next turn.
    if (sessionKey && persistent.length > 0 && this.recordedSession !== sessionKey) {
      this.background("memory index not recorded", this.options.store.recordIndexed(sessionKey, persistent).then(() => { this.recordedSession = sessionKey; }));
    }

    if (!entries.length) return { lines, text: "" };
    return {
      lines,
      text: [
        "[Memory Layer]",
        "# Memory Index",
        ...lines,
        ...(entries.length > listed.length ? ["... (truncated, use memory_recall for full details)"] : []),
        "memory_recall returns profile memories before log and note, while keeping only query matches.",
        "Use memory_recall({ query }) to search, then memory_recall({ id }) for full content. Filters accept scope and tier.",
        "When storing, reuse a listed topic where possible. New memories default to tier 'profile'.",
      ].join("\n"),
    };
  }

  async remember(params: { content: string; title?: string; scope: ToolMemoryScope; tier?: MemoryTier; topic?: string }, ctx: MemoryToolContext): Promise<MemoryToolResult> {
    if (!params.content?.trim()) throw new Error("content is empty.");
    const title = params.title?.trim() || truncateTitle(params.content);
    const tier = params.tier ?? "profile";
    let topic = "general";
    const requested = params.topic?.trim();
    if (requested) {
      try {
        topic = sanitizeTopic(requested.replace(/\.md$/i, "").trim());
      } catch {
        throw new Error(`Invalid topic: ${requested}`);
      }
    }
    if (params.scope === "agent") {
      if (!ctx.agent.sessionId()) throw new Error("agent scope requires an active session.");
      for (const existing of ctx.agent.load()) {
        if (existing.topic === topic && existing.title === title) ctx.agent.remove(existing);
      }
      ctx.agent.save({ topic, title, content: params.content, tier });
    } else {
      const projectId = params.scope === "project" ? await this.projectId(ctx.cwd) : null;
      // A hand-named topic file keeps its own name, which the index and later lookups show.
      topic = (await this.options.store.remember({ scope: params.scope, projectId, topic, title, content: params.content, tier })).topic;
    }
    return {
      text: `Memory saved.\nScope: ${params.scope}\nTier: ${tier}\nTopic: ${topic}.md\nTitle: ${title}`,
      details: { kind: "remember", scope: params.scope, tier, topic, title },
    };
  }

  async recall(params: { query?: string; id?: string } & MemoryFilters, ctx: MemoryToolContext): Promise<MemoryToolResult> {
    const entries = await this.reachable(ctx);
    const filters = { scope: params.scope, tier: params.tier };
    if (params.id) return this.recallById(params.id.trim(), entries, filters);
    if (params.query) return recallByQuery(params.query, entries, filters);
    const filtered = entries.filter(matching(filters));
    return { text: formatMemoryIndex(filtered) || "No memories stored.", details: { kind: "recall-index", ...countsOf(filtered, filters) } };
  }

  async forget(params: { id: string }, ctx: MemoryToolContext): Promise<MemoryToolResult> {
    const id = params.id?.trim();
    if (!id) throw new Error("memory_forget requires a non-empty ID from memory_recall.");
    const target = (await this.reachable(ctx)).find((entry) => toolMemoryId(entry) === id);
    if (!target) throw new Error(`Memory not found by ID: ${id}`);
    if (target.scope === "agent") ctx.agent.remove(target);
    else await this.options.store.delete(id);
    return {
      text: `Deleted from ${target.scope}: ${target.topic} / "${target.title}"`,
      details: { kind: "forget", scope: target.scope, tier: target.tier, topic: target.topic, title: target.title },
    };
  }

  async list(params: MemoryFilters, ctx: MemoryToolContext): Promise<MemoryToolResult> {
    const filtered = (await this.reachable(ctx)).filter(matching(params));
    return { text: formatMemoryIndex(filtered) || "No active memories.", details: { kind: "memory-list", ...countsOf(filtered, params) } };
  }

  private async recallById(id: string, entries: ToolMemory[], filters: MemoryFilters): Promise<MemoryToolResult> {
    const entry = entries.filter(matching(filters)).find((candidate) => toolMemoryId(candidate) === id);
    if (!entry) throw new Error(`Memory not found with id and supplied filters: ${id}`);
    let age: string | undefined;
    if (isPersistent(entry)) {
      age = ageNote(await this.options.store.saveTimeOf(entry).catch(() => undefined), this.now());
      this.background("memory recall not recorded", this.options.store.recordRecall(entry, this.indexed.has(id)));
    }
    return {
      text: `[${entry.scope}/${entry.tier}] ${entry.topic}/${entry.title}${age ? `\n${age}` : ""}\n\n${entry.content}`,
      details: { kind: "recall-id", scope: entry.scope, tier: entry.tier, topic: entry.topic, title: entry.title },
    };
  }

  /** The user memories, this folder's project memories, and the session's own. */
  private async reachable(ctx: MemoryToolContext): Promise<ToolMemory[]> {
    const persistent = await this.options.store.listFor(await this.projectId(ctx.cwd));
    return [...persistent.map(({ scope, projectId, topic, title, content, tier }) => ({ scope, projectId, topic, title, content, tier })), ...ctx.agent.load()];
  }

  private projectId(cwd: string): Promise<string> {
    let projectId = this.projects.get(cwd);
    if (!projectId) {
      // The folder name the store uses: anything outside the slug alphabet becomes a hyphen, as in the extension.
      projectId = this.options.projectIdOf(cwd).then((id) => id.replace(/[^a-zA-Z0-9_-]/g, "-"));
      this.projects.set(cwd, projectId);
      projectId.catch(() => { this.projects.delete(cwd); });
    }
    return projectId;
  }

  /** Access records are counters: a failed write is logged and never fails a turn or a tool call. */
  private background(message: string, work: Promise<void>): void {
    const tracked = work
      .catch((error: unknown) => { this.options.log?.(message, { error: error instanceof Error ? error.message : String(error) }); })
      .finally(() => { this.pending.delete(tracked); });
    this.pending.add(tracked);
  }

  /** Resolves once every access record written so far is on disk. */
  async accessRecorded(): Promise<void> {
    while (this.pending.size > 0) await Promise.all(this.pending);
  }
}

function isPersistent(memory: ToolMemory): memory is ToolMemory & MemoryRef {
  return memory.scope !== "agent";
}

function matching(filters: MemoryFilters): (entry: ToolMemory) => boolean {
  return (entry) => (!filters.scope || entry.scope === filters.scope) && (!filters.tier || entry.tier === filters.tier);
}

function countsOf(entries: ToolMemory[], filters: MemoryFilters): Counts {
  return {
    scope: filters.scope,
    tier: filters.tier,
    agent: entries.filter((entry) => entry.scope === "agent").length,
    user: entries.filter((entry) => entry.scope === "user").length,
    project: entries.filter((entry) => entry.scope === "project").length,
    topics: new Set(entries.map((entry) => `${entry.scope}:${entry.topic}`)).size,
  };
}

function truncateTitle(content: string, maxLength = 60): string {
  const firstLine = content.split("\n")[0]?.trim() ?? content.trim();
  return firstLine.length <= maxLength ? firstLine : `${firstLine.slice(0, maxLength - 3)}...`;
}

/** How old a persistent memory is, when it is old enough that its facts may have changed. */
export function ageNote(saved: MemorySaveTime | undefined, now: number): string | undefined {
  if (!saved) return undefined;
  const days = Math.floor((now - saved.savedAt) / DAY_MS);
  if (days < AGE_NOTE_MIN_DAYS) return undefined;
  return `Saved ${saved.approx ? "at least " : ""}${days} days ago. It records what was true then: check facts that change (code, versions, prices, people's roles, schedules) against the current source before relying on them.`;
}

function recallByQuery(query: string, entries: ToolMemory[], filters: MemoryFilters): MemoryToolResult {
  const results = searchMemoryEntries(entries, query, filters);
  const details: MemoryToolDetails = {
    kind: "recall-query",
    total: results.length,
    matches: results.slice(0, 2).map(({ scope, tier, topic, title }) => ({ scope, tier, topic, title })),
  };
  if (results.length === 0) return { text: "No matching memories found.", details };
  const shown = results.slice(0, MAX_QUERY_RESULTS);
  const lines = shown.map((result) => {
    const firstLine = result.content.split("\n")[0] ?? "";
    const snippet = firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine;
    return `- [${toolMemoryId(result)}] [${result.scope}/${result.tier}] ${result.topic}/${result.title}${snippet ? `\n  ${snippet}` : ""}`;
  });
  const header = results.length > shown.length ? `Found ${results.length} memories (showing top ${shown.length}):` : `Found ${results.length} memories:`;
  return { text: `${header}\n\n${lines.join("\n")}\n\nUse memory_recall with id to view full content.`, details };
}

/** Titles grouped by tier, then by scope and topic. */
export function formatMemoryIndex(entries: ToolMemory[]): string {
  const sections: string[] = [];
  for (const tier of TIERS) {
    const grouped = new Map<string, ToolMemory[]>();
    for (const entry of entries) {
      if (entry.tier !== tier) continue;
      const key = `${entry.scope}:${entry.topic}`;
      grouped.set(key, [...(grouped.get(key) ?? []), entry]);
    }
    if (grouped.size === 0) continue;
    const groups = [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, group]) => {
      const [scope, topic] = key.split(":");
      return `[${scope} Memory]\n## ${topic}.md\n${group.sort((a, b) => a.title.localeCompare(b.title)).map((entry) => `- ${entry.title}`).join("\n")}`;
    });
    sections.push(`### ${tier}\n\n${groups.join("\n\n")}`);
  }
  return sections.join("\n\n");
}

function searchTokens(query: string): string[] {
  const split = query.split(/\s+/).map((token) => token.trim()).filter(Boolean);
  const long = split.filter((token) => token.length >= 2);
  return [...new Set(long.length > 0 ? long : split)];
}

/** Whole-query hits weigh most, then each word; a title hit beats a topic hit beats a body hit. */
export function scoreMemorySearchMatch(query: string, target: Pick<ToolMemory, "topic" | "title" | "content">): number {
  const normalized = query.toLowerCase().trim();
  if (!normalized) return 0;
  const topic = target.topic.toLowerCase();
  const title = target.title.toLowerCase();
  const content = target.content.toLowerCase();
  let score = 0;
  if (title.includes(normalized)) score += 10;
  if (topic.includes(normalized)) score += 8;
  if (content.includes(normalized)) score += 6;
  for (const token of searchTokens(normalized)) {
    if (title.includes(token)) score += 3;
    if (topic.includes(token)) score += 2;
    if (content.includes(token)) score += 1;
  }
  return score;
}

/** Matches only, profile before log before note, then by score. */
export function searchMemoryEntries<T extends ToolMemory>(entries: readonly T[], query: string, filters: MemoryFilters = {}): T[] {
  return entries
    .filter(matching(filters))
    .map((entry) => ({ entry, score: scoreMemorySearchMatch(query, entry) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => tierRank(a.entry.tier) - tierRank(b.entry.tier) || b.score - a.score || a.entry.topic.localeCompare(b.entry.topic) || a.entry.title.localeCompare(b.entry.title))
    .map(({ entry }) => entry);
}
