/**
 * The emergency lock of the phone and web channel, as this phone remembers it (docs/remote-pwa-plan.md decision 26).
 *
 * Kept so a phone that opens while the Mac is out of reach still shows the lock instead of its saved conversations: a
 * locked device is not trusted with them. Cleared once the gateway answers as unlocked. Saved copies and drafts stay.
 */
import type { MeAnswer } from "./me-answer";

const KEY = "picky.remoteLocked";

export function rememberedRemoteLock(): boolean {
  try {
    return globalThis.localStorage?.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberRemoteLock(locked: boolean): void {
  try {
    if (locked) globalThis.localStorage?.setItem(KEY, "1");
    else globalThis.localStorage?.removeItem(KEY);
  } catch {
    // Private mode or a full quota: the gateway still answers "locked" when it is reached.
  }
}

/**
 * While locked, asks `/api/me` again on the socket's reconnect schedule (`minMs` doubling to `maxMs`), at once on `ask(true)`
 * (the app back in the foreground). The first answer that is not "locked" goes to `unlocked`, and the app carries on.
 */
export function watchRemoteLock(options: {
  ask: () => Promise<MeAnswer>;
  locked: () => boolean;
  unlocked: (answer: Extract<MeAnswer, { kind: "me" }>) => void | Promise<void>;
  minMs: number;
  maxMs: number;
}): { ask(now?: boolean): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = options.minMs;
  const ask = (now = false): void => {
    clearTimeout(timer);
    if (now) delay = options.minMs;
    timer = setTimeout(() => {
      void options.ask().then(async (answer) => {
        if (!options.locked()) return;
        if (answer.kind === "me") {
          delay = options.minMs;
          await options.unlocked(answer);
          return;
        }
        delay = Math.min(delay * 2, options.maxMs);
        ask();
      });
    }, now ? 0 : delay);
  };
  return { ask };
}
