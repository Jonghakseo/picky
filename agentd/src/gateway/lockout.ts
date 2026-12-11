/**
 * Per-IP lockout (docs/remote-pwa-implementation.md 2.3).
 *
 * Five failures in ten minutes block that IP for fifteen. Failures are wrong
 * pairing codes and cookies that match no device: both are guesses at a secret.
 * A failure may carry a key (the hash of the cookie that failed): the same key
 * counts once per window, because a phone that sends the same stale cookie
 * again is not guessing anything new.
 */
export const LOCKOUT_WINDOW_MS = 10 * 60 * 1000;
export const LOCKOUT_THRESHOLD = 5;
export const LOCKOUT_DURATION_MS = 15 * 60 * 1000;

interface Failure {
  at: number;
  key?: string;
}

interface IpState {
  failures: Failure[];
  blockedUntilMs?: number;
}

export class LockoutTracker {
  private readonly states = new Map<string, IpState>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  isBlocked(ip: string): boolean {
    return this.blockedUntil(ip) !== undefined;
  }

  /** Epoch ms the block lifts, or undefined when the IP is free. */
  blockedUntil(ip: string): number | undefined {
    const state = this.states.get(ip);
    if (!state?.blockedUntilMs) return undefined;
    if (state.blockedUntilMs <= this.now()) {
      this.states.delete(ip);
      return undefined;
    }
    return state.blockedUntilMs;
  }

  /** Whole seconds until the block lifts (at least 1), or undefined when the IP is free. */
  retryAfterSeconds(ip: string): number | undefined {
    const until = this.blockedUntil(ip);
    if (until === undefined) return undefined;
    return Math.max(1, Math.ceil((until - this.now()) / 1000));
  }

  /**
   * Returns the block expiry when this failure crossed the threshold. A failure
   * whose key already failed inside the window is not counted again.
   */
  recordFailure(ip: string, key?: string): number | undefined {
    const now = this.now();
    const state = this.states.get(ip) ?? { failures: [] };
    const recent = state.failures.filter((failure) => now - failure.at < LOCKOUT_WINDOW_MS);
    if (key !== undefined && recent.some((failure) => failure.key === key)) {
      state.failures = recent;
      this.states.set(ip, state);
      return undefined;
    }
    state.failures = [...recent, key === undefined ? { at: now } : { at: now, key }];
    if (state.failures.length >= LOCKOUT_THRESHOLD) {
      state.blockedUntilMs = now + LOCKOUT_DURATION_MS;
      state.failures = [];
      this.states.set(ip, state);
      return state.blockedUntilMs;
    }
    this.states.set(ip, state);
    return undefined;
  }

  recordSuccess(ip: string): void {
    this.states.delete(ip);
  }

  /**
   * Forgets every failure and block. Called when the Mac shows a new pairing
   * code: the person at the Mac just asked for a fresh try (section 2.3).
   */
  clear(): void {
    this.states.clear();
  }
}
