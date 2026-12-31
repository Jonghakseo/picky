import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { unusedSuggestion } from "./cleanup-policy.js";
import { MEMORY_LOCK_KINDS, MEMORY_TIERS } from "./types.js";
import type { MemoryDraft, MemoryEntry, MemoryLockKind, MemoryLocks, MemoryProject, MemoryScope, MemorySnapshot, MemoryTier, MemoryUsage } from "./types.js";

/**
 * The persistent memories Picky's agents save and recall (`user` and `project` scopes). The on-disk contract is
 * ported from `storage.ts` of `@ryan_nookpi/pi-extension-memory-layer` 0.7.0; see PROVENANCE.md. Writers share one
 * per-scope lock file with that extension, keep topic Markdown in the 0.3.3 `@entry` format, store tiers and save
 * times in the versioned sidecars, and rebuild `MEMORY.md`, so a Pi CLI that still runs the extension and this
 * store can alternate safely.
 *
 * Picky adds one file the extension does not know: `memory-layer-access.json` in each scope folder, which records
 * how each entry is used (see `MemoryUsage`). The extension only lists `*.md`, so it leaves the file alone.
 *
 * Session-scoped `agent` memories live in Pi session entries, not on disk, and are out of scope here.
 */

export { MEMORY_TIERS } from "./types.js";
export type { MemoryCleanupSuggestion, MemoryDraft, MemoryEntry, MemoryLockKind, MemoryLocks, MemoryProject, MemoryScope, MemorySnapshot, MemoryTier, MemoryUsage } from "./types.js";

export type MemoryStoreErrorCode = "notFound" | "duplicateTitle" | "invalid" | "busy";

export class MemoryStoreError extends Error {
  constructor(readonly code: MemoryStoreErrorCode, message: string) {
    super(message);
    this.name = "MemoryStoreError";
  }
}

/** Mirrors the extension: an explicit default agent directory keeps using `~/.pi/memory`. */
export function defaultMemoryBaseDir(env: NodeJS.ProcessEnv = process.env, homeDir: string = os.homedir()): string {
  const defaultPiDir = path.join(homeDir, ".pi");
  const agentDir = env.PI_CODING_AGENT_DIR?.trim();
  if (!agentDir || path.resolve(agentDir) === path.resolve(defaultPiDir, "agent")) {
    return path.join(defaultPiDir, "memory");
  }
  return path.join(agentDir, "memory");
}

/** Readable label for a project ID derived from a git remote (`github-com-owner-repo` → `owner-repo`). */
export function projectDisplayName(projectId: string): string {
  const stripped = projectId.replace(/^(?:github|gitlab|bitbucket)-(?:com|org)-/, "");
  return stripped || projectId;
}

/** `scope` is `agent` for a session memory, whose `projectId` is the Pi session that owns it. */
export function memoryEntryId(scope: MemoryScope | "agent", projectId: string | null, topic: string, title: string, content: string): string {
  const key = `${scope}:${projectId ?? ""}:${topic}:${title}:${content}`;
  return crypto.createHash("sha256").update(key).digest("hex").slice(0, 12);
}

/** Same slug rules as the extension, so a typed topic lands in the file the extension would use. */
export function sanitizeTopic(topic: string): string {
  const slug = topic
    .replace(/\.\./g, "")
    .replace(/[/\\]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\uAC00-\uD7AF\u3131-\u3163-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50);
  if (!slug) throw new MemoryStoreError("invalid", `Invalid topic name: "${topic}"`);
  return slug;
}

const MAX_TITLE_LENGTH = 200;
const PROJECT_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

// ── File format (ported) ─────────────────────────────────────────────────────

const ENTRY_V2_MARKER_PREFIX = "<!-- memory-layer-entry:v2: ";
const ENTRY_MARKER_PREFIX = "<!-- @entry: ";
const ENTRY_MARKER_SUFFIX = " -->";
const TIER_METADATA_SUFFIX = ".memory-layer-tiers.json";
const TIER_METADATA_VERSION = 1;
// Save times live in their own sidecar so the tier sidecar keeps its version-1 shape. A writer that does not know
// the file leaves it stale; stale keys are harmless because entries are keyed by content.
const TIME_METADATA_SUFFIX = ".memory-layer-times.json";
const TIME_METADATA_VERSION = 1;
const INDEX_FILE = "MEMORY.md";
/** Picky's own file, one per scope folder. Not part of the extension's format. */
const ACCESS_FILE = "memory-layer-access.json";
const ACCESS_VERSION = 1;
/** Sessions remembered per scope so one session counts once, however often its daemon sleeps and wakes. */
const ACCESS_MAX_SESSIONS = 300;

interface TopicEntry {
  title: string;
  content: string;
  tier: MemoryTier;
}

interface TopicFile {
  heading: string;
  entries: TopicEntry[];
}

type TierMetadata = { version: typeof TIER_METADATA_VERSION; entries: Record<string, MemoryTier[]> };

function isMemoryTier(value: unknown): value is MemoryTier {
  return value === "profile" || value === "log" || value === "note";
}

function decodeEntryMetadata(encoded: string): { title: string; tier: MemoryTier } | null {
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as Record<string, unknown>;
    if (typeof parsed.title !== "string" || !isMemoryTier(parsed.tier)) return null;
    return { title: parsed.title, tier: parsed.tier };
  } catch {
    return null;
  }
}

