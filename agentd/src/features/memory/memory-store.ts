import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Reads and edits the persistent memories of the curated Memory Layer
 * extension (`@ryan_nookpi/pi-extension-memory-layer`). The on-disk contract is
 * ported from its 0.6.0 `storage.ts`; see PROVENANCE.md. Writers share one
 * per-scope lock file with the extension, keep topic Markdown in the 0.3.3
 * `@entry` format, store tiers in the versioned sidecar, and rebuild
 * `MEMORY.md`, so a running extension and this store can alternate safely.
 *
 * Session-scoped `agent` memories live in Pi session entries, not on disk, and
 * are out of scope here.
 */

export type MemoryScope = "user" | "project";
export type MemoryTier = "profile" | "log" | "note";

export const MEMORY_TIERS: readonly MemoryTier[] = ["profile", "log", "note"];

export interface MemoryEntry {
  /** Same 12-character ID that `memory_recall` reports, so both surfaces name one entry alike. */
  memoryId: string;
  scope: MemoryScope;
  projectId: string | null;
  topic: string;
  title: string;
  content: string;
  tier: MemoryTier;
}

export interface MemoryProject {
  projectId: string;
  displayName: string;
}

export interface MemorySnapshot {
  baseDir: string;
  entries: MemoryEntry[];
  projects: MemoryProject[];
  /** Paths relative to `baseDir` that exist but could not be read. Readable entries are still listed. */
  readErrors: string[];
}

export interface MemoryDraft {
  scope: MemoryScope;
  projectId?: string | null;
  topic: string;
  title: string;
  content: string;
  tier: MemoryTier;
}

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

