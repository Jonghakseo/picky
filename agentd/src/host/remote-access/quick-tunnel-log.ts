/**
 * Reads `cloudflared`'s log lines (stderr, one event per line). A port of `PickyQuickTunnelLogParser` in
 * `Picky/Remote/PickyCloudflareQuickTunnel.swift`:
 *   `INF |  https://argued-libraries-affiliate-distance.trycloudflare.com  |`
 *   `INF Registered tunnel connection connIndex=0 ...`
 *   `ERR failed to request quick Tunnel: ...`
 */
const QUICK_TUNNEL_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

export function quickTunnelUrlIn(line: string): string | undefined {
  return QUICK_TUNNEL_URL.exec(line)?.[0].toLowerCase();
}

/** The address is printed before the edge accepts the connection; only this line makes it usable. */
export function registersTunnelConnection(line: string): boolean {
  return line.includes("Registered tunnel connection");
}

/**
 * Cloudflare deleted this Quick Tunnel, typically after the Mac was offline or asleep for a while. `cloudflared` keeps
 * retrying the dead tunnel without exiting, so only a fresh run (with a new address) brings the phone back.
 */
export function reportsTunnelGone(line: string): boolean {
  return line.includes(" ERR ") && line.includes("Tunnel not found");
}

/**
 * The message of an `ERR` line. Two are printed on every start and mean nothing here: the origin certificate warning
 * (a Quick Tunnel needs none) and `Configuration file ... was empty` (Picky's own config is empty on purpose).
 */
export function tunnelErrorMessage(line: string): string | undefined {
  const index = line.indexOf(" ERR ");
  if (index === -1) return undefined;
  const message = line.slice(index + " ERR ".length).trim();
  if (!message || message.includes("origin certificate") || /^Configuration file .* was empty$/.test(message)) return undefined;
  return message;
}
