/**
 * Connection defaults for the gateway's outgoing requests (Telegram's Bot API, Web Push).
 *
 * Node tries a host's addresses one at a time ("happy eyeballs", `autoSelectFamily`) and, unlike RFC 8305 and curl,
 * cancels each attempt after `autoSelectFamilyAttemptTimeout`: 250 ms in the bundled Node 24. When getaddrinfo
 * answers A before AAAA, which macOS does once the Mac has any non-link-local IPv6 address but no IPv6 route out (a
 * Tailscale utun is enough), the IPv4 attempt to a server farther than 250 ms away is cut off, the IPv6 attempt has
 * no route, and every request fails with `AggregateError ETIMEDOUT`. From Korea, api.telegram.org (Amsterdam) is
 * about 300 ms away, so Telegram stayed on "reconnecting (network)" while curl worked (0.23.18 feedback,
 * nodejs/undici#4184, nodejs/node#54359). Node itself moved the default to 500 ms later; that is still short of a
 * slow round trip plus one lost SYN, so the gateway waits longer before it moves on.
 *
 * A timeout someone set on the command line or in NODE_OPTIONS is left alone.
 */
import net from "node:net";

export const GATEWAY_FAMILY_ATTEMPT_TIMEOUT_MS = 2_500;

/**
 * The flags that choose the attempt timeout or turn address selection off; plain `--network-family-autoselection` does
 * neither. Node takes `-` and `_` alike between the words of an option name.
 */
const FLAG = /--(network[-_]family[-_]autoselection[-_]attempt[-_]timeout|no[-_]network[-_]family[-_]autoselection)\b/;

export interface NetworkDefaultsResult {
  attemptTimeoutMs: number;
  /** False when a Node flag already chose the behavior. */
  applied: boolean;
}

export function applyGatewayNetworkDefaults(
  execArgv: readonly string[] = process.execArgv,
  nodeOptions: string | undefined = process.env.NODE_OPTIONS,
): NetworkDefaultsResult {
  const chosenByFlag = execArgv.some((argument) => FLAG.test(argument)) || FLAG.test(nodeOptions ?? "");
  if (!chosenByFlag) net.setDefaultAutoSelectFamilyAttemptTimeout(GATEWAY_FAMILY_ATTEMPT_TIMEOUT_MS);
  return { attemptTimeoutMs: net.getDefaultAutoSelectFamilyAttemptTimeout(), applied: !chosenByFlag };
}
