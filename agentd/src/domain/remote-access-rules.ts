/** Rules of remote access that the Host and the Hub's page share. Nothing of Node here: pages load this file. */

/** Whether the gateway runs: for the web, a messenger, or both (`needsGateway` in Swift). `enabled` is the web channel. */
export function needsGateway({ enabled, telegramEnabled }: { enabled: boolean; telegramEnabled: boolean }): boolean {
  return enabled || telegramEnabled;
}

/** What a user pastes as an address of their own, as a bare https origin and path (`normalizedPublicURL` in Swift), or undefined. */
export function normalizedPublicUrl(raw: string): string | undefined {
  let trimmed = raw.trim();
  while (trimmed.endsWith("/")) trimmed = trimmed.slice(0, -1);
  if (!trimmed) return undefined;
  if (!trimmed.includes("://")) trimmed = `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || !url.hostname) return undefined;
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  return `https://${url.host}${path}`;
}
