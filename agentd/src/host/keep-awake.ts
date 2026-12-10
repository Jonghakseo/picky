import type { SleepPreventer } from "../platform/sleep-prevention.js";

/** The work a Host has running: the same counts as `hostStatus` reports (docs/host-background-mode.md). */
export interface KeepAwakeWork {
  runningPickles: number;
  mainTurnRunning: boolean;
  runningTasks: number;
}

/** Whether anything is running, or the phone may reach this Mac: then the Mac must not fall asleep under it. */
export function needsAwake(work: KeepAwakeWork, remoteEnabled: boolean): boolean {
  return remoteEnabled || work.runningPickles > 0 || work.mainTurnRunning || work.runningTasks > 0;
}

export interface KeepAwakeOptions {
  preventer: SleepPreventer;
  /** The Host's work now. A read that fails changes nothing: the next round asks again. */
  readWork(): Promise<KeepAwakeWork>;
  /** Whether remote access (the phone) is turned on. */
  remoteEnabled(): boolean;
  /** How often the work is read again; `check()` reads it at once. */
  intervalMs?: number;
  log?: (event: string, fields?: Record<string, string | number | boolean>) => void;
}

export const KEEP_AWAKE_INTERVAL_MS = 30_000;

/**
 * A background Host keeps the Mac from idle sleep only while it has work (a Pickle's turn, the main agent's turn, a Task) or while
 * remote access is on, and lets it sleep as soon as neither holds. The app used to do this while it ran; a background Host does it
 * whether or not the app is there. It reads the work every `intervalMs`, and at once when told something changed (`check`). Checks run
 * one at a time, so a slow read never lets an older answer undo a newer one.
 */
export class KeepAwake {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(private readonly options: KeepAwakeOptions) {}

  start(): void {
    this.stopped = false;
    void this.check();
    this.timer = setInterval(() => void this.check(), this.options.intervalMs ?? KEEP_AWAKE_INTERVAL_MS);
    this.timer.unref();
  }

  /** Reads the work now and holds or releases. Resolves once this check is applied. */
  check(): Promise<void> {
    // Every failure ends inside this round, so the chain always resolves and the next round still runs. The state stays as it was:
    // a running Pickle must not lose the Mac to one failed read.
    this.running = this.running.then(async () => {
      try {
        if (this.stopped) return;
        const work = await this.options.readWork();
        if (this.stopped) return;
        if (needsAwake(work, this.options.remoteEnabled())) this.options.preventer.hold();
        else this.options.preventer.release();
      } catch (error) {
        this.options.log?.("keep awake check failed", { error: error instanceof Error ? error.message : String(error) });
      }
    });
    return this.running;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.options.preventer.release();
  }
}
