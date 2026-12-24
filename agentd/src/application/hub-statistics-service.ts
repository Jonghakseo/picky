import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import type { Dirent } from "node:fs";
import { mkdir, readFile, readdir, rm, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { renameWithRetry } from "../platform/atomic-file.js";
import { PickyMainAgentStateSchema, type PickyAgentSession } from "../protocol.js";
import { parseStoredSession } from "../session-store.js";
import {
  aggregateRecentUsageSamples,
  aggregateUsageSamples,
  RECENT_USAGE_WINDOW_MS,
  mergeUsageSamples,
  pickleStatisticsRecord,
  projectNameForCwd,
  type OwnedPiUsageEntry,
  type PickleClassifications,
  type PickleRecentUsageSample,
  type PickleStatisticsRecord,
  type PickleUsageOwner,
  type PickleUsageSample,
  type PiUsageEntry,
  type UsageCostEstimator,
  withEstimatedCost,
} from "../domain/pickle-statistics.js";
import { logAgentd } from "../local-log.js";
import { MEETING_TASKS_DIRECTORY, SCHEDULED_TASKS_DIRECTORY } from "../domain/task-record.js";
import {
  clearHistoryClassifications,
  EMPTY_HUB_STATISTICS_HISTORY,
  mergeHubStatisticsHistory,
  mergeOtherUsage,
  parseHubStatisticsHistory,
  recordedOtherUsageSamples,
  type HistoryMergeResult,
  type HubStatisticsHistory,
  type LiveOtherUsage,
} from "./hub-statistics-history.js";
import { memoryCleanupUsageJournalPath } from "./memory-cleanup-usage-journal.js";

export interface HubStatisticsSnapshot {
  generatedAt: string;
  records: PickleStatisticsRecord[];
  usageSamples: PickleUsageSample[];
  /** The last 24 hours by hour, computed for this snapshot and never stored. */
  recentUsageSamples?: PickleRecentUsageSample[];
  pendingClassificationCount: number;
  /** Explicit user consent for sending bounded Pickle metadata to a model. */
  classificationEnabled: boolean;
}

export interface HubStatisticsServiceLike {
  snapshot(): Promise<HubStatisticsSnapshot>;
  reset(): Promise<HubStatisticsSnapshot>;
  configureClassification(enabled: boolean): Promise<HubStatisticsSnapshot>;
}

interface CachedPiSessionUsage {
  mtimeMs: number;
  size: number;
  entries: PiUsageEntry[];
}

interface PersistedPiUsageDerivedRecord {
  version: 1;
  sourcePath: string;
  mtimeMs: number;
  size: number;
  entries: PiUsageEntry[];
}

export interface HubStatisticsServiceOptions {
  /** Test-only parser boundary. Production uses the streamed JSONL parser below. */
  parsePiUsageJsonl?: (filePath: string) => Promise<PiUsageEntry[]>;
  /** File reads and deletions, replaceable to observe cache reads or inject unlink failures. */
  fileSystem?: HubStatisticsFileSystem;
  /**
   * Pi agent directories whose `cron/runs/<job>/<run>.session.jsonl` transcripts count as cron usage.
   * Missing directories count as none. Defaults to none, so a test never reads the developer's own runs.
   */
  cronAgentDirs?: readonly string[];
  /** The API list price of usage whose reply recorded no cost. Without it such usage has no cost. */
  estimateCostUsd?: UsageCostEstimator;
  now?: () => number;
}

export interface HubStatisticsFileSystem {
  readFile(path: string, encoding: "utf8"): Promise<string>;
  unlink(path: string): Promise<void>;
}

interface UsageSource {
  filePath: string;
  project: string;
  /** Stable tie breaker when more than one Picky record owns one transcript. */
  owner: string;
  kind: PickleUsageOwner;
  /** Set for a Pickle's own transcript. */
  sessionId?: string;
  /** A main-agent transcript from before a rollover: read for the last day only, since history keeps its totals. */
  previousMain?: true;
}

interface LoadedUsage {
  /** The current main-agent transcript's usage, which belongs to no Pickle. */
  main?: { transcriptPath: string; samples: PickleUsageSample[] };
  /** Usage of the Pickle that owns each transcript after message deduplication. */
  samplesBySession: Map<string, PickleUsageSample[]>;
  /** Task and cron usage by transcript path. */
  other: { task: Map<string, PickleUsageSample[]>; cron: Map<string, PickleUsageSample[]> };
  /** Memory cleanup usage from its journal, which is itself the permanent record. */
  memoryCleanup: PickleUsageSample[];
  /** Every counted entry with its owner, for the hourly view. */
  entries: OwnedPiUsageEntry[];
}

export interface ClassificationState {
  generation: number;
  classifications: PickleClassifications;
  enabled: boolean;
}

interface ClassificationSettings {
  version: 1;
  classificationEnabled: boolean;
}

/** Usage no Pickle owns belongs to Picky itself, like the main agent's. */
const TASK_PROJECT = "Picky";
const EMPTY_CLASSIFICATIONS: PickleClassifications = { version: 1, entries: {} };
const DEFAULT_CLASSIFICATION_SETTINGS: ClassificationSettings = { version: 1, classificationEnabled: false };
const MAX_PI_USAGE_CACHE_ENTRIES = 64;
/** Cron runs are read while their transcript changed this recently; older ones are already in history or past any view. */
const CRON_TRANSCRIPT_WINDOW_MS = 40 * 24 * 60 * 60 * 1000;
const CRON_TRANSCRIPT_SUFFIX = ".session.jsonl";
/** v2 keeps each reply's recorded cost; v1 records lacked it, so they are read again once and their folder removed. */
const PI_USAGE_DERIVED_CACHE_VERSION = "v2";
const RETIRED_PI_USAGE_DERIVED_CACHE_VERSIONS = ["v1"];
const PI_USAGE_DERIVED_RECORD_KEYS = new Set(["version", "sourcePath", "mtimeMs", "size", "entries"]);

export class HubStatisticsService implements HubStatisticsServiceLike {
  private readonly sessionsDir: string;
  private readonly classificationsPath: string;
  private readonly classificationSettingsPath: string;
  private readonly historyPath: string;
  private readonly piUsageDerivedCacheDirectory: string;
  private readonly parsePiUsage: (filePath: string) => Promise<PiUsageEntry[]>;
  private readonly fileSystem: HubStatisticsFileSystem;
  private readonly cronAgentDirs: readonly string[];
  private readonly estimateCostUsd: UsageCostEstimator | undefined;
  private readonly now: () => number;
  private retiredDerivedCachesRemoved = false;
  /** Insertion order is LRU order, with the oldest entry first. */
  private readonly piUsageCache = new Map<string, CachedPiSessionUsage>();
  private readonly piUsageReads = new Map<string, Promise<PiUsageEntry[]>>();
  /** Source paths retained only while an overlapping snapshot still examines them. */
  private readonly piUsageVisibleSources = new Map<string, number>();
  private classificationGeneration = 0;
  private classificationPersistence: Promise<void> = Promise.resolve();
  private historyPersistence: Promise<void> = Promise.resolve();

  constructor(private readonly appSupportDir: string, options: HubStatisticsServiceOptions = {}) {
    this.sessionsDir = join(appSupportDir, "sessions");
    this.classificationsPath = join(appSupportDir, "Statistics", "classifications.json");
    this.classificationSettingsPath = join(appSupportDir, "Statistics", "classification-settings.json");
    this.historyPath = join(appSupportDir, "Statistics", "history.json");
    this.piUsageDerivedCacheDirectory = join(appSupportDir, "Statistics", "pi-usage-cache", PI_USAGE_DERIVED_CACHE_VERSION);
    this.parsePiUsage = options.parsePiUsageJsonl ?? parsePiUsageJsonl;
    this.fileSystem = options.fileSystem ?? { readFile, unlink };
    this.cronAgentDirs = [...new Set((options.cronAgentDirs ?? []).map((dir) => resolve(dir)))];
    this.estimateCostUsd = options.estimateCostUsd;
    this.now = options.now ?? Date.now;
  }

  /**
   * Records the usage of Task transcripts about to be deleted, so totals do not shrink with retention.
   * Resolves once the history holds them; rejects when it could not be written.
   */
  async preserveTaskUsage(sessionFiles: readonly string[]): Promise<void> {
    const live = new Map<string, PickleUsageSample[]>();
    const seenMessageIds = new Set<string>();
    for (const filePath of sessionFiles.map(normalizePiUsageSourcePath).sort()) {
      const entries = (await this.readPiUsage(filePath)).filter((entry) => {
        if (seenMessageIds.has(entry.messageId)) return false;
        seenMessageIds.add(entry.messageId);
        return true;
      });
      live.set(filePath, aggregateUsageSamples(entries, TASK_PROJECT, this.estimateCostUsd));
    }
    await this.enqueueHistoryPersistence(async () => {
      const { history, serialized } = await this.readHistory();
      const otherUsage = mergeOtherUsage(history.otherUsage, { task: live }, this.now());
      const next = JSON.stringify({ ...history, ...(otherUsage ? { otherUsage } : {}) });
      if (next !== serialized) await this.writeHistory(next);
    });
  }

  async snapshot(): Promise<HubStatisticsSnapshot> {
    const [sessions, classifications, settings] = await Promise.all([
      this.loadSessions(),
      this.readClassifications(),
      this.readClassificationSettings(),
    ]);
    return await this.snapshotFor(sessions, classifications, settings.classificationEnabled);
  }

  /**
   * Reset invalidates every in-flight classifier result before serializing the unlink.
   * The returned snapshot is built from the empty state, so a new run cannot make the
   * reset acknowledgement look successful before its clear is observable.
   */
  async reset(): Promise<HubStatisticsSnapshot> {
    this.classificationGeneration += 1;
    await this.enqueueClassificationPersistence(async () => {
      try {
        await this.fileSystem.unlink(this.classificationsPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    });
    await this.enqueueHistoryPersistence(async () => {
      const { history, serialized } = await this.readHistory();
      if (serialized === undefined) return;
      await this.writeHistory(JSON.stringify(clearHistoryClassifications(history)));
    });
    const [sessions, settings] = await Promise.all([this.loadSessions(), this.readClassificationSettings()]);
    return await this.snapshotFor(sessions, EMPTY_CLASSIFICATIONS, settings.classificationEnabled);
  }

  /**
   * Persists explicit consent separately from classifications. Missing or invalid
   * state is deliberately fail-closed, so legacy installs never transmit metadata.
   */
  async configureClassification(enabled: boolean): Promise<HubStatisticsSnapshot> {
    // Complete all potentially failing read work before mutating consent. The
    // server starts a classifier only after this method has resolved.
    const [sessions, classifications] = await Promise.all([this.loadSessions(), this.readClassifications()]);
    const snapshot = await this.snapshotFor(sessions, classifications, enabled);
    this.classificationGeneration += 1;
    await this.enqueueClassificationPersistence(async () => {
      await this.writeClassificationSettings({ version: 1, classificationEnabled: enabled });
    });
    return snapshot;
  }

  async classificationState(): Promise<ClassificationState> {
    const generation = this.classificationGeneration;
    const [classifications, settings] = await Promise.all([this.readClassifications(), this.readClassificationSettings()]);
    return { generation, classifications, enabled: settings.classificationEnabled };
  }

  /**
   * A classifier may only replace the file if it still belongs to the current
   * generation and is still alive when its turn reaches the persistence queue.
   */
  async commitClassifications(
    generation: number,
    classifications: PickleClassifications,
    isCurrent: () => boolean,
  ): Promise<boolean> {
    let committed = false;
    await this.enqueueClassificationPersistence(async () => {
      if (generation !== this.classificationGeneration || !isCurrent()) return;
      await this.writeClassifications(classifications);
      committed = true;
    });
    return committed;
  }

  async loadSessions(): Promise<PickyAgentSession[]> {
    let entries: Dirent<string>[];
    try {
      entries = await readdir(this.sessionsDir, { withFileTypes: true, encoding: "utf8" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }

    const files = entries.flatMap((entry) => {
      if (entry.isFile() && entry.name.endsWith(".json")) return [join(this.sessionsDir, entry.name)];
      if (entry.isDirectory()) return [join(this.sessionsDir, entry.name, `${entry.name}.json`)];
      return [];
    });
    const loaded = await Promise.all(files.map((filePath) => this.readSession(filePath)));
    const byId = new Map<string, PickyAgentSession>();
    for (const session of loaded) {
      if (!session) continue;
      const previous = byId.get(session.id);
      if (!previous || (session.revision ?? 0) > (previous.revision ?? 0)) byId.set(session.id, session);
    }
    return [...byId.values()];
  }

  async readClassifications(): Promise<PickleClassifications> {
    try {
      const raw: unknown = JSON.parse(await this.fileSystem.readFile(this.classificationsPath, "utf8"));
      if (!isClassifications(raw)) throw new Error("invalid classifications schema");
      return raw;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        logAgentd("hub statistics classifications skipped", { path: this.classificationsPath, error: messageOf(error) });
      }
      return { version: 1, entries: {} };
    }
  }

  private async snapshotFor(
    sessions: readonly PickyAgentSession[],
    classifications: PickleClassifications,
    classificationEnabled: boolean,
  ): Promise<HubStatisticsSnapshot> {
    const nowMs = this.now();
    const usage = await this.loadUsage(sessions, nowMs);
    const liveRecords = sessions.map((session) => (
      pickleStatisticsRecord(session, classifications.entries[session.id], { homeDir: homedir() })
    ));
    const merged = await this.recordHistory(liveRecords, usage.samplesBySession, usage.main, { task: usage.other.task, cron: usage.other.cron }, nowMs);
    const liveIds = new Set(liveRecords.map((record) => record.id));
    const records = [
      ...liveRecords.map((record) => merged.history.records[record.id] ?? record),
      // Classifications may be reset after a Pickle is gone; prefer the current entry.
      ...merged.retiredRecords.map((record) => ({
        ...record,
        category: classifications.entries[record.id]?.category ?? record.category,
      })),
    ].sort((lhs, rhs) => rhs.lastActivityAt.localeCompare(lhs.lastActivityAt));
    // Pickle usage comes from history so archived and deleted Pickles still count.
    // History from before costs were kept is priced at its model's list price.
    const usageSamples = mergeUsageSamples([
      ...Object.values(merged.history.mainUsage ?? {}).flat().map((sample) => ({ ...sample, owner: "main" as const })),
      ...Object.values(merged.history.usage).flat().map((sample) => ({ ...sample, owner: "pickle" as const })),
      ...recordedOtherUsageSamples(merged.history, "task").map((sample) => ({ ...sample, owner: "task" as const })),
      ...recordedOtherUsageSamples(merged.history, "cron").map((sample) => ({ ...sample, owner: "cron" as const })),
      ...usage.memoryCleanup.map((sample) => ({ ...sample, owner: "memoryCleanup" as const })),
    ].map((sample) => withEstimatedCost(sample, this.estimateCostUsd)));
    return {
      generatedAt: new Date(nowMs).toISOString(),
      records,
      usageSamples,
      recentUsageSamples: aggregateRecentUsageSamples(usage.entries, nowMs, this.estimateCostUsd),
      // Only Pickles still on disk can be classified.
      pendingClassificationCount: records.filter((record) => liveIds.has(record.id) && record.category === "unclassified").length,
      classificationEnabled,
    };
  }

  /** Read, merge, and persist under one queue so overlapping snapshots never drop a retired Pickle. */
  private async recordHistory(
    liveRecords: readonly PickleStatisticsRecord[],
    usageBySession: ReadonlyMap<string, readonly PickleUsageSample[]>,
    mainUsage: { transcriptPath: string; samples: readonly PickleUsageSample[] } | undefined,
    otherUsage: LiveOtherUsage,
    nowMs: number,
  ): Promise<HistoryMergeResult> {
    let result: HistoryMergeResult | undefined;
    await this.enqueueHistoryPersistence(async () => {
      const { history, serialized } = await this.readHistory();
      result = mergeHubStatisticsHistory(history, liveRecords, usageBySession, mainUsage, otherUsage, nowMs);
      const next = JSON.stringify(result.history);
      if (next === serialized) return;
      try {
        await this.writeHistory(next);
      } catch (error) {
        // Statistics still render from the merged state; the next snapshot retries the write.
        logAgentd("hub statistics history write failed", { path: this.historyPath, error: messageOf(error) });
      }
    });
    return result ?? mergeHubStatisticsHistory(EMPTY_HUB_STATISTICS_HISTORY, liveRecords, usageBySession, mainUsage, otherUsage, nowMs);
  }

  private async readHistory(): Promise<{ history: HubStatisticsHistory; serialized?: string }> {
    try {
      const serialized = await this.fileSystem.readFile(this.historyPath, "utf8");
      return { history: parseHubStatisticsHistory(JSON.parse(serialized)), serialized };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        logAgentd("hub statistics history skipped", { path: this.historyPath, error: messageOf(error) });
      }
      return { history: EMPTY_HUB_STATISTICS_HISTORY };
    }
  }

  private async writeHistory(serialized: string): Promise<void> {
    const directory = join(this.appSupportDir, "Statistics");
    await mkdir(directory, { recursive: true });
    const tempPath = join(directory, `.history.${process.pid}.${randomUUID()}.tmp`);
    try {
      await writeFile(tempPath, serialized, "utf8");
      await renameWithRetry(tempPath, this.historyPath);
    } catch (error) {
      await this.fileSystem.unlink(tempPath).catch(() => undefined);
      throw error;
    }
  }

  private async enqueueHistoryPersistence(operation: () => Promise<void>): Promise<void> {
    const next = this.historyPersistence.then(operation, operation);
    this.historyPersistence = next.catch(() => undefined);
    await next;
  }

  private async readClassificationSettings(): Promise<ClassificationSettings> {
    try {
      const raw: unknown = JSON.parse(await this.fileSystem.readFile(this.classificationSettingsPath, "utf8"));
      if (!isClassificationSettings(raw)) throw new Error("invalid classification settings schema");
      return raw;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        logAgentd("hub statistics classification consent skipped", { path: this.classificationSettingsPath, error: messageOf(error) });
      }
      return DEFAULT_CLASSIFICATION_SETTINGS;
    }
  }

  private async writeClassificationSettings(settings: ClassificationSettings): Promise<void> {
    const directory = join(this.appSupportDir, "Statistics");
    await mkdir(directory, { recursive: true });
    const tempPath = join(directory, `.classification-settings.${process.pid}.${randomUUID()}.tmp`);
    await writeFile(tempPath, JSON.stringify(settings, null, 2), "utf8");
    await renameWithRetry(tempPath, this.classificationSettingsPath);
  }

  private async writeClassifications(classifications: PickleClassifications): Promise<void> {
    const directory = join(this.appSupportDir, "Statistics");
    await mkdir(directory, { recursive: true });
    const tempPath = join(directory, `.classifications.${process.pid}.${randomUUID()}.tmp`);
    await writeFile(tempPath, JSON.stringify(classifications, null, 2), "utf8");
    await renameWithRetry(tempPath, this.classificationsPath);
  }

  private async enqueueClassificationPersistence(operation: () => Promise<void>): Promise<void> {
    const next = this.classificationPersistence.then(operation, operation);
    this.classificationPersistence = next.catch(() => undefined);
    await next;
  }

  private async readSession(filePath: string): Promise<PickyAgentSession | undefined> {
    try {
      return parseStoredSession(JSON.parse(await this.fileSystem.readFile(filePath, "utf8"))).session;
    } catch (error) {
      logAgentd("hub statistics session skipped", { path: filePath, error: messageOf(error) });
      return undefined;
    }
  }

  private async loadUsage(sessions: readonly PickyAgentSession[], nowMs: number): Promise<LoadedUsage> {
    const sources: UsageSource[] = sessions.flatMap((session) => session.piSessionFilePath ? [{
      filePath: normalizePiUsageSourcePath(session.piSessionFilePath),
      project: projectNameForCwd(session.cwd, homedir()),
      owner: `pickle:${session.id}`,
      kind: "pickle" as const,
      sessionId: session.id,
    }] : []);
    const mainSessionPath = await this.readMainAgentSessionPath();
    if (mainSessionPath) sources.push({ filePath: normalizePiUsageSourcePath(mainSessionPath), project: "Picky", owner: "main", kind: "main" });
    sources.push(
      ...await this.previousMainSources(mainSessionPath, nowMs),
      ...await this.taskSources(),
      ...await this.cronSources(nowMs),
    );
    const journalPath = normalizePiUsageSourcePath(memoryCleanupUsageJournalPath(this.appSupportDir));
    // Unlike a transcript, the journal is absent until the first cleanup, which is no reason to touch the cache.
    if (await changedSince(journalPath, 0)) sources.push({ filePath: journalPath, project: TASK_PROJECT, owner: "memoryCleanup", kind: "memoryCleanup" });

    // First choose one deterministic owner per physical transcript. Then deduplicate
    // Pi's stable message IDs across copied fork transcripts.
    const ownedSources = [...new Map(sources
      .sort(compareUsageSources)
      .map((source) => [source.filePath, source] as const)).values()];
    this.retainPiUsageSources(ownedSources);
    try {
      const seenMessageIds = new Set<string>();
      const loaded: LoadedUsage = {
        samplesBySession: new Map(),
        other: { task: new Map(), cron: new Map() },
        memoryCleanup: [],
        entries: [],
      };
      for (const source of ownedSources) {
        const uniqueEntries = (await this.readPiUsage(source.filePath)).filter((entry) => {
          if (seenMessageIds.has(entry.messageId)) return false;
          seenMessageIds.add(entry.messageId);
          return true;
        });
        for (const entry of uniqueEntries) {
          loaded.entries.push({ entry, owner: source.kind, ...(source.project ? { project: source.project } : {}) });
        }
        if (source.previousMain) continue;
        const sourceSamples = aggregateUsageSamples(uniqueEntries, source.project, this.estimateCostUsd);
        switch (source.kind) {
          case "pickle":
            loaded.samplesBySession.set(source.sessionId!, [...(loaded.samplesBySession.get(source.sessionId!) ?? []), ...sourceSamples]);
            break;
          case "main":
            loaded.main = { transcriptPath: source.filePath, samples: sourceSamples };
            break;
          case "task":
          case "cron":
            loaded.other[source.kind].set(source.filePath, sourceSamples);
            break;
          case "memoryCleanup":
            loaded.memoryCleanup.push(...sourceSamples);
            break;
        }
      }
      await this.pruneMissingPiUsageDerivedRecords();
      return loaded;
    } finally {
      this.releasePiUsageSources(ownedSources);
    }
  }

  /** Main transcripts from before a rollover, which the history knows by path, if one changed within the last day. */
  private async previousMainSources(currentPath: string | undefined, nowMs: number): Promise<UsageSource[]> {
    const { history } = await this.readHistory();
    const current = currentPath ? normalizePiUsageSourcePath(currentPath) : undefined;
    const sources: UsageSource[] = [];
    for (const recordedPath of Object.keys(history.mainUsage ?? {})) {
      const filePath = normalizePiUsageSourcePath(recordedPath);
      if (filePath === current || !await changedSince(filePath, nowMs - RECENT_USAGE_WINDOW_MS)) continue;
      sources.push({ filePath, project: "Picky", owner: "main", kind: "main", previousMain: true });
    }
    return sources;
  }

  /** The private transcript of each Task worker that is still on disk. */
  private async taskSources(): Promise<UsageSource[]> {
    const sources: UsageSource[] = [];
    // The main agent's Tasks, the ones that work for meetings, and the ones that run scheduled jobs.
    for (const directory of [join(this.appSupportDir, "main-tasks"), join(this.appSupportDir, MEETING_TASKS_DIRECTORY), join(this.appSupportDir, SCHEDULED_TASKS_DIRECTORY)]) {
      for (const entry of await directoryEntries(directory)) {
        if (!entry.isDirectory()) continue;
        // A Task that never ran has no transcript yet.
        const filePath = normalizePiUsageSourcePath(join(directory, entry.name, "session.jsonl"));
        if (await changedSince(filePath, 0)) sources.push({ filePath, project: TASK_PROJECT, owner: `task:${entry.name}`, kind: "task" });
      }
    }
    return sources;
  }

  /** Cron run transcripts changed recently, under each configured agent directory. */
  private async cronSources(nowMs: number): Promise<UsageSource[]> {
    const sources: UsageSource[] = [];
    for (const agentDir of this.cronAgentDirs) {
      const runsDir = join(agentDir, "cron", "runs");
      for (const job of await directoryEntries(runsDir)) {
        if (!job.isDirectory()) continue;
        for (const run of await directoryEntries(join(runsDir, job.name))) {
          if (!run.isFile() || !run.name.endsWith(CRON_TRANSCRIPT_SUFFIX)) continue;
          const filePath = normalizePiUsageSourcePath(join(runsDir, job.name, run.name));
          if (!await changedSince(filePath, nowMs - CRON_TRANSCRIPT_WINDOW_MS)) continue;
          sources.push({ filePath, project: TASK_PROJECT, owner: `cron:${job.name}`, kind: "cron" });
        }
      }
    }
    return sources;
  }

  private async readMainAgentSessionPath(): Promise<string | undefined> {
    const statePath = join(this.appSupportDir, "picky.json");
    try {
      const state = PickyMainAgentStateSchema.parse(JSON.parse(await this.fileSystem.readFile(statePath, "utf8")));
      return state.sessionFilePath;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        logAgentd("hub statistics main state skipped", { path: statePath, error: messageOf(error) });
      }
      return undefined;
    }
  }

  private async readPiUsage(filePath: string): Promise<PiUsageEntry[]> {
    const normalizedPath = normalizePiUsageSourcePath(filePath);
    const inFlight = this.piUsageReads.get(normalizedPath);
    if (inFlight) return await inFlight;

    const read = this.readPiUsageFresh(normalizedPath);
    this.piUsageReads.set(normalizedPath, read);
    try {
      return await read;
    } finally {
      if (this.piUsageReads.get(normalizedPath) === read) this.piUsageReads.delete(normalizedPath);
    }
  }

  private async readPiUsageFresh(filePath: string): Promise<PiUsageEntry[]> {
    try {
      const fileStat = await stat(filePath);
      const cached = this.piUsageCache.get(filePath);
      if (isPiUsageCacheMatch(cached, fileStat.mtimeMs, fileStat.size)) {
        this.cachePiUsage(filePath, cached);
        return cached.entries;
      }

      const derivedCached = await this.readPiUsageDerived(filePath);
      if (isPiUsageCacheMatch(derivedCached, fileStat.mtimeMs, fileStat.size)) {
        this.cachePiUsage(filePath, derivedCached);
        return derivedCached.entries;
      }

      const entries = await this.parsePiUsage(filePath);
      const value = { mtimeMs: fileStat.mtimeMs, size: fileStat.size, entries };
      this.cachePiUsage(filePath, value);
      await this.writePiUsageDerived(filePath, value);
      return entries;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        await this.removeMissingPiUsageDerived(filePath);
      } else {
        logAgentd("hub statistics Pi session skipped", { path: filePath, error: messageOf(error) });
      }
      return [];
    }
  }

  private cachePiUsage(filePath: string, value: CachedPiSessionUsage): void {
    this.piUsageCache.delete(filePath);
    this.piUsageCache.set(filePath, value);
    while (this.piUsageCache.size > MAX_PI_USAGE_CACHE_ENTRIES) {
      const oldest = this.piUsageCache.keys().next().value;
      if (!oldest) return;
      this.piUsageCache.delete(oldest);
    }
  }

  private async readPiUsageDerived(filePath: string): Promise<CachedPiSessionUsage | undefined> {
    const derivedPath = this.piUsageDerivedPath(filePath);
    try {
      const raw: unknown = JSON.parse(await this.fileSystem.readFile(derivedPath, "utf8"));
      if (!isPersistedPiUsageDerivedRecord(raw) || raw.sourcePath !== filePath) {
        throw new Error("invalid Pi usage derived record");
      }
      return raw;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        logAgentd("hub statistics Pi usage derived record skipped", { path: derivedPath, error: messageOf(error) });
      }
      return undefined;
    }
  }

  private async writePiUsageDerived(filePath: string, value: CachedPiSessionUsage): Promise<void> {
    const derivedPath = this.piUsageDerivedPath(filePath);
    const tempPath = join(this.piUsageDerivedCacheDirectory, `.${piUsageDerivedFileName(filePath)}.${process.pid}.${randomUUID()}.tmp`);
    try {
      await mkdir(this.piUsageDerivedCacheDirectory, { recursive: true });
      const record: PersistedPiUsageDerivedRecord = {
        version: 1,
        sourcePath: filePath,
        ...value,
      };
      await writeFile(tempPath, JSON.stringify(record), "utf8");
      await renameWithRetry(tempPath, derivedPath);
    } catch (error) {
      logAgentd("hub statistics Pi usage derived record write skipped", { path: derivedPath, error: messageOf(error) });
      try {
        await this.fileSystem.unlink(tempPath);
      } catch (cleanupError) {
        const code = (cleanupError as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") {
          logAgentd("hub statistics Pi usage temporary record cleanup skipped", { path: tempPath, error: messageOf(cleanupError) });
        }
      }
    }
  }

  private async removeMissingPiUsageDerived(filePath: string): Promise<void> {
    // An overlapping snapshot may still have this source open or may be about to
    // replace its record, so only the sole visible reader may remove it.
    if ((this.piUsageVisibleSources.get(filePath) ?? 0) > 1) return;
    try {
      await this.fileSystem.unlink(this.piUsageDerivedPath(filePath));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        logAgentd("hub statistics Pi usage derived record removal skipped", { path: filePath, error: messageOf(error) });
      }
    }
  }

  private async pruneMissingPiUsageDerivedRecords(): Promise<void> {
    await this.removeRetiredPiUsageDerivedCaches();
    let entries: Dirent<string>[];
    try {
      entries = await readdir(this.piUsageDerivedCacheDirectory, { withFileTypes: true, encoding: "utf8" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        logAgentd("hub statistics Pi usage derived cache prune skipped", { path: this.piUsageDerivedCacheDirectory, error: messageOf(error) });
      }
      return;
    }

    const visibleFiles = new Set([...this.piUsageVisibleSources.keys()].map(piUsageDerivedFileName));
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json") || visibleFiles.has(entry.name)) continue;
      const derivedPath = join(this.piUsageDerivedCacheDirectory, entry.name);
      const record = await this.readPiUsageDerivedRecordForPruning(derivedPath);
      if (!record || this.piUsageVisibleSources.has(record.sourcePath)) continue;
      try {
        await stat(record.sourcePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT" && !this.piUsageVisibleSources.has(record.sourcePath)) {
          await this.removeMissingPiUsageDerived(record.sourcePath);
        }
      }
    }
  }

  private async removeRetiredPiUsageDerivedCaches(): Promise<void> {
    if (this.retiredDerivedCachesRemoved) return;
    this.retiredDerivedCachesRemoved = true;
    for (const version of RETIRED_PI_USAGE_DERIVED_CACHE_VERSIONS) {
      const directory = join(this.appSupportDir, "Statistics", "pi-usage-cache", version);
      await rm(directory, { recursive: true, force: true }).catch((error: unknown) => {
        logAgentd("hub statistics retired Pi usage cache removal skipped", { path: directory, error: messageOf(error) });
      });
    }
  }

  private async readPiUsageDerivedRecordForPruning(derivedPath: string): Promise<PersistedPiUsageDerivedRecord | undefined> {
    try {
      const raw: unknown = JSON.parse(await this.fileSystem.readFile(derivedPath, "utf8"));
      if (!isPersistedPiUsageDerivedRecord(raw) || this.piUsageDerivedPath(raw.sourcePath) !== derivedPath) {
        throw new Error("invalid Pi usage derived record");
      }
      return raw;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        logAgentd("hub statistics Pi usage derived record prune skipped", { path: derivedPath, error: messageOf(error) });
      }
      return undefined;
    }
  }

  private piUsageDerivedPath(filePath: string): string {
    return join(this.piUsageDerivedCacheDirectory, piUsageDerivedFileName(filePath));
  }

  private retainPiUsageSources(sources: readonly UsageSource[]): void {
    for (const source of sources) {
      this.piUsageVisibleSources.set(source.filePath, (this.piUsageVisibleSources.get(source.filePath) ?? 0) + 1);
    }
  }

  private releasePiUsageSources(sources: readonly UsageSource[]): void {
    for (const source of sources) {
      const count = this.piUsageVisibleSources.get(source.filePath) ?? 0;
      if (count <= 1) this.piUsageVisibleSources.delete(source.filePath);
      else this.piUsageVisibleSources.set(source.filePath, count - 1);
    }
  }
}

