/**
 * Entry point. Picks a transport (gateway or `?demo=1` fixtures), asks who this
 * device is, and renders the shell.
 */
import { setNewBuildCheck } from "./ui/lazy";
import { render } from "preact";
import { effect } from "@preact/signals";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/room-list.css";
import "./styles/screens.css";
import "./styles/wide.css";
import "./styles/a11y.css";
import "./styles/splash.css";
import { AppUpdater, RELOAD_RETRY_MS, documentBuildId, isTextEntry, reloadFromNetwork } from "./app/app-update";
import { setAppBadge, startAppBadge } from "./app/app-badge";
import { phoneDiagnostics } from "./app/diagnostics";
import { watchConnection } from "./app/connection-grace";
import { GatewayTransport, RECONNECT_MAX_MS, RECONNECT_MIN_MS } from "./app/gateway-transport";
import { resolveLocale, setLocale } from "./app/i18n";
import { currentLayout } from "./app/layout";
import { launchVerdict, rememberPaired, rememberedPaired, watchReach } from "./app/launch-pairing";
import { askMe, type MeAnswer } from "./app/me-answer";
import { openOfflineCache } from "./app/offline-cache";
import { lockedUntilMs } from "./app/pairing";
import { OfflineCopy } from "./app/offline-copy";
import { currentPlatform, viewportContent } from "./app/platform";
import { rememberedRemoteLock, watchRemoteLock } from "./app/remote-lock";
import { dismissSplashWhen, showSplashStatus } from "./app/splash";
import { currentLocation } from "./app/navigation";
import { parseLocation } from "./app/router";
import { closeNotifications, pageNotifications, startNotificationCleanup } from "./app/shown-notifications";
import { AppStore } from "./app/store";
import { loadMarkdownRenderer } from "./room/markdown/Markdown";
import { addressWithoutFresh } from "./sw-navigate";
import { App } from "./screens/App";
// After App: esbuild orders CSS by import, and the phone layer must come after the room styles it adjusts.
import "./styles/phone.css";

/** `false` in production builds (web/build.mjs), which drops the demo fixtures from the bundle. */
declare const __PICKY_DEMO__: boolean;

/** This page's build, from its own `index.html` (web/build.mjs writes the meta). */
const runningBuild = documentBuildId(document.querySelector<HTMLMetaElement>('meta[name="picky-build"]')?.content);
/** The build this tab already reloaded for, so a stale shell cannot make it reload in a loop. */
const RELOADED_FOR_KEY = "picky.reloadedForBuild";

// When the bundle started running, for settings' "Connection diagnostics".
phoneDiagnostics.mark("script");

// A reload into a new build asked the network first (sw-navigate.ts `FRESH_PARAM`); the address goes back to the page's own.
const landedFresh = addressWithoutFresh(location.href);
if (landedFresh) history.replaceState(history.state, "", landedFresh);

const params = new URLSearchParams(location.search);
const demo = __PICKY_DEMO__ && params.get("demo") === "1";

// Same review parameters the prototypes accept, so a screenshot of the app and
// a screenshot of the mockup can be compared directly.
const theme = params.get("theme");
if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
const scale = Number(params.get("scale"));
if (Number.isFinite(scale) && scale > 0) document.documentElement.style.setProperty("--hud-font-scale", String(scale));

const locale = resolveLocale(navigator.language);
setLocale(locale);
document.documentElement.lang = locale;
showSplashStatus();

let platform = currentPlatform();

// The markdown renderer is a chunk of its own (room/markdown/Markdown.tsx): a launch into a conversation or a file
// preview asks for it before anything else runs, alongside the saved copy and the gateway's answer.
const firstRoute = parseLocation(location.pathname, location.search, location.hash).route.name;
if (firstRoute === "room" || firstRoute === "preview") void loadMarkdownRenderer();

// Before the first tap: iOS must not zoom into the composer when it takes focus (platform.ts `viewportContent`).
const viewportMeta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
if (viewportMeta) viewportMeta.content = viewportContent(viewportMeta.content, platform.ios);

