/**
 * Following a pairing the Mac is asked to confirm (docs/remote-pwa-implementation.md 2.3, "Pairing approval"). Loaded
 * with the pairing screen, never in the first load. The ticket stays in memory: nothing here writes it anywhere, so a
 * reload or a closed tab starts over with a new code.
 */
import type { RemotePairWaitResponse } from "../../../src/remote/protocol";
import type { PairApprovalClient } from "./transport";

export const httpPairApproval: PairApprovalClient = {
  async wait(ticket) {
    try {
      const response = await fetch("/api/pair/wait", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticket }),
        credentials: "same-origin",
      });
      if (!response.ok) return { state: "failed" };
      return (await response.json()) as RemotePairWaitResponse;
    } catch {
      return { state: "failed" };
    }
  },
  cancel(ticket, leaving = false) {
    const body = JSON.stringify({ ticket });
    // A page on its way out cannot wait for a fetch; `keepalive` lets the request outlive it (same origin, so the gateway's
    // origin check still applies).
    void fetch("/api/pair/cancel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      credentials: "same-origin",
      keepalive: leaving,
    }).catch(() => undefined);
  },
};

/** How long the screen keeps asking after the Mac's deadline when the network fails, before it gives up. */
export const PAIR_WAIT_GRACE_MS = 30_000;

/** Seconds before asking again after a failed wait: 1, 2, 4, then every 8. */
export function pairWaitRetryMs(failures: number): number {
  return Math.min(8, 2 ** Math.max(0, failures - 1)) * 1000;
}
