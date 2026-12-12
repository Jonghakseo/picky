/**
 * Markers on a context packet that arrived from outside the Mac. Picky.app (`PickyRemoteMainAgentAdapter.remoteContext`)
 * and the gateway with the app closed (`remoteMainContext`) put them in `warnings`, the free-form list the context packet
 * already carries, so the context schema stays the same on both sides.
 */
import type { PickyContextPacket } from "../protocol.js";

/** A paired phone or a messenger channel submitted the context. */
export const REMOTE_CONTEXT_WARNING = "remote=true";

const CHANNEL_WARNING_PREFIX = "channel=";
const CHANNEL_NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

/** The marker naming the messenger channel (`telegram`) a remote context came through. */
export function remoteChannelWarning(channel: string): string {
  return `${CHANNEL_WARNING_PREFIX}${channel}`;
}

/**
 * Where a remote context came from: the messenger channel it names, or `phone` (Picky's phone web app) when it names none.
 * Undefined for a context from the Mac.
 */
export function remoteContextChannel(context: Pick<PickyContextPacket, "warnings">): string | undefined {
  // Optional chaining: a context built outside the schema parse may lack the defaulted array.
  const warnings = context.warnings ?? [];
  if (!warnings.includes(REMOTE_CONTEXT_WARNING)) return undefined;
  const named = warnings.find((warning) => warning.startsWith(CHANNEL_WARNING_PREFIX))?.slice(CHANNEL_WARNING_PREFIX.length);
  return named && CHANNEL_NAME_PATTERN.test(named) ? named : "phone";
}