function isEntryMarker(line: string): boolean {
  return (line.startsWith(ENTRY_V2_MARKER_PREFIX) || line.startsWith(ENTRY_MARKER_PREFIX)) && line.endsWith(ENTRY_MARKER_SUFFIX);
}

function parseMarkerFormat(raw: string): TopicFile {
  let heading = "";
  const entries: TopicEntry[] = [];
  let title: string | null = null;
  let tier: MemoryTier = "profile";
  let body: string[] = [];
  for (const line of raw.split("\n")) {
    if (!heading) {
      const h1 = line.match(/^# (.+)$/);
      if (h1) {
        heading = h1[1];
        continue;
      }
    }
    if (isEntryMarker(line)) {
      const isV2 = line.startsWith(ENTRY_V2_MARKER_PREFIX);
      if (title !== null) entries.push({ title, content: body.join("\n").trim(), tier });
      const encoded = line.slice((isV2 ? ENTRY_V2_MARKER_PREFIX : ENTRY_MARKER_PREFIX).length, -ENTRY_MARKER_SUFFIX.length).trim();
      const metadata = isV2 ? decodeEntryMetadata(encoded) : null;
      if (metadata) {
        title = metadata.title;
        tier = metadata.tier;
      } else {
        title = Buffer.from(encoded, "base64").toString("utf8");
        tier = "profile";
      }
      body = [];
      continue;
    }
    if (title !== null) body.push(line);
  }
  if (title !== null) entries.push({ title, content: body.join("\n").trim(), tier });
  return { heading, entries };
}

function parseLegacyFormat(raw: string): TopicFile {
  let heading = "";
  const entries: TopicEntry[] = [];
  let title: string | null = null;
  let body: string[] = [];
  let headingResolved = false;
  for (const line of raw.split("\n")) {
    if (!headingResolved) {
      if (line.trim() === "") continue;
      const h1 = line.match(/^# (.+)$/);
      headingResolved = true;
      if (h1) {
        heading = h1[1];
        continue;
      }
    }
    const h2 = line.match(/^## (.+)$/);
    if (h2) {
      if (title) entries.push({ title, content: body.join("\n").trim(), tier: "profile" });
      title = h2[1];
      body = [];
      continue;
    }
    if (title !== null) body.push(line);
  }
  if (title) entries.push({ title, content: body.join("\n").trim(), tier: "profile" });
  return { heading, entries };
}

export function parseTopicFile(rawInput: string): TopicFile {
  const raw = rawInput.replace(/\r\n/g, "\n");
  return raw.includes(ENTRY_V2_MARKER_PREFIX) || raw.includes(ENTRY_MARKER_PREFIX) ? parseMarkerFormat(raw) : parseLegacyFormat(raw);
}

/** Written in the 0.3.3 marker format so an older writer can round-trip it. */
export function buildTopicFile(heading: string, entries: TopicEntry[]): string {
  const lines = [`# ${heading}`, ""];
  for (const entry of entries) {
    lines.push(`${ENTRY_MARKER_PREFIX}${Buffer.from(entry.title, "utf8").toString("base64")}${ENTRY_MARKER_SUFFIX}`);
    lines.push(entry.content);
    lines.push("");
  }
  return lines.join("\n");
}

function tierKey(entry: Pick<TopicEntry, "title" | "content">): string {
  return crypto.createHash("sha256").update(`${entry.title}\0${entry.content}`).digest("hex");
}

function applyTierMetadata(entries: TopicEntry[], metadata: TierMetadata | null): TopicEntry[] {
  if (!metadata) return entries;
  const offsets = new Map<string, number>();
  return entries.map((entry) => {
    const key = tierKey(entry);
    const offset = offsets.get(key) ?? 0;
    offsets.set(key, offset + 1);
    return { ...entry, tier: metadata.entries[key]?.[offset] ?? entry.tier };
  });
}

function buildTierMetadata(entries: TopicEntry[]): TierMetadata {
  const metadata: TierMetadata = { version: TIER_METADATA_VERSION, entries: {} };
  for (const entry of entries) {
    const key = tierKey(entry);
    (metadata.entries[key] ??= []).push(entry.tier);
  }
  return metadata;
}

function parseTierMetadata(raw: string): TierMetadata | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.version !== TIER_METADATA_VERSION || !parsed.entries || typeof parsed.entries !== "object") return null;
    const entries: Record<string, MemoryTier[]> = {};
    for (const [key, value] of Object.entries(parsed.entries)) {
      if (Array.isArray(value) && value.every(isMemoryTier)) entries[key] = value;
    }
    return { version: TIER_METADATA_VERSION, entries };
  } catch {
    return null;
  }
}

/**
 * When an entry was saved. `approx` means the entry predates save-time records: `savedAt` is then the topic file's
 * modification time from when it was first seen, so the entry is at least that old.
 */
export interface MemorySaveTime {
  savedAt: number;
  approx?: true;
}

function parseTimeMetadata(raw: string | null): Map<string, MemorySaveTime> {
  const times = new Map<string, MemorySaveTime>();
  if (raw === null) return times;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.version !== TIME_METADATA_VERSION || !parsed.entries || typeof parsed.entries !== "object") return times;
    for (const [key, value] of Object.entries(parsed.entries as Record<string, unknown>)) {
      const record = value as Record<string, unknown> | null;
      if (!record || typeof record.savedAt !== "number" || !Number.isFinite(record.savedAt)) continue;
      times.set(key, record.approx === true ? { savedAt: record.savedAt, approx: true } : { savedAt: record.savedAt });
    }
  } catch {
    // An unreadable sidecar is the same as none: entries fall back to the file's modification time.
  }
  return times;
}