async function boot(): Promise<void> {
  if (__PICKY_DEMO__ && demo) {
    const [{ DemoTransport }, scenarios] = await Promise.all([import("./demo/demo-transport"), import("./demo/scenario")]);
    const scenario = scenarios.readScenario(params.get("state"));
    if (scenario === "share" || scenario === "shareUnpaired" || scenario === "shareUnverified" || scenario === "shareUnverifiedLong") {
      await import("./demo/demo-share").then((module) => module.seedDemoShare(scenario !== "share" && scenario !== "shareUnpaired", scenario === "shareUnverifiedLong"));
    }
    platform = scenarios.scenarioPlatform(scenario, platform);
    const transport = new DemoTransport(scenarios.scenarioTransportOptions(scenario));
    const store = new AppStore(transport);
    // Demo builds only: the browser checks drive the fake Mac and read the store (web/tools/room-flow-check.mjs).
    // `openOfflineCache` too, so a check can open the saved copy an earlier version left (the demo itself saves none).
    (globalThis as { __pickyDemo?: unknown }).__pickyDemo = { control: transport.control, store, openOfflineCache };
    store.pairing.value = scenarios.scenarioPairing(scenario);
    store.pairLockedUntil.value = scenarios.scenarioPairLockedUntil(scenario, Date.now());
    store.deviceOnline.value = scenarios.scenarioDeviceOnline(scenario);
    store.remoteLocked.value = scenarios.scenarioRemoteLocked(scenario);
    store.revokedForInactivity.value = scenario === "inactiveRevoked";
    // `neverReached`: Retry asks a Mac that never answers, so the button spins for a moment and the screen stays.
    store.setReachRetry(() => {
      store.reachChecking.value = true;
      setTimeout(() => (store.reachChecking.value = false), 1_000);
    });
    // A locked gateway welcomes nobody: the demo's lock screen waits for `control.unlockRemote`.
    if (store.pairing.value === "paired" && !store.remoteLocked.value) store.start();
    watchConnection(store, document);
    mount(store);
    // Screenshots capture the screen right away; `&splash=1` keeps the splash up for review.
    if (params.get("splash") !== "1") document.getElementById("splash")?.remove();
    return;
  }

  const transport = new GatewayTransport({
    locale,
    isVisible: () => document.visibilityState === "visible",
    onRevoked: () => store.markRevoked(),
    onRemoteLocked: () => store.markRemoteLocked(),
  });
  const store = new AppStore(transport);
  // Locked when this phone last heard: the lock screen, not the saved copy, until the gateway says otherwise.
  store.remoteLocked.value = rememberedRemoteLock();
  /** Set once the launch's own `/api/me` answer was applied; asking again while locked waits for it. */
  let lockWatch = false;
  startAppBadge(store);
  startNotificationCleanup(store, {
    route: () => currentLocation.value.route,
    layout: currentLayout,
    isVisible: () => document.visibilityState === "visible",
  });
  const cache = openOfflineCache();
  const offline = cache ? new OfflineCopy(store, cache) : undefined;
  offline?.start();
  watchConnection(store, document);
  mount(store);
  dismissSplashWhen(() => store.pairing.value !== "unknown");
  const updater = startAppUpdater(store);

  // The notice distinguishes an offline device from an unreachable Mac; the transport reconnects on `online` itself.
  const readOnline = (): void => {
    store.deviceOnline.value = navigator.onLine !== false;
    // Back online on the "can't reach your Mac" screen: ask now rather than at the end of the backoff.
    if (store.deviceOnline.value && store.pairing.value === "unreachable") reachWatcher.ask(true);
  };
  readOnline();
  window.addEventListener("online", readOnline);
  window.addEventListener("offline", readOnline);

  document.addEventListener("visibilitychange", () => {
    const visible = document.visibilityState === "visible";
    transport.send({ type: "visibility", visible });
    // Checks a socket held from before too: one that died in the background still looks open.
    if (visible) {
      transport.reconnectNow();
      if (lockWatch && store.remoteLocked.value) lockWatcher.ask(true);
      if (store.pairing.value === "unreachable") reachWatcher.ask(true);
    } else offline?.flush();
    updater?.check();
  });

  // Asked first and read later: a Mac that is asleep behind Tailscale can take a long time to fail.
  const answer = askMe(transport);
  void answer.then(() => phoneDiagnostics.mark("me"));
  // A saved copy exists only on a phone that was paired and not revoked, so it can be read
  // while the Mac is still being asked; the copy's own device must match the answer.
  const savedBy = await offline?.restore().catch(() => undefined);
  if (savedBy && store.pairing.value === "unknown") store.pairing.value = "paired";

  // The socket started for this launch, at most once until an answer stops it.
  let socketStarted = false;
  const startSocket = (): void => {
    if (socketStarted) return;
    socketStarted = true;
    store.start();
  };
  const stopSocket = (): void => {
    if (!socketStarted) return;
    socketStarted = false;
    store.stop();
  };
  // A phone that was paired opens its socket now rather than after `/api/me` answers: that answer is another round trip
  // through the tunnel, and the socket's cookie is the one `/api/me` checks. An answer that says otherwise (unpaired,
  // locked) stops it below.
  if (savedBy && !store.remoteLocked.value) startSocket();

  const apply = async (result: MeAnswer, afterLockout = false): Promise<void> => {
    const verdict = launchVerdict(result, {
      pairedBefore: savedBy !== undefined || rememberedPaired(),
      afterLockout,
      pairing: store.pairing.value,
    });
    if (verdict.kind === "stale") return;
    if (result.kind === "me") {
      const me = result.me;
      store.pairLockedUntil.value = undefined;
      store.insecure.value = me.insecure;
      if (me.paired && me.device) {
        store.bindDraftDevice(me.device.id, savedBy);
        store.device.value = me.device;
      }
      if (me.paired === false) {
        store.forgetDrafts();
        // Disconnected while the app was closed: no room list will come to clear what the last pushes left on the icon.
        void setAppBadge(navigator, 0);
        void closeNotifications(pageNotifications, () => true);
      }
      if (!me.paired || (savedBy && me.device && me.device.id !== savedBy)) await offline?.forget();
      // The pairing screen stays usable during a lockout, so the phone may have paired while the forgetting above ran.
      if (afterLockout && store.pairing.value !== "unpaired") return;
      rememberPaired(me.paired);
      store.pairing.value = me.paired ? "paired" : "unpaired";
      // The old cookie is cleared with this answer, so the reason is kept on the phone until it pairs again.
      if (me.paired || me.revoked) store.setRevokedForInactivity(me.revoked === "inactivity");
      if (me.paired) startSocket();
      else stopSocket();
    } else if (verdict.kind === "remoteLocked") {
      // Every device is locked out until the Mac turns it back on: the lock screen, asked again below.
      store.markRemoteLocked();
      socketStarted = false;
    } else if (verdict.kind === "lockedOut") {
      stopSocket();
      // The gateway's lockout answers every request from this address with 429, so it is
      // not "unreachable": reconnecting would only fail again. Show the pairing screen with
      // the time left, keep the saved copy, and ask again once the block lifts.
      const untilMs = lockedUntilMs(verdict.retryAfterSeconds, Date.now());
      store.pairLockedUntil.value = untilMs;
      store.pairing.value = "unpaired";
      setTimeout(() => {
        if (store.pairing.value !== "unpaired") return;
        void askMe(transport).then((next) => apply(next, true));
      }, Math.max(0, untilMs - Date.now()) + 1_000);
    } else if (verdict.kind === "keepPairScreen") {
      // The pairing screen is already up and nothing says this phone was paired: keep it.
      store.pairLockedUntil.value = undefined;
    } else if (verdict.kind === "offlinePaired") {
      store.pairLockedUntil.value = undefined;
      // A phone paired here and the gateway out of reach (airplane mode, Mac asleep): its rooms with the connection
      // notice, not the pairing screen, which would be wrong and alarming.
      store.pairing.value = "paired";
      startSocket();
    } else {
      // Never paired here and no answer: a room list would only say "reconnecting" with no way to pair. The
      // "can't reach your Mac" screen asks again until the gateway answers, then pairing follows as on any first open.
      store.pairLockedUntil.value = undefined;
      stopSocket();
      store.pairing.value = "unreachable";
      reachWatcher.ask();
    }
  };
  const reachWatcher = watchReach({
    ask: () => askMe(transport),
    waiting: () => store.pairing.value === "unreachable" && !store.remoteLocked.value,
    reached: (next) => apply(next),
    checking: (on) => (store.reachChecking.value = on),
    minMs: RECONNECT_MIN_MS,
    maxMs: RECONNECT_MAX_MS,
  });
  store.setReachRetry(() => reachWatcher.ask(true));
  // While locked, `/api/me` is asked again on the reconnect schedule; the first answer that is not "locked" carries on.
  const lockWatcher = watchRemoteLock({
    ask: () => askMe(transport),
    locked: () => store.remoteLocked.value,
    unlocked: async (next) => {
      // A socket a launch with no answer kept retrying is replaced by the one `apply` starts.
      store.stop();
      socketStarted = false;
      store.clearRemoteLock();
      await apply(next);
    },
    minMs: RECONNECT_MIN_MS,
    maxMs: RECONNECT_MAX_MS,
  });

  await apply(await answer);
  lockWatch = true;
  effect(() => {
    if (store.remoteLocked.value) lockWatcher.ask();
  });

  void navigator.serviceWorker?.register("/sw.js", { scope: "/" }).catch(() => {
    // No service worker means no offline shell and no push; everything else works.
  });
}

