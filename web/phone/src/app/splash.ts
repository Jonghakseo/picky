/**
 * Removes the launch splash from web/phone/index.html once the app knows what to
 * show. It stays at least until its opening animation has played, counted from
 * navigation start, so a fast launch does not cut the hop off mid-air.
 */
import { effect } from "@preact/signals";
import { t } from "@ui/i18n";

/** End of the opening choreography in styles/splash.css (hop: 480 ms + 360 ms). */
const OPENING_MS = 840;
/** Matches --ds-duration-normal, the leave transition. */
const LEAVE_MS = 250;

export function showSplashStatus(): void {
  const status = document.querySelector<HTMLElement>("#splash .splash-status");
  if (status) status.textContent = t("remote.loading");
}

export function dismissSplashWhen(ready: () => boolean): void {
  const splash = document.getElementById("splash");
  if (!splash) return;
  let done = false;
  const stop = effect(() => {
    if (done || !ready()) return;
    done = true;
    const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const wait = reduceMotion ? 0 : Math.max(0, OPENING_MS - performance.now());
    setTimeout(() => {
      stop();
      splash.classList.add("is-leaving");
      splash.setAttribute("aria-busy", "false");
      setTimeout(() => splash.remove(), LEAVE_MS);
    }, wait);
  });
}