export async function parsePiUsageJsonl(filePath: string): Promise<PiUsageEntry[]> {
  const entries: PiUsageEntry[] = [];
  const reader = createInterface({ input: createReadStream(filePath, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of reader) {
    try {
      const parsed: unknown = JSON.parse(line);
      const entry = piUsageEntry(parsed);
      if (entry) entries.push(entry);
    } catch {
      // A partial or malformed transcript line must not make Hub unavailable.
    }
  }
  return entries;
}

/**
 * Usage the subagent provider records in its parent's transcript (`pi.appendUsage()`, kind "subagent") for each
 * assistant message of a child run. The child's own transcript is never a usage source, so this counts it once,
 * under the Pickle that started it. Other kinds (Pi's "cache_warm") are not counted.
 */
const COUNTED_USAGE_ENTRY_KINDS = new Set(["subagent"]);

function piUsageEntry(value: unknown): PiUsageEntry | undefined {
  if (!isRecord(value) || typeof value.id !== "string") return undefined;
  if (value.type === "usage") return recordedUsageEntry(value, value.id);
  if (value.type !== "message" || !isRecord(value.message) || value.message.role !== "assistant") return undefined;
  const message = value.message;
  const usage = isRecord(message.usage) ? message.usage : undefined;
  const provider = stringValue(message.provider);
  const model = stringValue(message.model);
  if (!usage || !provider || !model) return undefined;
  return usageEntryFields(value.id, timestampValue(message.timestamp) ?? timestampValue(value.timestamp), provider, model, usage);
}

function recordedUsageEntry(value: Record<string, unknown>, id: string): PiUsageEntry | undefined {
  if (typeof value.kind !== "string" || !COUNTED_USAGE_ENTRY_KINDS.has(value.kind)) return undefined;
  const usage = isRecord(value.usage) ? value.usage : undefined;
  const provider = stringValue(value.provider);
  const model = stringValue(value.model);
  if (!usage || !provider || !model) return undefined;
  return usageEntryFields(id, timestampValue(value.timestamp), provider, model, usage);
}

function usageEntryFields(
  messageId: string,
  timestamp: PiUsageEntry["timestamp"],
  provider: string,
  model: string,
  usage: Record<string, unknown>,
): PiUsageEntry {
  const tokens = {
    inputTokens: numberValue(usage.input),
    outputTokens: numberValue(usage.output),
    cacheReadTokens: numberValue(usage.cacheRead),
    cacheWriteTokens: numberValue(usage.cacheWrite),
  };
  const costUsd = recordedCostUsd(usage.cost, tokens.inputTokens + tokens.outputTokens + tokens.cacheReadTokens + tokens.cacheWriteTokens);
  return {
    messageId,
    timestamp,
    provider,
    model,
    ...tokens,
    ...(costUsd === undefined ? {} : { costUsd }),
  };
}

/**
 * Pi's `usage.cost.total`, in US dollars. A missing, negative, or non-numeric total counts as unrecorded, and so does
 * 0 for a reply that spent tokens: Pi writes 0 for a model it has no price for (a custom or local provider), which
 * means "unknown", not "free". Such a reply goes to the list-price estimate, which leaves it out when the price is
 * unknown there too.
 */
function recordedCostUsd(cost: unknown, tokens: number): number | undefined {
  if (!isRecord(cost)) return undefined;
  const total = cost.total;
  if (typeof total !== "number" || !Number.isFinite(total) || total < 0) return undefined;
  return total === 0 && tokens > 0 ? undefined : total;
}

async function directoryEntries(directory: string): Promise<Dirent<string>[]> {
  try {
    return await readdir(directory, { withFileTypes: true, encoding: "utf8" });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // A missing or unreadable folder just means that owner has no usage to show.
    if (code !== "ENOENT" && code !== "ENOTDIR") logAgentd("hub statistics folder skipped", { path: directory, error: messageOf(error) });
    return [];
  }
}

async function changedSince(filePath: string, sinceMs: number): Promise<boolean> {
  try {
    return (await stat(filePath)).mtimeMs >= sinceMs;
  } catch {
    return false;
  }
}

function compareUsageSources(lhs: UsageSource, rhs: UsageSource): number {
  return lhs.filePath.localeCompare(rhs.filePath) || lhs.owner.localeCompare(rhs.owner);
}

function isPiUsageCacheMatch(
  value: CachedPiSessionUsage | undefined,
  mtimeMs: number,
  size: number,
): value is CachedPiSessionUsage {
  return Boolean(value && value.mtimeMs === mtimeMs && value.size === size);
}

function normalizePiUsageSourcePath(filePath: string): string {
  return resolve(filePath);
}

function piUsageDerivedFileName(filePath: string): string {
  return `${createHash("sha256").update(filePath).digest("hex")}.json`;
}

function isPersistedPiUsageDerivedRecord(value: unknown): value is PersistedPiUsageDerivedRecord {
  return isRecord(value)
    && hasOnlyKeys(value, PI_USAGE_DERIVED_RECORD_KEYS)
    && value.version === 1
    && typeof value.sourcePath === "string"
    && value.sourcePath === normalizePiUsageSourcePath(value.sourcePath)
    && typeof value.mtimeMs === "number"
    && Number.isFinite(value.mtimeMs)
    && typeof value.size === "number"
    && Number.isFinite(value.size)
    && Array.isArray(value.entries)
    && value.entries.every(isPiUsageEntry);
}

function isPiUsageEntry(value: unknown): value is PiUsageEntry {
  return isRecord(value)
    && typeof value.messageId === "string"
    && (typeof value.timestamp === "number" || typeof value.timestamp === "string" || value.timestamp === undefined)
    && typeof value.provider === "string"
    && typeof value.model === "string"
    && typeof value.inputTokens === "number"
    && Number.isFinite(value.inputTokens)
    && typeof value.outputTokens === "number"
    && Number.isFinite(value.outputTokens)
    && typeof value.cacheReadTokens === "number"
    && Number.isFinite(value.cacheReadTokens)
    && typeof value.cacheWriteTokens === "number"
    && Number.isFinite(value.cacheWriteTokens)
    && isOptionalCost(value.costUsd);
}

function isOptionalCost(value: unknown): boolean {
  return value === undefined || (typeof value === "number" && Number.isFinite(value) && value >= 0);
}

function isClassifications(value: unknown): value is PickleClassifications {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.entries)) return false;
  return Object.values(value.entries).every((entry) => (
    isRecord(entry)
    && isCategory(entry.category)
    && typeof entry.fingerprint === "string"
    && typeof entry.classifiedAt === "string"
    && typeof entry.attempts === "number"
  ));
}

function isClassificationSettings(value: unknown): value is ClassificationSettings {
  return isRecord(value) && value.version === 1 && typeof value.classificationEnabled === "boolean";
}

function isCategory(value: unknown): value is PickleClassifications["entries"][string]["category"] {
  return value === "fix" || value === "research" || value === "create" || value === "review" || value === "unclassified";
}

function hasOnlyKeys(value: Record<string, unknown>, allowedKeys: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => allowedKeys.has(key));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function timestampValue(value: unknown): number | string | undefined {
  return typeof value === "number" || typeof value === "string" ? value : undefined;
}

function numberValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
