/**
 * What the service worker answers a navigation with. Kept free of service worker globals so it can
 * be tested on its own (sw-navigate.test.ts).
 *
 * Network first, always: the shell may have been rebuilt, and app/app-update.ts reloads into the new
 * build, which a cache-first answer would keep serving the old shell to. The cached shell stands in
 * when the network fails and when the answer is a server error: a tunnel in front of a Host that is
 * down (Tailscale Serve, Cloudflare) answers 502 or 530 with its own error page, and the gateway
 * answers 503 without a web bundle. A 4xx is a real answer and is passed through.
 */
export async function answerNavigation(
  fetchPage: () => Promise<Response>,
  cachedShell: () => Promise<Response | undefined>,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetchPage();
  } catch {
    return (await cachedShell()) ?? Response.error();
  }
  if (response.status < 500) return response;
  return (await cachedShell()) ?? response;
}
