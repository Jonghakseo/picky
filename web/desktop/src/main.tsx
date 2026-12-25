/** The HUD page. Opened from client-core's one-time link or by a shell; `?recording=<name>` plays a recorded state (dev builds). */
import { render } from "preact";
// In this order: a later sheet wins over an earlier one with the same selector.
import "@ui/styles/tokens.css";
import "@ui/styles/desktop-tokens.css";
import "@ui/styles/desktop-fonts.css";
import "@ui/styles/base.css";
import "@ui/styles/controls.css";
import "@ui/styles/loading.css";
import { usePlatformStrings } from "@ui/desktop/platform-strings";
import { resolveLocale, setLocale } from "@ui/i18n";
import { IconSprite } from "@ui/icons";
import { desktopApproval } from "@ui/room/vault-scope";
import { answeredApproval } from "@ui/vault-approval/approval";
import { ApprovalCard } from "@ui/vault-approval/ApprovalCard";
import { DisplayStore, type KeyValueStore } from "./hud/display-state";
import { HudInLanguage } from "./hud/HudInLanguage";
import type { HudPageProps } from "./hud/HudPage";
import { startHover } from "./page/hover";
import type { DockSide } from "./tokens";
import { displayStorage } from "./page/display-storage";
import { BrowserShell, flushWhenAsked } from "./page/shell";
import { RecordedSource, socketSource } from "./page/source";
// The phone's a11y.css stays out: it darkens two text colors the Mac has as they are. After the room's sheets, which the import above brings: the card sets the room on its own sizes.
import "./dock/dock.css";
import "./hud/hud.css";
import "./card/card.css";
import "./card/mac-sizes.css";
import "@ui/hud-panels/hud-panels.css";
import "./card/context.css";
import "./card/overlays.css";
import "./card/bubbles.css";
import "./card/rows.css";
import "./card/composer/composer.css";
import "./card/github/github.css";
import "./page/compact-chips.css";
import "./page/theme-parts.css";

/** True in `--dev` builds only, which keep the recorded states (build.mjs). */
declare const __PICKY_RECORDINGS__: boolean;

const params = new URLSearchParams(location.search);
const theme = params.get("theme");
if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
const locale = resolveLocale(params.get("lang") ?? navigator.language);
usePlatformStrings();
desktopApproval.value = { Card: ApprovalCard, answered: answeredApproval };
setLocale(locale);
document.documentElement.lang = locale;

function browserStorage(): KeyValueStore | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function readPositions(storage: KeyValueStore | undefined): HudPageProps["positions"] {
  const key = (sessionId: string): string => `picky.read.${sessionId}`;
  return { get: (sessionId) => storage?.getItem(key(sessionId)) ?? undefined, set: (sessionId, messageId) => storage?.setItem(key(sessionId), messageId) };
}

async function start(root: HTMLElement): Promise<void> {
  const shell = new BrowserShell(window);
  document.documentElement.classList.add("is-browser");
  startHover(shell, document);
  // A face loads when text first needs it, and the text moves when it arrives. The first card needs the code font, so it is fetched
  // now: on the Windows VM its line was still 13 pixels off 0.4 s after it opened.
  for (const face of document.fonts) void face.load().catch(() => {});
  const reference = params.get("reference");
  if (__PICKY_RECORDINGS__ && reference !== null) {
    const { ReferencePage } = await import("./testing/ReferencePage");
    document.documentElement.style.setProperty("--hud-font-scale", params.get("scale") ?? "1");
    render(<ReferencePage name={reference} fontScale={Number(params.get("scale") ?? 1)} {...(params.has("edge") ? { edge: params.get("edge") as DockSide } : {})} />, root);
    return;
  }
  const recording = params.get("recording");
  if (__PICKY_RECORDINGS__ && recording !== null) {
    const { recordedState } = await import("./testing/recordings");
    const { topics, display, page } = recordedState(recording);
    const source = new RecordedSource(topics);
    const store = new DisplayStore(shell.display, { getItem: () => JSON.stringify(display), setItem: () => {} });
    // For the browser checks: what the page sent, how to change a topic, and what the shell was told.
    const kept = new Map<string, string>();
    const positions = readPositions({ getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value) });
    Object.assign(globalThis, { __picky: { source, shell, store, positions } });
    render(<><IconSprite /><HudInLanguage source={source} shell={shell} display={store} positions={positions} {...(params.has("lang") ? { fixed: locale } : {})} isWaiting={false} recorded={page ?? {}} /></>, root);
    return;
  }
  const source = socketSource(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/pages`);
  // A fresh install's look until the Host says another; it never follows the system.
  document.documentElement.dataset.theme ??= "dark";
  flushWhenAsked(window, source.settled);
  const display = new DisplayStore(shell.display, await displayStorage(source, shell.display));
  render(<><IconSprite /><HudInLanguage source={source} shell={shell} display={display} positions={readPositions(browserStorage())} /></>, root);
}

const root = document.getElementById("hud");
if (root) void start(root);
