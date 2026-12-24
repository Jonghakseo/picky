/**
 * What the service worker answers a navigation with. Kept free of service worker globals so it can
 * be tested on its own (sw-navigate.test.ts).
 *
 * The cached shell, when there is one, without asking the network: through a tunnel a fresh
 * connection alone takes about a second before the page could arrive, and the shell changes only
 * with a Picky update. The app learns of an update from the gateway (`welcome.webBuildId`) and
 * reloads into it with `FRESH_PARAM` on its address (app/app-update.ts): that navigation, and a first
 * visit with nothing cached, ask the network first.
 *
 * Asking the network first, the cached shell stands in when the network fails and when the answer is
 * a server error: a tunnel in front of a Host that is down (Tailscale Serve, Cloudflare) answers 502
 * or 530 with its own error page, and the gateway answers 503 without a web bundle. A 4xx received
 * within the deadline passes through. With a cached shell, late replies are discarded even for 4xx.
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

/**
 * On a page's address: this navigation asks the network first. The app reloads into a new build with it
 * (`freshAddress`) and takes it off its address once loaded (`addressWithoutFresh`).
 */
export const FRESH_PARAM = "fresh";

export function isFreshNavigation(url: string): boolean {
  return new URL(url).searchParams.has(FRESH_PARAM);
}

/** The same page, asking the network first. */
export function freshAddress(href: string): string {
  const url = new URL(href);
  url.searchParams.set(FRESH_PARAM, "1");
  return url.href;
}

/** The page's own address once a fresh navigation landed, or undefined when it carries no mark. */
export function addressWithoutFresh(href: string): string | undefined {
  const url = new URL(href);
  if (!url.searchParams.has(FRESH_PARAM)) return undefined;
  url.searchParams.delete(FRESH_PARAM);
  return url.href;
}

export interface NavigationOptions {
  /** Ask the network first (`FRESH_PARAM`), with the cached shell only as the fallback. */
  fresh?: boolean;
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
  if (!options.fresh) {
    const shell = await cachedShell();
    if (shell) return shell;
  }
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
