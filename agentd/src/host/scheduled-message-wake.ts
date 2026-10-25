import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Wakes a child Pickle shortly before one of its scheduled messages falls due.
 *
 * A scheduled message lives in the delayed-action Pi extension inside the Pickle's child daemon: its timer exists only while
 * that child runs. A child holding one never idle-releases itself (`child-idle-eligibility.ts`), so it goes away only when the
 * app or the Host restarts, or when it crashes. The session's own file still lists what was scheduled (`scheduledMessages`,
 * which a daemon's shutdown leaves as it was), so the Host reads it at startup and after every child exit and starts the child
 * `leadMs` before the earliest message is due. Started in time, the extension fires the message on its own clock; one that is
 * already overdue it sends right after the child resumes. The Host never sends the message itself.
 */

/** What a wake request did: a child runs or is starting, the lease is moving (ask again shortly), or it cannot have a child. */
export type WakeOutcome = "awake" | "starting" | "retry" | "unavailable";

export interface ScheduledMessageWakeOptions {
  /** The ids of the sessions that have a child home. */
  listChildSessions(): Promise<string[]>;
  /** When the session's scheduled messages are due, in ms since the epoch; empty when none are pending or it is archived or gone. */
  readDueTimes(sessionId: string): Promise<number[]>;
  /** Starts the session's child when it has none, as a client's `warmSession` hint does. */
  wake(sessionId: string): WakeOutcome;
  /** How long before the due time the child is started. Default 15 s: a child resumes in about 1.5 s, more under load. */
  leadMs?: number;
  /** How long to wait before asking again while the session's lease is moving. Default 1 s. */
  retryMs?: number;
  now?: () => number;
  log?: (event: string, fields?: Record<string, string | number | boolean>) => void;
}

const DEFAULT_LEAD_MS = 15_000;
const DEFAULT_RETRY_MS = 1_000;
/** A longer delay overflows `setTimeout` (a signed 32-bit count of ms) and fires at once; such a timer is armed again on firing. */
const MAX_TIMER_MS = 2_147_483_647;
/** A wake that keeps meeting a moving lease stops after this many tries; the next child exit or Host start looks again. */
const MAX_RETRIES = 30;

export class ScheduledMessageWake {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private stopped = false;

  constructor(private readonly options: ScheduledMessageWakeOptions) {}

  /** Looks at every child session once: at Host startup, after the primary is ready (a wake lends the lease from it). */
  async start(): Promise<void> {
    let sessionIds: string[];
    try {
      sessionIds = await this.options.listChildSessions();
    } catch (error) {
      this.options.log?.("scheduled message wake scan failed", { error: error instanceof Error ? error.message : String(error) });
      return;
    }
    for (const sessionId of sessionIds) await this.note(sessionId);
  }

  /** Reads the session's file again and arms its wake for the earliest due message, or clears it when nothing is pending. */
  async note(sessionId: string, retries = 0): Promise<void> {
    if (this.stopped) return;
    const dueTimes = await this.options.readDueTimes(sessionId).catch(() => []);
    this.clear(sessionId);
    if (this.stopped || dueTimes.length === 0) return;
    const earliest = Math.min(...dueTimes);
    const delay = earliest - (this.options.leadMs ?? DEFAULT_LEAD_MS) - this.now();
    if (delay > 0) {
      this.arm(sessionId, Math.min(delay, MAX_TIMER_MS), () => void this.note(sessionId));
      return;
    }
    const outcome = this.options.wake(sessionId);
    if (outcome === "starting") this.options.log?.("child start for scheduled message", { sessionId, dueInMs: Math.max(0, earliest - this.now()) });
    if (outcome === "retry" && retries < MAX_RETRIES) this.arm(sessionId, this.options.retryMs ?? DEFAULT_RETRY_MS, () => void this.note(sessionId, retries + 1));
  }

  stop(): void {
    this.stopped = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private arm(sessionId: string, delayMs: number, fire: () => void): void {
    const timer = setTimeout(() => {
      if (this.timers.get(sessionId) === timer) this.timers.delete(sessionId);
      fire();
    }, delayMs);
    timer.unref?.();
    this.timers.set(sessionId, timer);
  }

  private clear(sessionId: string): void {
    const timer = this.timers.get(sessionId);
    if (timer) clearTimeout(timer);
    this.timers.delete(sessionId);
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }
}

/** The ids of the session homes under `sessions/` (one folder per child session). */
export async function listChildSessionHomes(appSupportDir: string): Promise<string[]> {
  try {
    const entries = await readdir(path.join(appSupportDir, "sessions"), { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

/**
 * When the scheduled messages in a child session's own file (`sessions/<id>/<id>.json`) are due. Empty for an archived session
 * (nothing asks for its child, and an archived child is never idle-released), and for a missing or unreadable file.
 */
export async function readScheduledDueTimes(appSupportDir: string, sessionId: string): Promise<number[]> {
  if (!/^[a-zA-Z0-9._-]+$/.test(sessionId) || sessionId === "." || sessionId === "..") return [];
  try {
    const parsed: unknown = JSON.parse(await readFile(path.join(appSupportDir, "sessions", sessionId, `${sessionId}.json`), "utf8"));
    if (typeof parsed !== "object" || parsed === null) return [];
    const session = parsed as { id?: unknown; archived?: unknown; scheduledMessages?: unknown };
    if (session.id !== sessionId || session.archived === true || !Array.isArray(session.scheduledMessages)) return [];
    return session.scheduledMessages
      .map((message) => Date.parse(typeof (message as { dueAt?: unknown } | null)?.dueAt === "string" ? (message as { dueAt: string }).dueAt : ""))
      .filter((dueAt) => Number.isFinite(dueAt));
  } catch {
    return [];
  }
}
