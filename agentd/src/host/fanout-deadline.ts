/**
 * How long a client's bootstrap waits for its daemons. The wait (`timeoutMs`) runs only while the Host reads them: while it has
 * stopped reading for a slow client (`ClientPacing`), their completions cannot arrive, so that time is the client's and the wait
 * stops, then resumes with what was left. `maxMs` bounds the whole bootstrap and runs through a pause.
 */
export class FanoutDeadline {
  private timer?: NodeJS.Timeout;
  private readonly maxTimer: NodeJS.Timeout;
  private remainingMs: number;
  private armedAt = 0;
  private stopped = false;

  constructor(timeoutMs: number, maxMs: number, private readonly onExpire: () => void, paused: boolean) {
    this.remainingMs = timeoutMs;
    if (!paused) this.arm();
    this.maxTimer = setTimeout(onExpire, Math.max(maxMs, timeoutMs));
    this.maxTimer.unref?.();
  }

  pause(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.remainingMs = Math.max(this.remainingMs - (performance.now() - this.armedAt), 0);
  }

  resume(): void {
    if (!this.timer && !this.stopped) this.arm();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    clearTimeout(this.maxTimer);
    this.timer = undefined;
  }

  private arm(): void {
    this.armedAt = performance.now();
    this.timer = setTimeout(this.onExpire, this.remainingMs);
    this.timer.unref?.();
  }
}