/**
 * Reloads into the bundle the gateway serves once it differs from this page's
 * and nothing would be lost (app/app-update.ts). The gateway names its bundle
 * in every `welcome`, so a phone that reconnects after a Picky update learns of
 * it then.
 */
function startAppUpdater(store: AppStore): AppUpdater | undefined {
  if (!runningBuild) return undefined;
  const updater = new AppUpdater(runningBuild, {
    facts: () => ({
      visible: document.visibilityState === "visible",
      interacting:
        isTextEntry(document.activeElement as HTMLInputElement | null) ||
        document.querySelector('[role="dialog"], [role="menu"], [aria-modal="true"]') !== null,
      busy: store.reloadWouldLoseWork,
    }),
    attempted: () => readSession(RELOADED_FOR_KEY),
    markAttempted: (buildId) => writeSession(RELOADED_FOR_KEY, buildId),
    forgetAttempt: () => removeSession(RELOADED_FOR_KEY),
    reload: reloadFromNetwork,
    later: (check) => {
      const timer = setTimeout(check, RELOAD_RETRY_MS);
      return () => clearTimeout(timer);
    },
  });
  effect(() => updater.offer(store.webBuildId.value));
  // Leaving a field is the usual moment a waiting reload becomes safe; wait for focus to settle.
  document.addEventListener("focusout", () => setTimeout(() => updater.check(), 0));
  return updater;
}

