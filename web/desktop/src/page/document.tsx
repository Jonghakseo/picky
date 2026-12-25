/**
 * The page of a window that belongs to one Pickle: `review.html`, `report.html`, `tool-history.html`. It says what the window was asked
 * for, follows language, colors and text size, and tells the window's parts when it is in front, loses the keyboard and closes.
 *
 * The Pickle is in the page's address (`?sessionId=`), and so is what the window was first opened for; every later request comes through
 * client-core (`window/<kind>:<id>`). `?recording` runs the page without client-core, for the checks (dev builds).
 */
import { computed, effect, signal, type ReadonlySignal, type Signal } from "@preact/signals";
import { render, type JSX } from "preact";
import { useEffect, useLayoutEffect } from "preact/hooks";
import "./document.css";
import { usePlatformStrings } from "@ui/desktop/platform-strings";
import { ThemeImages } from "@ui/desktop/ThemePicture";
import { t } from "@ui/i18n";
import type { ConnectionState, DocumentKind, DocumentWindow, SettingsState, WindowState } from "../../../client-core/src/page/protocol";
import { lookOf, redrawWords, speak } from "../hub/look";
import { connectionText } from "./connection-text";
import { startHover } from "./hover";
import { paint, useLook } from "./look";
import { BrowserHubShell, domPointer, type HubShell } from "./shell";
import { RecordedSource, socketSource, topicSignal, type PageSource } from "./source";
import { systemLanguage } from "./system-language";

declare const __PICKY_RECORDINGS__: boolean;

/** How long the window waits for its settings and its request, so that it does not open in one language and turn to another. */
const FIRST_STATE_MS = 1_500;
const NOTICE_MS = 5_000;

type Asked<Kind extends DocumentKind> = Extract<DocumentWindow, { kind: Kind }>;

/** What a window needs whatever it shows. */
export interface PageBase {
  readonly source: PageSource;
  readonly shell: HubShell;
  readonly sessionId: string;
  readonly window: ReadonlySignal<WindowState | undefined>;
  readonly settings: ReadonlySignal<SettingsState | undefined>;
  readonly connection: ReadonlySignal<ConnectionState | undefined>;
  /** The window is the one the user works in. */
  readonly isActive: ReadonlySignal<boolean>;
  readonly fontScale: ReadonlySignal<number>;
  /** The window loses the keyboard, or closes: what is not stored yet goes now. */
  onLeave(listener: () => void): void;
  say(text: string): void;
  copyText(text: string): void;
  /** `picky://` leads inside Picky, every other address to the browser. */
  openUrl(url: string): void;
}

export interface DocumentPage<Kind extends DocumentKind> extends PageBase {
  /** Calls `listener` for every request, those made before it listened first, oldest first. */
  onRequest(listener: (window: Asked<Kind>) => void): void;
  /** What a request was about is closed: a window that is loaded again does not bring it back. */
  done(window: Asked<Kind>): void;
}

/** The request in the page's address. Undefined without a Pickle. */
export function addressedWindow(kind: DocumentKind, query: URLSearchParams): DocumentWindow | undefined {
  const sessionId = query.get("sessionId");
  if (!sessionId) return undefined;
  const text = (name: string) => { const value = query.get(name); return value ? { [name]: value } : {}; };
  if (kind === "review") {
    const show = query.get("show");
    return { kind, sessionId, ...(show === "uncommitted" || show === "branch" ? { show } : {}) };
  }
  return { kind, sessionId, ...(kind === "report" ? { ...text("messageId"), ...text("path") } : { ...text("toolCallId"), ...text("start"), ...text("end") }) };
}

function createPage<Kind extends DocumentKind>(kind: Kind, address: Asked<Kind>, source: PageSource, shell: HubShell, page: Window, notice: Signal<{ text: string } | undefined>): DocumentPage<Kind> {
  const { sessionId } = address;
  const window = topicSignal(source, `window/${kind}:${sessionId}`).value;
  const settings = topicSignal(source, "settings").value;
  const isActive = signal(page.document.hasFocus());
  const leaving: Array<() => void> = [];
  let seen = 0;
  const say = (text: string): void => { notice.value = { text }; };
  page.addEventListener("focus", () => { isActive.value = true; });
  page.addEventListener("blur", () => { isActive.value = false; for (const leave of leaving) leave(); });
  page.addEventListener("pagehide", () => {
    for (const leave of leaving) leave();
    void source.command("window.done", { kind, sessionId, through: seen });
  });
  // Picky ends: as when the window closes. client-core takes one command after another, so its answer comes after what was stored.
  shell.onLeave?.(async () => {
    page.dispatchEvent(new Event("pagehide"));
    await source.command("window.done", { kind, sessionId, through: seen });
  });
  return {
    source, shell, sessionId, window, settings, isActive, say,
    connection: topicSignal(source, "connection").value,
    fontScale: computed(() => lookOf(settings.value, systemLanguage()).fontScale),
    onRequest(listener) {
      let isFirst = true;
      window.subscribe((state) => {
        if (!state) return;
        const fresh = state.requests.filter(({ revision }) => revision > seen);
        // Nobody asked client-core: a tab, or a window that outlived it.
        if (fresh.length === 0 && isFirst) listener(address);
        isFirst = false;
        for (const { revision, window: asked } of fresh) {
          seen = revision;
          listener(asked as Asked<Kind>);
        }
      });
    },
    onLeave: (listener) => { leaving.push(listener); },
    done: (closed) => void source.command("window.done", { kind, sessionId, through: seen, window: closed }),
    copyText: (text) => void source.command("shell.writeClipboard", { text }).then((outcome) => { if (!outcome.ok) void navigator.clipboard?.writeText(text).catch(() => undefined); }),
    openUrl(url) {
      if (!/^picky:/i.test(url)) return shell.openExternal(url);
      void source.command("shell.openLink", { url }).then((outcome) => { if (!outcome.ok) say(t("desktop.hub.linkUnknown")); });
    },
  };
}

