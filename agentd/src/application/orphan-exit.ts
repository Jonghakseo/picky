import { logAgentd } from "../local-log.js";

/**
 * The orphan rule of a daemon a background Host started (docs/host-background-mode.md, "Daemon lifetime"). Such a daemon does not end
 * with the Host: a Host that restarts adopts it. It ends by itself only when the Host that started it is gone, no Host has linked to it
 * (`pickleCompletion`) for `orphanMs`, and it is idle. While it works it stays, and the same check runs again until it is idle.
 */
export const ORPHAN_EXIT_MS = 600_000;
/** Test override, in milliseconds. */
export const ORPHAN_EXIT_ENV = "PICKY_AGENTD_ORPHAN_EXIT_MS";

/** A positive whole number of milliseconds, or the default. */
export function parseOrphanExitMs(value: string | undefined): number {
  const text = value?.trim();
  if (!text || !/^\d+$/.test(text)) return ORPHAN_EXIT_MS;
  const ms = Number(text);
  return Number.isSafeInteger(ms) && ms > 0 ? ms : ORPHAN_EXIT_MS;
}

export interface OrphanExitDeps {
  hostPid: number;
  orphanMs: number;
  isPidAlive: (pid: number) => boolean;
  /** Whether the live pid still runs a Host, so a pid the system gave to another process does not keep the daemon up. */
  isHostProcess: (pid: number) => boolean;
  /** A Host holds this daemon's completion link now. */
  hostLinked: () => boolean;
  /** The first reason the daemon is not idle, or undefined. */
  blocker: () => string | undefined;
  /** Called once, when the daemon should end. */
  onOrphaned: () => void;
  pollMs?: number;
  now?: () => number;
  log?: (event: string, fields: Record<string, string | number | undefined>) => void;
}

export class OrphanExitWatch {
  private timer: NodeJS.Timeout | undefined;
  /** When the daemon was first seen without a Host, cleared whenever one is seen again. */
  private aloneSince: number | undefined;
  private lastBlocker: string | undefined;
  private done = false;

  constructor(private readonly deps: OrphanExitDeps) {}

  start(): void {
    if (this.timer || this.done) return;
    const pollMs = this.deps.pollMs ?? Math.min(30_000, Math.max(100, Math.floor(this.deps.orphanMs / 4)));
    this.timer = setInterval(() => this.check(), pollMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** One round of the rule; the timer calls it, tests call it directly. */
  check(): void {
    if (this.done) return;
    const now = this.deps.now?.() ?? Date.now();
    if (this.deps.hostLinked() || (this.deps.isPidAlive(this.deps.hostPid) && this.deps.isHostProcess(this.deps.hostPid))) {
      if (this.aloneSince !== undefined) this.log("orphan clock stopped", {});
      this.aloneSince = undefined;
      this.lastBlocker = undefined;
      return;
    }
    if (this.aloneSince === undefined) {
      this.aloneSince = now;
      this.log("orphan clock started", { hostPid: this.deps.hostPid, orphanMs: this.deps.orphanMs });
    }
    if (now - this.aloneSince < this.deps.orphanMs) return;
    const blocker = this.deps.blocker();
    if (blocker !== undefined) {
      if (blocker !== this.lastBlocker) this.log("orphan exit waits", { reason: blocker });
      this.lastBlocker = blocker;
      return;
    }
    this.done = true;
    this.stop();
    this.log("orphan exit", { aloneMs: now - this.aloneSince });
    this.deps.onOrphaned();
  }

  private log(event: string, fields: Record<string, string | number | undefined>): void {
    (this.deps.log ?? logAgentd)(event, fields);
  }
}

/** What keeps a primary no Host owns any more: the main agent's turn and any Task it runs. */
export function primaryOrphanBlocker(facts: { mainTurnRunning: () => boolean; tasksRunning: () => boolean }): string | undefined {
  if (facts.mainTurnRunning()) return "the main agent is in a turn";
  if (facts.tasksRunning()) return "a Task runs";
  return undefined;
}
