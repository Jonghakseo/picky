/**
 * What `GET /api/me` said at launch, in the three cases the app treats
 * differently (main.tsx): an answer, the gateway's per-IP lockout, or no
 * answer at all.
 */
import type { RemoteMeResponse } from "../../../src/remote/protocol";
import { TransportError, type Transport } from "./transport";

export type MeAnswer =
  | { kind: "me"; me: RemoteMeResponse }
  /** 429: the gateway is there and refuses this address for now. */
  | { kind: "locked"; retryAfterSeconds?: number }
  /** Anything else: the Mac is asleep, offline, or the gateway is down. */
  | { kind: "unreachable" };

export function meFailure(error: unknown): MeAnswer {
  if (error instanceof TransportError && error.status === 429) {
    return error.retryAfterSeconds !== undefined ? { kind: "locked", retryAfterSeconds: error.retryAfterSeconds } : { kind: "locked" };
  }
  return { kind: "unreachable" };
}

export function askMe(transport: Pick<Transport, "me">): Promise<MeAnswer> {
  return transport.me().then((me): MeAnswer => ({ kind: "me", me }), meFailure);
}