function Foot({ page: { source, connection }, notice }: { page: PageBase; notice: Signal<{ text: string } | undefined> }): JSX.Element {
  const problem = connectionText(source, connection.value?.status);
  const said = notice.value;
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => { if (notice.peek() === said) notice.value = undefined; }, NOTICE_MS);
    return () => clearTimeout(timer);
  }, [said]);
  return (
    <div class="dw-foot" role="status">
      {said && <p class="dw-line" id="document-notice">{said.text}</p>}
      {problem !== undefined && <p class="dw-line" id="document-connection">{problem}</p>}
    </div>
  );
}

function Look({ page, children }: { page: PageBase; children: JSX.Element }): JSX.Element {
  const settings = page.settings.value;
  const { locale } = lookOf(settings, systemLanguage());
  speak(locale, document.documentElement);
  const { images } = useLook(settings);
  useLayoutEffect(redrawWords, [locale]);
  return <ThemeImages.Provider value={images}>{children}</ThemeImages.Provider>;
}

const firstOf = (state: ReadonlySignal<unknown>): Promise<void> => new Promise((resolve) => {
  const stop = effect(() => { if (state.value !== undefined) resolve(); });
  setTimeout(() => { stop(); resolve(); }, FIRST_STATE_MS);
});

/** `open` gets the page once its settings are there, and returns what the window draws. */
export async function startDocument<Kind extends DocumentKind>(kind: Kind, open: (page: DocumentPage<Kind>) => (() => JSX.Element | null) | Promise<() => JSX.Element | null>): Promise<void> {
  const root = document.getElementById("document")!;
  usePlatformStrings();
  const { locale, ...look } = lookOf(undefined, systemLanguage());
  speak(locale, document.documentElement);
  const unpaint = paint(look, document.documentElement);
  const query = new URLSearchParams(location.search);
  const address = addressedWindow(kind, query) as Asked<Kind> | undefined;
  if (!address) return render(<p class="dw-missing">{t("desktop.card.missing")}</p>, root);
  const isRecorded = __PICKY_RECORDINGS__ && query.has("recording");
  const source = isRecorded ? new RecordedSource({}) : socketSource(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/pages`);
  const notice = signal<{ text: string } | undefined>(undefined);
  const page = createPage(kind, address, source, new BrowserHubShell(window), window, notice);
  if (__PICKY_RECORDINGS__) {
    // For the browser checks: what the page sent, topics to change, and what broke.
    const errors: string[] = [];
    window.addEventListener("error", ({ message }) => errors.push(message));
    window.addEventListener("unhandledrejection", ({ reason }) => errors.push(String(reason)));
    Object.assign(globalThis, { __document: { source, page, errors } });
    if (isRecorded) root.dataset.waiting = "";
  }
  await Promise.all([isRecorded ? firstRecorded(page) : Promise.all([firstOf(page.settings), firstOf(page.window)]), ...[...document.fonts].map((face) => face.load().catch(() => {}))]);
  // Titles and names of tabs are written as the requests are taken.
  speak(lookOf(page.settings.peek(), systemLanguage()).locale, document.documentElement);
  const Content = await open(page);
  // The pointer over a window behind another one lights nothing up.
  startHover({ onPointer: (listener) => {
    const stop = domPointer(document, (point) => listener(page.isActive.peek() ? point : undefined));
    const stopFollowing = page.isActive.subscribe((isActive) => { if (!isActive) listener(undefined); });
    return () => { stop(); stopFollowing(); };
  } }, document);
  unpaint();
  render(<Look page={page}><><Content /><Foot page={page} notice={notice} /></></Look>, root);
  root.dataset.ready = "";
}

/** A check sets the topics after the page is there. */
const firstRecorded = (page: PageBase): Promise<void> => new Promise((resolve) => {
  effect(() => { if (page.settings.value !== undefined && page.window.value !== undefined) resolve(); });
});
