/**
 * What the connection banner says while the socket is not open. Only what the phone can tell apart:
 * whether the browser has a network at all, and whether attempts to reach the gateway keep failing.
 * A Mac that is asleep and a tunnel that is down look the same from here, so they share one message.
 * The gateway answering while the Mac's side is not connected is `mac.connected` (the room list's notice).
 */
import type { ConnectionStatus } from "./transport";

export type ConnectionNotice =
  /** `navigator.onLine` is false: this phone or computer has no network. */
  | "deviceOffline"
  /** The socket dropped and the next attempt has not failed yet. */
  | "reconnecting"
  /** Online, but attempts to reach the gateway fail: the Mac or the way to it is out of reach. */
  | "unreachable";

export function connectionNotice(facts: { status: ConnectionStatus; deviceOnline: boolean; failedAttempts: number }): ConnectionNotice | undefined {
  if (facts.status === "open") return undefined;
  if (!facts.deviceOnline) return "deviceOffline";
  return facts.failedAttempts > 0 ? "unreachable" : "reconnecting";
}