/**
 * Save times for the entries a write keeps. Entries this write stamped get that time, other known entries keep
 * theirs, and entries with no record get the topic file's modification time from before the write as a lower bound
 * on their age, so the rewrite does not make them look new. A stamp wins over a recorded time because the sidecar
 * can hold a stale one: a writer that does not know the sidecar (Memory Layer 0.6.0) deletes an entry without it.
 */
function buildTimeMetadata(
  entries: TopicEntry[],
  previous: ReadonlyMap<string, MemorySaveTime>,
  previousFileModifiedAt: number | undefined,
  stamps: ReadonlyMap<string, MemorySaveTime>,
): { version: typeof TIME_METADATA_VERSION; entries: Record<string, MemorySaveTime> } {
  const result: Record<string, MemorySaveTime> = {};
  for (const entry of entries) {
    const key = tierKey(entry);
    if (result[key]) continue;
    const time = stamps.get(key) ?? previous.get(key) ?? (previousFileModifiedAt !== undefined ? { savedAt: previousFileModifiedAt, approx: true as const } : undefined);
    if (time) result[key] = time;
  }
  return { version: TIME_METADATA_VERSION, entries: result };
}

// ── Access records (Picky only) ──────────────────────────────────────────────

/** Times are epoch milliseconds, like the save-time sidecar. */
interface AccessRecord {
  recalls: number;
  lastRecalledAt?: number;
  firstIndexedAt?: number;
  lastIndexedAt?: number;
  indexedSessions: number;
  indexedSinceUse: number;
  usedAfterIndex: number;
  keptAt?: number;
  /** Cleanup locks the user turned on. Absent when none is on. */
  locks?: Partial<Record<MemoryLockKind, true>>;
}

/** Records are keyed by topic and title, so an edited body keeps its history and its locks. */
interface AccessFile {
  sessions: string[];
  topics: Map<string, Map<string, AccessRecord>>;
}

function emptyAccessRecord(): AccessRecord {
  return { recalls: 0, indexedSessions: 0, indexedSinceUse: 0, usedAfterIndex: 0 };
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function time(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function parseAccessFile(raw: string | null): AccessFile {
  const file: AccessFile = { sessions: [], topics: new Map() };
  if (raw === null) return file;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.version !== ACCESS_VERSION) return file;
    if (Array.isArray(parsed.sessions)) file.sessions = parsed.sessions.filter((id): id is string => typeof id === "string");
    for (const [topic, titles] of Object.entries((parsed.topics ?? {}) as Record<string, unknown>)) {
      if (!titles || typeof titles !== "object") continue;
      const records = new Map<string, AccessRecord>();
      for (const [title, value] of Object.entries(titles as Record<string, unknown>)) {
        if (!value || typeof value !== "object") continue;
        const record = value as Record<string, unknown>;
        const parsedRecord: AccessRecord = {
          recalls: count(record.recalls), indexedSessions: count(record.indexedSessions),
          indexedSinceUse: count(record.indexedSinceUse), usedAfterIndex: count(record.usedAfterIndex),
        };
        // Absent times stay absent, so the file never carries nulls.
        const lastRecalledAt = time(record.lastRecalledAt);
        const firstIndexedAt = time(record.firstIndexedAt);
        const lastIndexedAt = time(record.lastIndexedAt);
        const keptAt = time(record.keptAt);
        if (lastRecalledAt !== undefined) parsedRecord.lastRecalledAt = lastRecalledAt;
        if (firstIndexedAt !== undefined) parsedRecord.firstIndexedAt = firstIndexedAt;
        if (lastIndexedAt !== undefined) parsedRecord.lastIndexedAt = lastIndexedAt;
        if (keptAt !== undefined) parsedRecord.keptAt = keptAt;
        const locks = parseLocks(record.locks);
        if (locks) parsedRecord.locks = locks;
        records.set(title, parsedRecord);
      }
      if (records.size > 0) file.topics.set(topic, records);
    }
  } catch {
    // An unreadable access file starts over. Counters are rebuilt by use; cleanup locks in it are lost.
  }
  return file;
}

function parseLocks(value: unknown): AccessRecord["locks"] {
  if (!value || typeof value !== "object") return undefined;
  const on = MEMORY_LOCK_KINDS.filter((kind) => (value as Record<string, unknown>)[kind] === true);
  return on.length > 0 ? Object.fromEntries(on.map((kind) => [kind, true as const])) : undefined;
}

function locksOf(access: AccessRecord | undefined): MemoryLocks | undefined {
  const locks = access?.locks;
  if (!locks) return undefined;
  return { move: locks.move === true, edit: locks.edit === true, delete: locks.delete === true };
}

function serializeAccessFile(file: AccessFile): string {
  const topics = Object.fromEntries([...file.topics].filter(([, records]) => records.size > 0).map(([topic, records]) => [topic, Object.fromEntries(records)]));
  return `${JSON.stringify({ version: ACCESS_VERSION, sessions: file.sessions.slice(-ACCESS_MAX_SESSIONS), topics })}\n`;
}

