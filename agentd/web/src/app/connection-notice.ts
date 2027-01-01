/**
 * What is wrong with the connection, if anything. Only what the phone can tell apart:
 * whether the browser has a network at all, and whether attempts to reach the gateway keep failing.
 * A Mac that is asleep and a tunnel that is down look the same from here, so they share one message.
 * When it is shown: connection-grace.ts.
 */
import type { ConnectionStatus } from "./transport";

export type ConnectionNotice =
  /** `navigator.onLine` is false: this phone or computer has no network. */
  | "deviceOffline"
  /** The socket dropped and the next attempt has not failed yet. */
  | "reconnecting"
  /** Online, but attempts to reach the gateway fail: the Mac or the way to it is out of reach. */
  | "unreachable"
  /** The gateway answers, but Picky on the Mac is not connected to it. */
  | "macOffline";

export function connectionNotice(facts: { status: ConnectionStatus; deviceOnline: boolean; failedAttempts: number; macConnected: boolean }): ConnectionNotice | undefined {
  if (facts.status === "open") return facts.macConnected ? undefined : "macOffline";
  if (!facts.deviceOnline) return "deviceOffline";
  return facts.failedAttempts > 0 ? "unreachable" : "reconnecting";
}