export function memoryEntryId(scope: MemoryScope, projectId: string | null, topic: string, title: string, content: string): string {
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
const INDEX_FILE = "MEMORY.md";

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
    const isV2 = line.startsWith(ENTRY_V2_MARKER_PREFIX) && line.endsWith(ENTRY_MARKER_SUFFIX);
    const isLegacy = line.startsWith(ENTRY_MARKER_PREFIX) && line.endsWith(ENTRY_MARKER_SUFFIX);
    if (isV2 || isLegacy) {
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

export class MemoryFileStore {
  constructor(private readonly options: { baseDir?: () => string } = {}) {}

  get baseDir(): string {
    return (this.options.baseDir ?? defaultMemoryBaseDir)();
  }

  async list(): Promise<MemorySnapshot> {
    const baseDir = this.baseDir;
    const readErrors: string[] = [];
    const entries: MemoryEntry[] = [];
    const projects: MemoryProject[] = [];
    const record = (target: string, error: unknown) => {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return;
      readErrors.push(path.relative(baseDir, target) || ".");
    };

    entries.push(...(await this.readScope({ scope: "user", projectId: null }, record)));
    const projectsDir = path.join(baseDir, "projects");
    let names: string[] = [];
    try {
      const dirents = await fs.readdir(projectsDir, { withFileTypes: true });
      names = dirents.filter((dirent) => dirent.isDirectory() && PROJECT_ID_PATTERN.test(dirent.name)).map((dirent) => dirent.name).sort();
    } catch (error) {
      record(projectsDir, error);
    }
    for (const projectId of names) {
      const projectEntries = await this.readScope({ scope: "project", projectId }, record);
      if (projectEntries.length === 0) continue;
      projects.push({ projectId, displayName: projectDisplayName(projectId) });
      entries.push(...projectEntries);
    }
    return { baseDir, entries, projects, readErrors };
  }

  /** Creates a memory, or replaces `replacingMemoryId` with the draft (possibly in another scope or topic). */
  async save(draft: MemoryDraft, replacingMemoryId?: string): Promise<MemoryEntry> {
    const target = this.validate(draft);
    if (!replacingMemoryId) {
      await this.withLocks([target.location], async () => {
        const file = await this.readTopic(target.location, target.topic);
        this.ensureUniqueTitle(file.entries, target.entry.title, null);
        file.entries.push(target.entry);
        await this.writeTopic(target.location, target.topic, file);
        await this.rebuildIndex(target.location);
      });
      return this.toEntry(target.location, target.topic, target.entry);
    }

    const source = await this.find(replacingMemoryId);
    await this.withLocks([source, target.location], async () => {
      const sourceFile = await this.readTopic(source, source.topic);
      const index = this.indexOf(sourceFile.entries, source, source.topic, replacingMemoryId);
      // Topic files are matched case-insensitively: on default macOS volumes `Tooling.md` and `tooling.md` are one file.
      const sameFile = sameLocation(source, target.location) && source.topic.toLowerCase() === target.topic;
      if (sameFile) {
        this.ensureUniqueTitle(sourceFile.entries, target.entry.title, index);
        sourceFile.entries[index] = target.entry;
        await this.writeTopic(source, source.topic, sourceFile);
        await this.rebuildIndex(source);
        return;
      }
      // Write the new copy before removing the old one, so a failure never loses the memory.
      const targetFile = await this.readTopic(target.location, target.topic);
      this.ensureUniqueTitle(targetFile.entries, target.entry.title, null);
      targetFile.entries.push(target.entry);
      await this.writeTopic(target.location, target.topic, targetFile);
      sourceFile.entries.splice(index, 1);
      await this.writeTopic(source, source.topic, sourceFile);
      await this.rebuildIndex(target.location);
      if (!sameLocation(source, target.location)) await this.rebuildIndex(source);
    });
    return this.toEntry(target.location, target.topic, target.entry);
  }

  async delete(memoryId: string): Promise<void> {
    const source = await this.find(memoryId);
    await this.withLocks([source], async () => {
      const file = await this.readTopic(source, source.topic);
      file.entries.splice(this.indexOf(file.entries, source, source.topic, memoryId), 1);
      await this.writeTopic(source, source.topic, file);
      await this.rebuildIndex(source);
    });
  }

  // ── internals ──

  private validate(draft: MemoryDraft): { location: Location; topic: string; entry: TopicEntry } {
    const title = draft.title.trim();
    const content = draft.content.trim();
    if (!title) throw new MemoryStoreError("invalid", "A memory needs a title.");
    if (/[\r\n]/.test(title)) throw new MemoryStoreError("invalid", "A memory title must be a single line.");
    if (title.length > MAX_TITLE_LENGTH) throw new MemoryStoreError("invalid", `A memory title can be at most ${MAX_TITLE_LENGTH} characters.`);
    if (!content) throw new MemoryStoreError("invalid", "A memory needs content.");
    if (!MEMORY_TIERS.includes(draft.tier)) throw new MemoryStoreError("invalid", `Unknown memory tier: ${String(draft.tier)}`);
    let projectId: string | null = null;
    if (draft.scope === "project") {
      projectId = draft.projectId?.trim() ?? "";
      if (!PROJECT_ID_PATTERN.test(projectId)) throw new MemoryStoreError("invalid", "A project memory needs a valid project ID.");
    } else if (draft.scope !== "user") {
      throw new MemoryStoreError("invalid", `Unknown memory scope: ${String(draft.scope)}`);
    }
    const topic = sanitizeTopic(draft.topic.trim().replace(/\.md$/i, "").trim() || "general");
    // `memory.md` is `MEMORY.md` on case-insensitive volumes: saving it would overwrite the index.
    if (topic.toLowerCase() === "memory") throw new MemoryStoreError("invalid", "A topic can't be named memory: that file is the index.");
    return { location: { scope: draft.scope, projectId }, topic, entry: { title, content, tier: draft.tier } };
  }

  private async find(memoryId: string): Promise<Location & { topic: string }> {
    const entry = (await this.list()).entries.find((candidate) => candidate.memoryId === memoryId);
    if (!entry) throw new MemoryStoreError("notFound", "This memory was changed or removed elsewhere. Refresh and try again.");
    return { scope: entry.scope, projectId: entry.projectId, topic: entry.topic };
  }

  private indexOf(entries: TopicEntry[], location: Location, topic: string, memoryId: string): number {
    const index = entries.findIndex((entry) => memoryEntryId(location.scope, location.projectId, topic, entry.title, entry.content) === memoryId);
    if (index === -1) throw new MemoryStoreError("notFound", "This memory was changed or removed elsewhere. Refresh and try again.");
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

  private scopeDir(location: Location): string {
    return location.scope === "project"
      ? path.join(this.baseDir, "projects", location.projectId ?? "")
      : path.join(this.baseDir, "user");
  }

  private async readScope(location: Location, record: (target: string, error: unknown) => void): Promise<MemoryEntry[]> {
    const dir = this.scopeDir(location);
    let topics: string[];
    try {
      topics = (await fs.readdir(dir)).filter((name) => name.endsWith(".md") && name !== INDEX_FILE).map((name) => name.slice(0, -3)).sort();
    } catch (error) {
      record(dir, error);
      return [];
    }
    const entries: MemoryEntry[] = [];
    for (const topic of topics) {
      try {
        const file = await this.readTopic(location, topic);
        entries.push(...file.entries.map((entry) => this.toEntry(location, topic, entry)));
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

  private async writeTopic(location: Location, topic: string, file: TopicFile): Promise<void> {
    const dir = this.scopeDir(location);
    const topicPath = path.join(dir, `${topic}.md`);
    const metadataPath = path.join(dir, `${topic}${TIER_METADATA_SUFFIX}`);
    if (file.entries.length === 0) {
      await fs.unlink(topicPath).catch(() => {});
      await fs.unlink(metadataPath).catch(() => {});
      return;
    }
    await atomicWrite(topicPath, buildTopicFile(file.heading, file.entries));
    await atomicWrite(metadataPath, `${JSON.stringify(buildTierMetadata(file.entries))}\n`);
  }

  private async rebuildIndex(location: Location): Promise<void> {
    const dir = this.scopeDir(location);
    const topics = (await fs.readdir(dir).catch(() => [] as string[]))
      .filter((name) => name.endsWith(".md") && name !== INDEX_FILE)
      .map((name) => name.slice(0, -3));
    const sections: Array<{ topic: string; titles: string[] }> = [];
    for (const topic of topics) {
      const { entries } = await this.readTopic(location, topic);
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

function sameLocation(a: Location, b: Location): boolean {
  return a.scope === b.scope && a.projectId === b.projectId;
}