function iso(ms: number | undefined): string | null {
  return ms === undefined ? null : new Date(ms).toISOString();
}

function usageOf(saved: MemorySaveTime | undefined, access: AccessRecord | undefined): MemoryUsage {
  return {
    savedAt: iso(saved?.savedAt),
    savedAtApprox: saved?.approx === true,
    lastRecalledAt: iso(access?.lastRecalledAt),
    recallCount: access?.recalls ?? 0,
    trackedSince: iso(access?.firstIndexedAt),
    lastIndexedAt: iso(access?.lastIndexedAt),
    indexedSessionCount: access?.indexedSessions ?? 0,
    indexedSinceUseCount: access?.indexedSinceUse ?? 0,
    usedAfterIndexCount: access?.usedAfterIndex ?? 0,
    keptAt: iso(access?.keptAt),
  };
}

function buildIndex(sections: Array<{ topic: string; titles: string[] }>): string {
  const lines = ["# Memory Index", ""];
  for (const section of sections) {
    lines.push(`## ${section.topic}.md`);
    for (const title of section.titles) lines.push(`- ${title}`);
    lines.push("");
  }
  return lines.join("\n");
}

function slugToHeading(slug: string): string {
  return slug
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

// ── Locking and atomic writes (same protocol as the extension) ──────────────

const LOCK_TTL_MS = 30_000;
const LOCK_RETRY_MS = 50;
const LOCK_MAX_RETRIES = 10;

async function acquireLock(lockPath: string): Promise<() => Promise<void>> {
  for (let attempt = 0; attempt < LOCK_MAX_RETRIES; attempt++) {
    try {
      const handle = await fs.open(lockPath, "wx");
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, ts: new Date().toISOString() }), "utf8");
      } catch (writeError) {
        await fs.unlink(lockPath).catch(() => {});
        throw writeError;
      } finally {
        await handle.close().catch(() => {});
      }
      return async () => {
        await fs.unlink(lockPath).catch(() => {});
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
      const stats = await fs.stat(lockPath).catch(() => null);
      if (!stats || Date.now() - stats.mtimeMs > LOCK_TTL_MS) {
        await fs.unlink(lockPath).catch(() => {});
        continue;
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
  }
  throw new MemoryStoreError("busy", "Memory files are being written by another session. Try again shortly.");
}

