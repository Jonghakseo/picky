/**
 * How long phones could have reached this Mac, for the inactivity revocation (docs/remote-pwa-plan.md "보안", decision 28).
 *
 * A device is revoked after 90 days nobody used it. Counted on the calendar, a Mac left switched off for three months
 * revoked every phone the moment it came back, before any of them had a chance to connect. So the gateway counts only the
 * time a phone could have connected: while this gateway runs with the web channel on and remote access not locked. Time the
 * Mac was off, asleep, or had remote access turned off is not counted, and neither is a lock (decision 26).
 *
 * The count is a running total kept in `Remote/reachable-time.json`. It moves forward on a monotonic clock (`performance.now`,
 * which on macOS does not advance while the Mac sleeps and never jumps when the wall clock is set), one tick at a time, and a
 * single tick never adds more than `REACHABLE_MAX_STEP_MS`: a timer held up for hours (a sleeping Mac whose clock did advance,
 * a stalled process) adds at most that. The wall clock is never read for the total, so setting the Mac's date forward does not
 * revoke anything. The total is written every `REACHABLE_SAVE_INTERVAL_MS` and when the gateway stops; a gateway that dies
 * without stopping loses at most that much, which only makes a device last longer.
 */
import { dataPath, ensureDirectory, readJsonFile, writeJsonFileAtomic } from "./storage.js";

export const REACHABLE_TIME_FILE = "reachable-time.json";
/** How often the running total moves. */
export const REACHABLE_TICK_MS = 60_000;
/** One tick adds at most this much, however long it actually took. */
export const REACHABLE_MAX_STEP_MS = 2 * REACHABLE_TICK_MS;
/** How often the total is written to disk while the gateway runs. */
export const REACHABLE_SAVE_INTERVAL_MS = 10 * 60_000;

interface ReachableTimeFile {
  version: 1;
  /** Milliseconds during which phones could reach this gateway, over every run so far. */
  reachableMs: number;
}

export interface ReachableClockOptions {
  dataDir: string;
  /** Whether a phone can connect right now: the web channel on and not locked. */
  reachable: () => boolean;
  /** A monotonic clock in milliseconds. Tests drive it. */
  monotonicNow?: () => number;
  /** `REACHABLE_MAX_STEP_MS` unless a test counts in larger steps. */
  maxStepMs?: number;
}

export class ReachableClock {
  private total = 0;
  private lastTickAt: number;
  private wasReachable = false;
  private savedTotal = 0;
  private lastSaveAt: number;
  private tickTimer?: NodeJS.Timeout;
  private readonly path: string;
  private readonly monotonicNow: () => number;
  private writing: Promise<void> = Promise.resolve();
  /** False until a file was read or written: a missing file is a gateway from before this count (see `firstRun`). */
  private loadedFromDisk = false;

  constructor(private readonly options: ReachableClockOptions) {
    this.path = dataPath(options.dataDir, REACHABLE_TIME_FILE);
    this.monotonicNow = options.monotonicNow ?? (() => performance.now());
    this.lastTickAt = this.monotonicNow();
    this.lastSaveAt = this.lastTickAt;
  }

  /** Reads the total kept by earlier runs. The time between that run and this one is never added. */
  async load(): Promise<void> {
    const file = await readJsonFile<Partial<ReachableTimeFile>>(this.path);
    const saved = file?.reachableMs;
    if (typeof saved === "number" && Number.isFinite(saved) && saved >= 0) {
      this.total = saved;
      this.loadedFromDisk = true;
    }
    this.savedTotal = this.total;
    this.lastTickAt = this.monotonicNow();
    this.lastSaveAt = this.lastTickAt;
    this.wasReachable = this.options.reachable();
  }

  /** True when no earlier run kept a total: devices paired before this count began need a starting point. */
  get firstRun(): boolean {
    return !this.loadedFromDisk;
  }

  /** The running total now. */
  now(): number {
    this.tick();
    return this.total;
  }

  /**
   * Adds the time since the last tick if phones could connect at its start, at most `REACHABLE_MAX_STEP_MS`. Called by the
   * timer, before anything reads the total, and right before the reachable state changes (a lock), so a change is counted
   * from the moment it happens.
   */
  tick(): void {
    const at = this.monotonicNow();
    const step = Math.min(Math.max(0, at - this.lastTickAt), this.options.maxStepMs ?? REACHABLE_MAX_STEP_MS);
    if (this.wasReachable) this.total += step;
    this.lastTickAt = at;
    this.wasReachable = this.options.reachable();
    if (at - this.lastSaveAt >= REACHABLE_SAVE_INTERVAL_MS) void this.save().catch(() => {});
  }

  start(): void {
    if (this.tickTimer) return;
    this.tickTimer = setInterval(() => this.tick(), REACHABLE_TICK_MS);
    this.tickTimer.unref();
  }

  /** Stops the timer without writing (the gateway's `stop`, which cannot wait). */
  halt(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = undefined;
  }

  /** Stops the timer and writes the total. */
  async stop(): Promise<void> {
    this.halt();
    this.tick();
    await this.save().catch(() => {});
  }

  /** Writes the total when it moved since the last write. */
  async save(): Promise<void> {
    this.lastSaveAt = this.monotonicNow();
    if (this.total === this.savedTotal && this.loadedFromDisk) {
      await this.writing;
      return;
    }
    const file: ReachableTimeFile = { version: 1, reachableMs: this.total };
    this.savedTotal = this.total;
    this.writing = this.writing.then(async () => {
      await ensureDirectory(this.options.dataDir);
      await writeJsonFileAtomic(this.path, file);
    });
    await this.writing;
    this.loadedFromDisk = true;
  }
}
