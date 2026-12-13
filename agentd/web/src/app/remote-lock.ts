/**
 * The emergency lock of the phone and web channel, as this phone remembers it (docs/remote-pwa-plan.md decision 26).
 *
 * Kept so a phone that opens while the Mac is out of reach still shows the lock instead of its saved conversations: a
 * locked device is not trusted with them. Cleared once the gateway answers as unlocked. Saved copies and drafts stay.
 */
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
