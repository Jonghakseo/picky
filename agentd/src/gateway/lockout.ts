/**
 * Per-IP lockout (docs/remote-pwa-implementation.md 2.3).
 *
 * Five failures in ten minutes block that IP for fifteen. Failures are wrong
 * pairing codes and cookies that match no device: both are guesses at a secret.
 * A failure may carry a key (the hash of the cookie that failed): the same key
 * counts once per window, because a phone that sends the same stale cookie
 * again is not guessing anything new.
 *
 * A public IPv6 client counts by its /64: one home network or phone gets a whole
 * /64, so counting single addresses would let it pick a fresh one per guess
 * (private and link-local addresses count whole, see `lockoutKey`).
 *
 * Behind a public tunnel anyone can add entries, so the table is bounded: entries
 * with nothing left to count are swept (when a new address finds the table full,
 * and by the gateway's maintenance), and past `LOCKOUT_MAX_ENTRIES` the least recently failed address
 * that is not blocked makes room. A block in force is never dropped to make room;
 * when every entry is a block, a new address goes uncounted until one lifts.
 */
export const LOCKOUT_WINDOW_MS = 10 * 60 * 1000;
export const LOCKOUT_THRESHOLD = 5;
export const LOCKOUT_DURATION_MS = 15 * 60 * 1000;
export const LOCKOUT_MAX_ENTRIES = 10_000;

interface Failure {
  at: number;
  key?: string;
}

interface IpState {
  failures: Failure[];
  blockedUntilMs?: number;
}

export class LockoutTracker {
  /** By `lockoutKey`, least recently failed first (an entry moves to the end when it fails again). */
  private readonly states = new Map<string, IpState>();

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly maxEntries = LOCKOUT_MAX_ENTRIES,
  ) {}

  /** Addresses (or IPv6 /64s) the table holds now. */
  get size(): number {
    return this.states.size;
  }

  isBlocked(ip: string): boolean {
    return this.blockedUntil(ip) !== undefined;
  }

  /** Epoch ms the block lifts, or undefined when the IP is free. */
  blockedUntil(ip: string): number | undefined {
    const key = lockoutKey(ip);
    const state = this.states.get(key);
    if (!state?.blockedUntilMs) return undefined;
    if (state.blockedUntilMs <= this.now()) {
      this.states.delete(key);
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
    const address = lockoutKey(ip);
    const existing = this.states.get(address);
    if (!existing && !this.makeRoom(now)) return undefined;
    const state = existing ?? { failures: [] };
    // Re-inserted so the table stays ordered by the last failure.
    this.states.delete(address);
    const recent = state.failures.filter((failure) => now - failure.at < LOCKOUT_WINDOW_MS);
    if (key !== undefined && recent.some((failure) => failure.key === key)) {
      state.failures = recent;
      this.states.set(address, state);
      return undefined;
    }
    state.failures = [...recent, key === undefined ? { at: now } : { at: now, key }];
    if (state.failures.length >= LOCKOUT_THRESHOLD) {
      state.blockedUntilMs = now + LOCKOUT_DURATION_MS;
      state.failures = [];
      this.states.set(address, state);
      return state.blockedUntilMs;
    }
    this.states.set(address, state);
    return undefined;
  }

  recordSuccess(ip: string): void {
    this.states.delete(lockoutKey(ip));
  }

  /** Drops every entry that neither blocks nor holds a failure inside the window. */
  prune(now = this.now()): void {
    for (const [address, state] of this.states) {
      if (isStale(state, now)) this.states.delete(address);
    }
  }

  /**
   * Forgets every failure and block. Called when the Mac shows a new pairing
   * code: the person at the Mac just asked for a fresh try (section 2.3).
   */
  clear(): void {
    this.states.clear();
  }

  /** Whether a new address can be added: sweeps, then evicts the oldest entry that is not a block in force. */
  private makeRoom(now: number): boolean {
    if (this.states.size < this.maxEntries) return true;
    this.prune(now);
    if (this.states.size < this.maxEntries) return true;
    for (const [address, state] of this.states) {
      if (!isBlockedAt(state, now)) {
        this.states.delete(address);
        return true;
      }
    }
    return false;
  }
}

function isBlockedAt(state: IpState, now: number): boolean {
  return state.blockedUntilMs !== undefined && state.blockedUntilMs > now;
}

function isStale(state: IpState, now: number): boolean {
  return !isBlockedAt(state, now) && state.failures.every((failure) => now - failure.at >= LOCKOUT_WINDOW_MS);
}

/**
 * What the table counts by: an IPv4 address as it is (an IPv4-mapped IPv6 address too), a public IPv6 address by its
 * first 64 bits, written `a:b:c:d::/64`. A private (ULA, `fc00::/7`) or link-local (`fe80::/10`) IPv6 address counts
 * whole: Tailscale gives every node of a tailnet an address in one `fd7a:115c:a1e0::/48`, so grouping it by /64 would let
 * one device's failures lock every device in the tailnet out. Anything that does not parse is counted as the text it is.
 */
export function lockoutKey(ip: string): string {
  const address = ip.trim().replace(/^\[|\]$/g, "").split("%")[0]!.toLowerCase();
  if (!address.includes(":")) return address;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address);
  if (mapped) return mapped[1]!;
  const groups = ipv6Groups(address);
  if (!groups) return address;
  const first = parseInt(groups[0]!, 16);
  const privateOrLinkLocal = (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
  return privateOrLinkLocal ? groups.join(":") : `${groups.slice(0, 4).join(":")}::/64`;
}

/** The eight groups of an IPv6 address without leading zeros, or undefined when it is not one. */
function ipv6Groups(address: string): string[] | undefined {
  let text = address;
  const dotted = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (dotted) {
    const bytes = dotted.slice(1).map(Number);
    if (bytes.some((byte) => byte > 255)) return undefined;
    text = `${text.slice(0, dotted.index)}${((bytes[0]! << 8) | bytes[1]!).toString(16)}:${((bytes[2]! << 8) | bytes[3]!).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return undefined;
  return groups.map((group) => parseInt(group, 16).toString(16));
}
