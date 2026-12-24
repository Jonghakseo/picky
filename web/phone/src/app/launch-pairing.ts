/**
 * Which screen a launch opens from the gateway's `/api/me` answer (main.tsx `apply`), and what this phone remembers about
 * having been paired. The cookie is HttpOnly, so the page cannot read it: with no answer, only the saved copy
 * (`OfflineCopy.restore`) and the `picky.paired` mark below say this phone was ever paired here.
 *
 * A phone that was paired and cannot reach the Mac opens its rooms with the reconnecting banner, as before. One that never
 * was (a first open whose `/api/me` failed: the phone's Tailscale off, iCloud Private Relay resolving `*.ts.net` in
 * Safari) gets the "can't reach your Mac" screen instead of a room list it has no way out of, and asks again until the
 * gateway answers; then the pairing screen or the Home Screen guide follows as on any first open.
 */
import type { MeAnswer } from "./me-answer";
import type { PairingState } from "./store";

const KEY = "picky.paired";

export type LaunchVerdict =
  /** An answer to the check after a lockout, but the phone paired meanwhile: nothing changes. */
  | { kind: "stale" }
  /** The gateway knows this phone's cookie. */
  | { kind: "paired" }
  /** The gateway answered and does not know this phone. */
  | { kind: "unpaired" }
  /** 423: remote access is locked for every device. */
  | { kind: "remoteLocked" }
  /** 429: the gateway's lockout for this address; the pairing screen counts it down. */
  | { kind: "lockedOut"; retryAfterSeconds?: number }
  /** No answer after a lockout on a phone never paired here: the pairing screen stays. */
  | { kind: "keepPairScreen" }
  /** No answer on a phone that was paired here: its rooms (and saved copy) with the reconnecting banner. */
  | { kind: "offlinePaired" }
  /** No answer on a phone never paired here: the "can't reach your Mac" screen, asking again. */
  | { kind: "unreachable" };

export interface LaunchFacts {
  /** A saved copy was restored, or `picky.paired` is set. */
  pairedBefore: boolean;
  /** The answer is the check that follows a lockout. */
  afterLockout: boolean;
  pairing: PairingState;
}

export function launchVerdict(answer: MeAnswer, facts: LaunchFacts): LaunchVerdict {
  // The pairing screen stays usable during a lockout, so the phone may have paired while the check after it was on its way.
  if (facts.afterLockout && facts.pairing !== "unpaired") return { kind: "stale" };
  switch (answer.kind) {
    case "me":
      return { kind: answer.me.paired ? "paired" : "unpaired" };
    case "remoteLocked":
      return { kind: "remoteLocked" };
    case "locked":
      return answer.retryAfterSeconds !== undefined ? { kind: "lockedOut", retryAfterSeconds: answer.retryAfterSeconds } : { kind: "lockedOut" };
    case "unreachable":
      if (facts.pairedBefore) return { kind: "offlinePaired" };
      return facts.afterLockout ? { kind: "keepPairScreen" } : { kind: "unreachable" };
  }
}

/** Set by a `welcome` or a paired `/api/me` answer; removed once the phone is unpaired, revoked or disconnected. */
export function rememberedPaired(): boolean {
  try {
    return globalThis.localStorage?.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberPaired(paired: boolean): void {
  try {
    if (paired) globalThis.localStorage?.setItem(KEY, "1");
    else globalThis.localStorage?.removeItem(KEY);
  } catch {
    // Private mode or a full quota: the saved copy still counts, and a launch without either shows the "can't reach" screen.
  }
}

/**
 * While the "can't reach your Mac" screen is up, asks `/api/me` again on the socket's reconnect schedule (`minMs` doubling
 * to `maxMs`), and at once on `ask(true)` (Retry, the app back in the foreground). The first answer that is not
 * "unreachable" goes to `reached`. `checking` is true while a request is out, for the screen's spinner.
 */
export function watchReach(options: {
  ask: () => Promise<MeAnswer>;
  waiting: () => boolean;
  reached: (answer: MeAnswer) => void | Promise<void>;
  checking: (on: boolean) => void;
  minMs: number;
  maxMs: number;
}): { ask(now?: boolean): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = options.minMs;
  let inFlight = false;
  const run = (): void => {
    if (inFlight || !options.waiting()) return;
    inFlight = true;
    options.checking(true);
    void options.ask().then(async (answer) => {
      inFlight = false;
      options.checking(false);
      if (!options.waiting()) return;
      if (answer.kind !== "unreachable") {
        delay = options.minMs;
        await options.reached(answer);
        return;
      }
      delay = Math.min(delay * 2, options.maxMs);
      schedule(false);
    });
  };
  const schedule = (now: boolean): void => {
    clearTimeout(timer);
    if (now) delay = options.minMs;
    timer = setTimeout(run, now ? 0 : delay);
  };
  return { ask: (now = false) => schedule(now) };
}
