/**
 * What the service worker answers a navigation with. Kept free of service worker globals so it can
 * be tested on its own (sw-navigate.test.ts).
 *
 * Network first, always: the shell may have been rebuilt, and app/app-update.ts reloads into the new
 * build, which a cache-first answer would keep serving the old shell to. The cached shell stands in
 * when the network fails and when the answer is a server error: a tunnel in front of a Host that is
 * down (Tailscale Serve, Cloudflare) answers 502 or 530 with its own error page, and the gateway
 * answers 503 without a web bundle. A 4xx received within the deadline passes through. With a cached shell,
 * late replies are discarded even for 4xx.
 *
 * It also stands in when the network says nothing for `NAVIGATION_TIMEOUT_MS`: behind Tailscale a
 * sleeping Mac drops the packets, so the request neither fails nor answers, and the browser's own
 * limit leaves a blank screen for tens of seconds. The app then opens and its connection line says
 * the Mac cannot be reached. With no cached shell (a first visit) the network is waited for, as before.
 */

/**
 * How long a navigation waits for the network before the cached shell opens. The page is one small
 * file (`index.html`, about 1 KB compressed) from the gateway on the Mac: a phone on a slow mobile
 * network (a 600 ms round trip, so about 2.4 s for a fresh connection's handshakes and the request)
 * still gets it in time, and a stalled one shows the app after 4 s instead of a blank screen. A page that
 * comes after that is dropped: the cached shell always matches the cached files, so it opens offline too.
 * When the shell that opened is an older build, the new service worker brings the new one into the cache
 * and app/app-update.ts reloads into it then (`AppUpdater.shellChanged`).
 */
export const NAVIGATION_TIMEOUT_MS = 4_000;

export interface NavigationOptions {
  timeoutMs?: number;
  /** Runs `fire` after `ms`; returns the cancel. A test passes its own clock. */
  schedule?: (fire: () => void, ms: number) => () => void;
}

const defaultSchedule = (fire: () => void, ms: number): (() => void) => {
  const timer = setTimeout(fire, ms);
  return () => clearTimeout(timer);
};

export async function answerNavigation(
  fetchPage: () => Promise<Response>,
  cachedShell: () => Promise<Response | undefined>,
  options: NavigationOptions = {},
): Promise<Response> {
  const page: Promise<Response | undefined> = fetchPage().then((response) => response, () => undefined);
  let cancel: (() => void) | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    cancel = (options.schedule ?? defaultSchedule)(() => resolve("timeout"), options.timeoutMs ?? NAVIGATION_TIMEOUT_MS);
  });
  const first = await Promise.race([page, timedOut]);
  cancel?.();
  let response: Response | undefined;
  if (first === "timeout") {
    const shell = await cachedShell();
    if (shell) return shell;
    // A first visit has nothing else to open: wait for the network as long as the browser does.
    response = await page;
  } else {
    response = first;
  }
  if (!response) return (await cachedShell()) ?? Response.error();
  if (response.status < 500) return response;
  return (await cachedShell()) ?? response;
}
