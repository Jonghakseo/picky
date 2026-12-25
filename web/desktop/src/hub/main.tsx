/** The Hub's page, `hub.html`. Opened as the HUD's (../main.tsx); `?recording` runs it without client-core, for the checks (dev builds). */
import { render } from "preact";
import "@ui/styles/tokens.css";
import "@ui/styles/desktop-tokens.css";
import "@ui/styles/desktop-fonts.css";
import "@ui/hub/hub.css";
import "./hub-page.css";
import { usePlatformStrings } from "@ui/desktop/platform-strings";
import { BrowserHubShell } from "../page/shell";
import { RecordedSource, socketSource } from "../page/source";
import { systemLanguage } from "../page/system-language";
import { openHub } from "./host";
import { createHub, HubPage, type Hub } from "./HubPage";
import { lookOf, paint, speak } from "./look";

declare const __PICKY_RECORDINGS__: boolean;

/** How long the window waits for the settings, so that it does not open in one language and turn to another. */
const SETTINGS_WAIT_MS = 1_500;

function settingsOrTimeout({ host }: Hub): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, SETTINGS_WAIT_MS);
    host.settings.subscribe((settings) => { if (settings?.app) resolve(); });
  });
}

async function start(root: HTMLElement): Promise<void> {
  usePlatformStrings();
  const { locale, ...look } = lookOf(undefined, systemLanguage());
  speak(locale, document.documentElement);
  const unpaint = paint(look, document.documentElement);
  const recorded = __PICKY_RECORDINGS__ && new URLSearchParams(location.search).has("recording") ? new RecordedSource({}) : undefined;
  const source = recorded ?? socketSource(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/pages`);
  const hub = createHub(source, new BrowserHubShell(window));
  if (__PICKY_RECORDINGS__) {
    // For the browser checks: what the pages sent, topics to change, and what broke.
    const errors: string[] = [];
    window.addEventListener("error", ({ message }) => errors.push(message));
    window.addEventListener("unhandledrejection", ({ reason }) => errors.push(String(reason)));
    Object.assign(globalThis, { __hub: { source, host: hub.host, openHub, errors } });
  }
  await Promise.all([recorded ? undefined : settingsOrTimeout(hub), ...[...document.fonts].map((face) => face.load().catch(() => {}))]);
  unpaint();
  render(<HubPage hub={hub} />, root);
  root.dataset.ready = "";
}

const root = document.getElementById("hub");
if (root) void start(root);