function readSession(key: string): string | undefined {
  try {
    return globalThis.sessionStorage?.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function removeSession(key: string): void {
  try {
    globalThis.sessionStorage?.removeItem(key);
  } catch {
    // Nothing stored to remove.
  }
}

function writeSession(key: string, value: string): boolean {
  try {
    if (!globalThis.sessionStorage) return false;
    globalThis.sessionStorage.setItem(key, value);
    return globalThis.sessionStorage.getItem(key) === value;
  } catch {
    return false;
  }
}

function mount(store: AppStore): void {
  // A chunk that did not arrive while the gateway serves another build is gone for good: screens offer a reload (ui/lazy.tsx).
  setNewBuildCheck(() => {
    const served = store.webBuildId.value;
    return runningBuild !== undefined && served !== undefined && served !== runningBuild;
  });
  const root = document.getElementById("app");
  if (!root) return;
  preloadMarkdown(store);
  render(<App store={store} platform={platform} buildId={runningBuild ?? "dev"} demo={demo} />, root);
}

/**
 * Any first screen other than a conversation asks for the markdown renderer once it knows what to show (a launch into
 * a conversation asked at the start, above), so the renderer does not compete with the first screen's own requests and
 * a room opened later finds it there.
 */
function preloadMarkdown(store: AppStore): void {
  let asked = false;
  effect(() => {
    if (asked || store.pairing.value === "unknown") return;
    asked = true;
    setTimeout(() => void loadMarkdownRenderer(), 0);
  });
}

void boot();