async function atomicWrite(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.tmp_${crypto.randomBytes(4).toString("hex")}`);
  try {
    await fs.writeFile(tmp, content, "utf8");
    await fs.rename(tmp, filePath);
  } catch (error) {
    await fs.unlink(tmp).catch(() => {});
    throw error;
  }
}

async function readIfPresent(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw error;
  }
}

// ── Store ────────────────────────────────────────────────────────────────────

interface Location {
  scope: MemoryScope;
  projectId: string | null;
}

/** Enough of an entry to find its access record. */
export type MemoryRef = Pick<MemoryEntry, "scope" | "projectId" | "topic" | "title">;

/**
 * A draft as the store writes it (trimmed, with its topic as a slug), or the `invalid` error it is refused with.
 * `replacing` is the memory the draft edits: it stays in its topic file, whatever that is called, unless the draft names another.
 */
export function validateMemoryDraft(draft: MemoryDraft, replacing?: Location & { topic: string }): { location: Location; topic: string; entry: TopicEntry } {
  const title = draft.title.trim();
  // Topic files are read with LF line endings, and the ID and tier are keyed by what is read.
  const content = draft.content.replace(/\r+\n/g, "\n").trim();
  if (!title) throw new MemoryStoreError("invalid", "A memory needs a title.");
  if (/[\r\n]/.test(title)) throw new MemoryStoreError("invalid", "A memory title must be a single line.");
  if (title.length > MAX_TITLE_LENGTH) throw new MemoryStoreError("invalid", `A memory title can be at most ${MAX_TITLE_LENGTH} characters.`);
  if (!content) throw new MemoryStoreError("invalid", "A memory needs content.");
  // Read back, the line would start another memory.
  if (content.split("\n").some(isEntryMarker)) throw new MemoryStoreError("invalid", "A memory's content can't contain a topic file's entry marker line (<!-- @entry: ... -->). Pass one memory's text, not a topic file.");
  if (!MEMORY_TIERS.includes(draft.tier)) throw new MemoryStoreError("invalid", `Unknown memory tier: ${String(draft.tier)}`);
  let projectId: string | null = null;
  if (draft.scope === "project") {
    projectId = draft.projectId?.trim() ?? "";
    if (!PROJECT_ID_PATTERN.test(projectId)) throw new MemoryStoreError("invalid", "A project memory needs a valid project ID.");
  } else if (draft.scope !== "user") {
    throw new MemoryStoreError("invalid", `Unknown memory scope: ${String(draft.scope)}`);
  }
  const location: Location = { scope: draft.scope, projectId };
  const topic = topicOf(draft.topic, replacing && sameLocation(replacing, location) ? replacing.topic : undefined);
  // `memory.md` is `MEMORY.md` on case-insensitive volumes: saving it would overwrite the index.
  if (topic.toLowerCase() === "memory") throw new MemoryStoreError("invalid", "A topic can't be named memory: that file is the index.");
  return { location, topic, entry: { title, content, tier: draft.tier } };
}

function topicOf(typed: string, current: string | undefined): string {
  if (typed === current) return typed;
  const slug = sanitizeTopic(typed.trim().replace(/\.md$/i, "").trim() || "general");
  // Topic files are matched case-insensitively: on default macOS volumes `Tooling.md` and `tooling.md` are one file.
  return current?.toLowerCase() === slug ? current : slug;
}

type ReadErrorRecorder = (target: string, error: unknown) => void;

const ignoreReadErrors: ReadErrorRecorder = () => {};

export class MemoryFileStore {
  constructor(private readonly options: { baseDir?: () => string; now?: () => number } = {}) {}

  get baseDir(): string {
    return (this.options.baseDir ?? defaultMemoryBaseDir)();
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /** Every memory on this Mac with its usage, for the Hub and memory cleanup. */
  async list(): Promise<MemorySnapshot> {
    const baseDir = this.baseDir;
    const readErrors: string[] = [];
    const entries: MemoryEntry[] = [];
    const projects: MemoryProject[] = [];
    const record: ReadErrorRecorder = (target, error) => {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return;
      readErrors.push(path.relative(baseDir, target) || ".");
    };

    entries.push(...(await this.readScope({ scope: "user", projectId: null }, record, true)));
    const projectsDir = path.join(baseDir, "projects");
    let names: string[] = [];
    try {
      const dirents = await fs.readdir(projectsDir, { withFileTypes: true });
      names = dirents.filter((dirent) => dirent.isDirectory() && PROJECT_ID_PATTERN.test(dirent.name)).map((dirent) => dirent.name).sort();
    } catch (error) {
      record(projectsDir, error);
    }
    for (const projectId of names) {
      const projectEntries = await this.readScope({ scope: "project", projectId }, record, true);
      if (projectEntries.length === 0) continue;
      projects.push({ projectId, displayName: projectDisplayName(projectId) });
      entries.push(...projectEntries);
    }
    return { baseDir, entries, projects, readErrors };
  }

  /**
   * What one session can reach: the user memories, and one project's when it has a project. Read every turn for the
   * memory index, so it skips usage and anything unreadable.
   */
  async listFor(projectId: string | null): Promise<MemoryEntry[]> {
    const entries = await this.readScope({ scope: "user", projectId: null }, ignoreReadErrors, false);
    if (projectId !== null && PROJECT_ID_PATTERN.test(projectId)) {
      entries.push(...(await this.readScope({ scope: "project", projectId }, ignoreReadErrors, false)));
    }
    return entries;
  }

  /** When `entry` was saved, or the latest it can have been (`approx`). Undefined when its topic file is gone. */
  async saveTimeOf(entry: Pick<MemoryEntry, "scope" | "projectId" | "topic" | "title" | "content">): Promise<MemorySaveTime | undefined> {
    const dir = this.scopeDir(entry);
    const known = parseTimeMetadata(await readIfPresent(path.join(dir, `${entry.topic}${TIME_METADATA_SUFFIX}`)).catch(() => null)).get(tierKey(entry));
    if (known) return known;
    const modifiedAt = await fileModifiedAt(path.join(dir, `${entry.topic}.md`));
    return modifiedAt === undefined ? undefined : { savedAt: modifiedAt, approx: true };
  }

  /** Creates a memory, or replaces `replacingMemoryId` with the draft (possibly in another scope or topic). */
  async save(draft: MemoryDraft, replacingMemoryId?: string): Promise<MemoryEntry> {
    const source = replacingMemoryId ? await this.lookUp(replacingMemoryId) : undefined;
    const target = validateMemoryDraft(draft, source);
    const stamp = () => new Map([[tierKey(target.entry), { savedAt: this.now() }]]);
    if (!replacingMemoryId) {
      return this.withLocks([target.location], async () => {
        const topic = await this.existingTopic(target.location, target.topic);
        const file = await this.readTopic(target.location, topic);
        this.ensureUniqueTitle(file.entries, target.entry.title, null);
        file.entries.push(target.entry);
        await this.writeTopic(target.location, topic, file, stamp());
        await this.forgetAccess(target.location, topic, target.entry.title);
        await this.rebuildIndex(target.location);
        return this.toEntry(target.location, topic, target.entry);
      });
    }

    if (!source) throw notFoundError();
    return this.withLocks([source, target.location], async () => {
      const topic = await this.existingTopic(target.location, target.topic);
      const sourceFile = await this.readTopic(source, source.topic);
      const index = this.indexOf(sourceFile.entries, source, source.topic, replacingMemoryId);
      const original = sourceFile.entries[index]!;
      const rewritten = original.title !== target.entry.title || original.content !== target.entry.content;
      if (sameLocation(source, target.location) && source.topic === topic) {
        this.ensureUniqueTitle(sourceFile.entries, target.entry.title, index);
        sourceFile.entries[index] = target.entry;
        // A change of importance alone keeps the time the memory was saved.
        await this.writeTopic(source, source.topic, sourceFile, rewritten ? stamp() : undefined);
        await this.moveAccess({ ...source, title: original.title }, { ...source, title: target.entry.title }, rewritten);
        await this.rebuildIndex(source);
        return this.toEntry(source, topic, target.entry);
      }
      // Write the new copy before removing the old one, so a failure never loses the memory.
      const targetFile = await this.readTopic(target.location, topic);
      this.ensureUniqueTitle(targetFile.entries, target.entry.title, null);
      targetFile.entries.push(target.entry);
      // A plain move keeps the time it was saved; a rewrite is a new save.
      const carried = rewritten ? undefined : await this.saveTimeOf(this.toEntry(source, source.topic, original));
      await this.writeTopic(target.location, topic, targetFile, carried ? new Map([[tierKey(target.entry), carried]]) : stamp());
      sourceFile.entries.splice(index, 1);
      await this.writeTopic(source, source.topic, sourceFile);
      await this.moveAccess({ ...source, title: original.title }, { ...target.location, topic, title: target.entry.title }, rewritten);
      await this.rebuildIndex(target.location);
      if (!sameLocation(source, target.location)) await this.rebuildIndex(source);
      return this.toEntry(target.location, topic, target.entry);
    });
  }

  /**
   * What `memory_remember` does: a memory with this title in the topic is replaced, otherwise the draft is added.
   * Several entries already sharing the title (legacy files) are refused, as the extension refuses them.
   */
  async remember(draft: MemoryDraft): Promise<MemoryEntry> {
    const target = validateMemoryDraft(draft);
    return this.withLocks([target.location], async () => {
      const topic = await this.existingTopic(target.location, target.topic);
      const file = await this.readTopic(target.location, topic);
      const matches = file.entries.flatMap((entry, index) => (entry.title === target.entry.title ? [index] : []));
      if (matches.length > 1) {
        throw new MemoryStoreError("duplicateTitle", `Duplicate memory title in ${draft.scope}/${topic}: "${target.entry.title}". Resolve by ID before updating.`);
      }
      const replaced = matches.length === 1 ? file.entries[matches[0]!] : undefined;
      if (replaced) file.entries[matches[0]!] = target.entry;
      else file.entries.push(target.entry);
      const unchanged = replaced?.content === target.entry.content;
      await this.writeTopic(target.location, topic, file, unchanged ? undefined : new Map([[tierKey(target.entry), { savedAt: this.now() }]]));
      if (!replaced) {
        await this.forgetAccess(target.location, topic, target.entry.title);
      } else if (!unchanged) {
        const ref = { ...target.location, topic, title: target.entry.title };
        await this.moveAccess(ref, ref, true);
      }
      await this.rebuildIndex(target.location);
      return this.toEntry(target.location, topic, target.entry);
    });
  }

  async delete(memoryId: string): Promise<void> {
    const source = await this.lookUp(memoryId);
    if (!source) throw notFoundError();
    await this.withLocks([source], async () => {
      const file = await this.readTopic(source, source.topic);
      const index = this.indexOf(file.entries, source, source.topic, memoryId);
      const [removed] = file.entries.splice(index, 1);
      await this.writeTopic(source, source.topic, file);
      if (removed && !file.entries.some((entry) => entry.title === removed.title)) {
        await this.editAccess(source, (access) => { access.topics.get(source.topic)?.delete(removed.title); });
      }
      await this.rebuildIndex(source);
    });
  }

  // ── Access records ──

  /**
   * A session's memory index listed these entries. Counted once per session and scope: a later call with the same
   * `sessionKey` changes nothing, so entries saved mid-session are first counted by the next session.
   */
  async recordIndexed(sessionKey: string, entries: readonly MemoryRef[]): Promise<void> {
    const at = this.now();
    for (const [location, refs] of groupByLocation(entries)) {
      await this.withLocks([location], () => this.editAccess(location, (access) => {
        if (access.sessions.includes(sessionKey)) return false;
        access.sessions.push(sessionKey);
        for (const ref of refs) {
          const record = recordFor(access, ref);
          record.firstIndexedAt ??= at;
          record.lastIndexedAt = at;
          record.indexedSessions += 1;
          record.indexedSinceUse += 1;
        }
        return true;
      }));
    }
  }

  /** An agent read the full entry. `indexed`: the session's index had listed it. */
  async recordRecall(entry: MemoryRef, indexed: boolean): Promise<void> {
    const at = this.now();
    await this.withLocks([entry], () => this.editAccess(entry, (access) => {
      const record = recordFor(access, entry);
      record.recalls += 1;
      record.lastRecalledAt = at;
      record.indexedSinceUse = 0;
      if (indexed) record.usedAfterIndex += 1;
    }));
  }

  /** The user declined to delete these when cleanup recommended it: their idle time starts over. Returns how many exist. */
  async keep(memoryIds: readonly string[]): Promise<number> {
    const wanted = new Set(memoryIds);
    const targets = (await this.list()).entries.filter((entry) => wanted.has(entry.memoryId));
    const at = this.now();
    for (const [location, refs] of groupByLocation(targets)) {
      await this.withLocks([location], () => this.editAccess(location, (access) => {
        for (const ref of refs) {
          const record = recordFor(access, ref);
          record.keptAt = at;
          record.indexedSinceUse = 0;
        }
      }));
    }
    return targets.length;
  }

  /**
   * Replaces the cleanup locks of one memory. They live in its access record, so they follow it through a rename or
   * a move made here, and go when it is deleted.
   */
  async setLocks(memoryId: string, locks: MemoryLocks): Promise<MemoryEntry> {
    const target = (await this.list()).entries.find((entry) => entry.memoryId === memoryId);
    if (!target) throw notFoundError();
    const next = parseLocks(locks);
    await this.withLocks([target], () => this.editAccess(target, (access) => {
      const record = recordFor(access, target);
      if (next) record.locks = next;
      else delete record.locks;
    }));
    const entry: MemoryEntry = { ...target };
    const applied = locksOf({ ...emptyAccessRecord(), ...(next ? { locks: next } : {}) });
    if (applied) entry.locks = applied;
    else delete entry.locks;
    return entry;
  }

  /** Call inside the scope's lock. `edit` returns false to leave the file untouched. */
  private async editAccess(location: Location, edit: (access: AccessFile) => boolean | void): Promise<void> {
    const filePath = path.join(this.scopeDir(location), ACCESS_FILE);
    const access = parseAccessFile(await readIfPresent(filePath).catch(() => null));
    if (edit(access) === false) return;
    await atomicWrite(filePath, serializeAccessFile(access));
  }

  /**
   * A new entry starts without history. A record can be left under its title by an entry a writer that does not
   * know the access file deleted (the Memory Layer extension in a Pi CLI). Call inside the scope's lock.
   */
  private async forgetAccess(location: Location, topic: string, title: string): Promise<void> {
    await this.editAccess(location, (access) => access.topics.get(topic)?.delete(title) === true);
  }

  /** Carries an entry's record to its new title, topic, or scope. A rewritten entry starts its unread count over. */
  private async moveAccess(from: Location & { topic: string; title: string }, to: Location & { topic: string; title: string }, rewritten: boolean): Promise<void> {
    let record: AccessRecord | undefined;
    await this.editAccess(from, (access) => {
      record = access.topics.get(from.topic)?.get(from.title);
      if (!record) return false;
      access.topics.get(from.topic)?.delete(from.title);
      if (rewritten) record.indexedSinceUse = 0;
      if (sameLocation(from, to)) recordsFor(access, to.topic).set(to.title, record);
      return true;
    });
    const carried = record;
    if (carried && !sameLocation(from, to)) await this.editAccess(to, (access) => { recordsFor(access, to.topic).set(to.title, carried); });
  }

  // ── internals ──

  private async lookUp(memoryId: string): Promise<(Location & { topic: string }) | undefined> {
    const entry = (await this.list()).entries.find((candidate) => candidate.memoryId === memoryId);
    return entry && { scope: entry.scope, projectId: entry.projectId, topic: entry.topic };
  }

  private indexOf(entries: TopicEntry[], location: Location, topic: string, memoryId: string): number {
    const index = entries.findIndex((entry) => memoryEntryId(location.scope, location.projectId, topic, entry.title, entry.content) === memoryId);
    if (index === -1) throw notFoundError();
    return index;
  }

  private ensureUniqueTitle(entries: TopicEntry[], title: string, ignoredIndex: number | null): void {
    if (entries.some((entry, index) => index !== ignoredIndex && entry.title === title)) {
      throw new MemoryStoreError("duplicateTitle", `A memory titled "${title}" already exists in this topic.`);
    }
  }

  private toEntry(location: Location, topic: string, entry: TopicEntry): MemoryEntry {
    return {
      memoryId: memoryEntryId(location.scope, location.projectId, topic, entry.title, entry.content),
      scope: location.scope,
      projectId: location.projectId,
      topic,
      ...entry,
    };
  }

  /**
   * The name of the topic file a write to `topic` lands in. A default macOS volume ignores case and Unicode form in file names, so
   * a hand-named `Tooling.md` is the file `tooling` opens; IDs and access records must use the name the folder lists.
   * Call inside the scope's lock.
   */
  private async existingTopic(location: Location, topic: string): Promise<string> {
    const dir = this.scopeDir(location);
    const wanted = `${topic}.md`;
    const names = await fs.readdir(dir);
    if (names.includes(wanted)) return topic;
    const listed = names.find((name) => name.endsWith(".md") && name.normalize("NFC").toLowerCase() === wanted);
    // On a case-sensitive volume the wanted name opens nothing: the two are different topics.
    if (!listed || (await fileModifiedAt(path.join(dir, wanted))) === undefined) return topic;
    return listed.slice(0, -3);
  }

  private scopeDir(location: Location): string {
    return location.scope === "project"
      ? path.join(this.baseDir, "projects", location.projectId ?? "")
      : path.join(this.baseDir, "user");
  }

  private async readScope(location: Location, record: ReadErrorRecorder, withUsage: boolean): Promise<MemoryEntry[]> {
    const dir = this.scopeDir(location);
    let topics: string[];
    try {
      topics = (await fs.readdir(dir)).filter((name) => name.endsWith(".md") && name !== INDEX_FILE).map((name) => name.slice(0, -3)).sort();
    } catch (error) {
      record(dir, error);
      return [];
    }
    const access = withUsage ? parseAccessFile(await readIfPresent(path.join(dir, ACCESS_FILE)).catch(() => null)) : undefined;
    const now = this.now();
    const entries: MemoryEntry[] = [];
    for (const topic of topics) {
      try {
        const file = await this.readTopic(location, topic);
        if (!access) {
          entries.push(...file.entries.map((entry) => this.toEntry(location, topic, entry)));
          continue;
        }
        const times = parseTimeMetadata(await readIfPresent(path.join(dir, `${topic}${TIME_METADATA_SUFFIX}`)).catch(() => null));
        const modifiedAt = await fileModifiedAt(path.join(dir, `${topic}.md`));
        for (const entry of file.entries) {
          const saved = times.get(tierKey(entry)) ?? (modifiedAt === undefined ? undefined : { savedAt: modifiedAt, approx: true as const });
          const record = access.topics.get(topic)?.get(entry.title);
          const usage = usageOf(saved, record);
          const cleanup = unusedSuggestion(entry.tier, usage, now);
          const locks = locksOf(record);
          entries.push({ ...this.toEntry(location, topic, entry), usage, ...(cleanup ? { cleanup } : {}), ...(locks ? { locks } : {}) });
        }
      } catch (error) {
        record(path.join(dir, `${topic}.md`), error);
      }
    }
    return entries;
  }

  private async readTopic(location: Location, topic: string): Promise<TopicFile> {
    const dir = this.scopeDir(location);
    const raw = await readIfPresent(path.join(dir, `${topic}.md`));
    if (raw === null) return { heading: slugToHeading(topic), entries: [] };
    const parsed = parseTopicFile(raw);
    const metadataRaw = await readIfPresent(path.join(dir, `${topic}${TIER_METADATA_SUFFIX}`)).catch(() => null);
    return {
      heading: parsed.heading || slugToHeading(topic),
      entries: applyTierMetadata(parsed.entries, metadataRaw === null ? null : parseTierMetadata(metadataRaw)),
    };
  }

  /** `stamps`: save times for entries this write saved, by tier key. Entries with a recorded time keep it. */
  private async writeTopic(location: Location, topic: string, file: TopicFile, stamps: ReadonlyMap<string, MemorySaveTime> = new Map()): Promise<void> {
    const dir = this.scopeDir(location);
    const topicPath = path.join(dir, `${topic}.md`);
    const metadataPath = path.join(dir, `${topic}${TIER_METADATA_SUFFIX}`);
    const timesPath = path.join(dir, `${topic}${TIME_METADATA_SUFFIX}`);
    if (file.entries.length === 0) {
      await fs.unlink(topicPath).catch(() => {});
      await fs.unlink(metadataPath).catch(() => {});
      await fs.unlink(timesPath).catch(() => {});
      return;
    }
    const times = buildTimeMetadata(file.entries, parseTimeMetadata(await readIfPresent(timesPath).catch(() => null)), await fileModifiedAt(topicPath), stamps);
    await atomicWrite(topicPath, buildTopicFile(file.heading, file.entries));
    await atomicWrite(metadataPath, `${JSON.stringify(buildTierMetadata(file.entries))}\n`);
    await atomicWrite(timesPath, `${JSON.stringify(times)}\n`);
  }

  private async rebuildIndex(location: Location): Promise<void> {
    const dir = this.scopeDir(location);
    const topics = (await fs.readdir(dir).catch(() => [] as string[]))
      .filter((name) => name.endsWith(".md") && name !== INDEX_FILE)
      .map((name) => name.slice(0, -3));
    const sections: Array<{ topic: string; titles: string[] }> = [];
    for (const topic of topics) {
      // The memory is already written here, so another topic that cannot be read must not fail the operation.
      const entries = await this.readTopic(location, topic).then((file) => file.entries, () => []);
      if (entries.length) sections.push({ topic, titles: entries.map((entry) => entry.title) });
    }
    await atomicWrite(path.join(dir, INDEX_FILE), buildIndex(sections));
  }

  /** Locks each distinct scope directory in path order, the extension's lock file per scope. */
  private async withLocks<T>(locations: Location[], run: () => Promise<T>): Promise<T> {
    const dirs = [...new Set(locations.map((location) => this.scopeDir(location)))].sort();
    const releases: Array<() => Promise<void>> = [];
    try {
      for (const dir of dirs) {
        await fs.mkdir(dir, { recursive: true });
        releases.push(await acquireLock(path.join(dir, `${INDEX_FILE}.lock`)));
      }
      return await run();
    } finally {
      for (const release of releases.reverse()) await release();
    }
  }
}

function notFoundError(): MemoryStoreError {
  return new MemoryStoreError("notFound", "This memory was changed or removed elsewhere. Refresh and try again.");
}

function sameLocation(a: Location, b: Location): boolean {
  return a.scope === b.scope && a.projectId === b.projectId;
}

function groupByLocation<T extends MemoryRef>(refs: readonly T[]): Array<[Location, T[]]> {
  const groups = new Map<string, [Location, T[]]>();
  for (const ref of refs) {
    const key = `${ref.scope}:${ref.projectId ?? ""}`;
    const group = groups.get(key) ?? [{ scope: ref.scope, projectId: ref.projectId }, []];
    group[1].push(ref);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function recordsFor(access: AccessFile, topic: string): Map<string, AccessRecord> {
  let records = access.topics.get(topic);
  if (!records) {
    records = new Map();
    access.topics.set(topic, records);
  }
  return records;
}

function recordFor(access: AccessFile, ref: MemoryRef): AccessRecord {
  const records = recordsFor(access, ref.topic);
  let record = records.get(ref.title);
  if (!record) {
    record = emptyAccessRecord();
    records.set(ref.title, record);
  }
  return record;
}

async function fileModifiedAt(filePath: string): Promise<number | undefined> {
  try {
    return (await fs.stat(filePath)).mtimeMs;
  } catch {
    return undefined;
  }
}
