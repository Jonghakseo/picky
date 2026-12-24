/**
 * Loading the new PWA after Picky on the Mac updated.
 *
 * A Home Screen app stays open for days, so after a Picky update the phone
 * keeps running the old bundle against a gateway that already serves the new
 * one. The gateway names the bundle it serves in `welcome.webBuildId`; when it
 * differs from the running build, the app reloads itself, but only at a moment
 * the user loses nothing: the page is on screen, no text field or sheet is in
 * use, and nothing that lives only in this page is in flight (an unanswered
 * command, an image upload, a recording, a queued-message edit). Drafts already
 * survive a reload (`AppStore.saveDraft`).
 *
 * That reload asks the network first (`reloadFromNetwork`): every other navigation opens the shell
 * the service worker cached (sw-navigate.ts), which stays the old build until the new service worker
 * has cached the new one.
 */
import { freshAddress } from "../sw-navigate";

export interface ReloadFacts {
  /** The page is on screen. A hidden Home Screen app is suspended, and returns through `welcome` again. */
  visible: boolean;
  /** A text field has focus or a sheet or menu is open. */
  interacting: boolean;
  /** Something only this page holds is in flight (`AppStore.reloadWouldLoseWork`). */
  busy: boolean;
}

export type ReloadDecision = "current" | "wait" | "reload";

/**
 * The running page's build: its own document's `<meta name="picky-build">`
 * (web/phone/build.mjs). Undefined for a template that was never built.
 */
export function documentBuildId(content: string | null | undefined): string | undefined {
  return content && /^[0-9A-Za-z_-]{1,64}$/.test(content) ? content : undefined;
}

/**
 * `attempted` is the build this tab already reloaded for. Finding the same
 * mismatch after that reload means the network handed back an old shell, and
 * reloading again would only loop.
 */
export function reloadDecision(
  running: string,
  available: string | undefined,
  attempted: string | undefined,
  facts: ReloadFacts,
): ReloadDecision {
  if (!available || available === running || attempted === available) return "current";
  if (!facts.visible || facts.interacting || facts.busy) return "wait";
  return "reload";
}

/** The parts of an element `isTextEntry` reads, so the rule runs without a DOM. */
export interface FocusedElementFacts {
  tagName: string;
  type?: string;
  isContentEditable?: boolean;
}

const NON_TEXT_INPUTS = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"]);

/** Focus in a field that takes typing. A focused button or checkbox is not typing. */
export function isTextEntry(element: FocusedElementFacts | null | undefined): boolean {
  if (!element) return false;
  if (element.isContentEditable) return true;
  const tag = element.tagName.toUpperCase();
  if (tag === "TEXTAREA") return true;
  return tag === "INPUT" && !NON_TEXT_INPUTS.has((element.type ?? "text").toLowerCase());
}

export interface AppUpdaterEnvironment {
  facts(): ReloadFacts;
  /** The build this tab already reloaded for (`sessionStorage`), if any. */
  attempted(): string | undefined;
  /** Records the attempt; false when it could not be stored, which leaves the reload to the user. */
  markAttempted(buildId: string): boolean;
  /** Clears the record of the attempt (`shellChanged`). */
  forgetAttempt(): void;
  reload(): void;
  /** Runs `check` again later while the reload waits; returns the cancel. */
  later(check: () => void): () => void;
}

/** How often a waiting reload looks again, besides focus and visibility changes. */
export const RELOAD_RETRY_MS = 15_000;

export class AppUpdater {
  private available?: string;
  private cancelRetry?: () => void;

  constructor(
    private readonly running: string,
    private readonly environment: AppUpdaterEnvironment,
  ) {
    globalThis.navigator?.serviceWorker?.addEventListener("controllerchange", () => this.shellChanged());
  }

  /** The bundle the gateway serves now (`welcome.webBuildId`). */
  offer(buildId: string | undefined): void {
    this.available = buildId;
    this.check();
  }

  /**
   * A new service worker took this page over, with its build's shell in the cache. A reload that came back
   * to the old build (the network was too slow, so the old cached shell opened: sw-navigate.ts) may try once
   * more, since the cache now holds the new one. A page already on the served build stays as it is.
   */
  private shellChanged(): void {
    this.environment.forgetAttempt();
    this.check();
  }

  /** Re-evaluates now: on focus leaving a field, visibility changes, and the retry timer. */
  check(): void {
    this.cancelRetry?.();
    this.cancelRetry = undefined;
    const available = this.available;
    const decision = reloadDecision(this.running, available, this.environment.attempted(), this.environment.facts());
    if (decision === "wait") {
      this.cancelRetry = this.environment.later(() => this.check());
      return;
    }
    if (decision !== "reload" || !available) return;
    // Without a record of this attempt a stale shell could reload the page forever.
    if (!this.environment.markAttempted(available)) return;
    this.environment.reload();
  }
}

/**
 * Reloads this page into the build the gateway serves: its address marked to ask the network first (`FRESH_PARAM`,
 * sw-navigate.ts), the entry's state kept as a plain reload keeps it. The page takes the mark off once loaded (main.tsx).
 */
export function reloadFromNetwork(): void {
  globalThis.history.replaceState(globalThis.history.state, "", freshAddress(globalThis.location.href));
  globalThis.location.reload();
}
