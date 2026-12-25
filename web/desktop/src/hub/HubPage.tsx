/** The Hub's window on client-core and a shell. Its navigator, dialogs and pages last as long as the page does, also while it is hidden. */
import { failureText } from "@ui/hub/settings/model/failure";
import { effect, signal, type Signal } from "@preact/signals";
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useState } from "preact/hooks";
import { t } from "@ui/i18n";
import { createModalHost } from "@ui/hub/model/modal-host";
import { createNavigator } from "@ui/hub/model/navigator";
import { HubWindow } from "@ui/hub/shell/HubWindow";
import { ThemeImages } from "@ui/desktop/ThemePicture";
import { connectionText } from "../page/connection-text";
import type { HubShell } from "../page/shell";
import type { PageSource } from "../page/source";
import { systemLanguage } from "../page/system-language";
import { createHubHost, openHub, type HubHost } from "./host";
import { useFront } from "./front";
import { useOnboarding } from "./onboarding";
import { useLook } from "../page/look";
import { isTextSizeAction, textSize } from "../page/text-size";
import { shortcutFor } from "../hud/shortcuts";
import { lookOf, redrawWords, speak } from "./look";
import { hubPages } from "./registry";
import { saveFailure } from "./settings-data";
import { statistics } from "./shared/statistics";
import { useSidebar } from "./sidebar";

const NOTICE_MS = 5_000;

export interface Hub {
  host: HubHost;
  /** `isRefusal`: settings that did not hold, one line for each. */
  notice: Signal<{ text: string; isRefusal?: true } | undefined>;
}

/** Everything that outlives the drawing. It follows the shell from now on. */
export function createHub(source: PageSource, shell: HubShell): Hub {
  const notice: Hub["notice"] = signal(undefined);
  const navigator = createNavigator({ isWindowVisible: shell.isVisible.peek() });
  const host = createHubHost({ source, shell, navigator, modals: createModalHost(), say: (text) => { notice.value = { text }; } });
  // A change that waited for the Host did not hold: whoever made it was told that it was saved.
  let told = 0;
  effect(() => {
    const refused = (host.settings.value?.refused ?? []).filter(({ id }) => id > told);
    if (refused.length === 0) return;
    told = refused.at(-1)!.id;
    const lines = refused.map(({ code, message, value }) => failureText({ ...saveFailure({ code, message, uncertain: false }), ...(typeof value === "string" ? { path: value } : {}) }));
    // The two owners of the settings answer one after the other.
    const standing = notice.peek();
    notice.value = { text: [...(standing?.isRefusal ? [standing.text] : []), ...lines].join("\n"), isRefusal: true };
  });
  effect(() => navigator.send({ type: "windowVisible", visible: shell.isVisible.value }));
  shell.onOpen((opening) => openHub(host, opening));
  return { host, notice };
}

/** One line at the foot of the window: why nothing is live, or for a moment what an action came to. */
function Foot({ host, notice }: Hub): JSX.Element {
  const problem = connectionText(host.source, host.connection.value?.status);
  const [wasGone, setWasGone] = useState(false);
  const said = notice.value;
  useEffect(() => {
    if (problem !== undefined) return setWasGone(true);
    if (!wasGone || !host.isConnected.value) return;
    setWasGone(false);
    // What did not hold is told as the connection comes back, and says that it is.
    if (!notice.peek()?.isRefusal) host.say(t("desktop.connection.back"));
  }, [problem, host.isConnected.value]);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => { if (notice.peek() === said) notice.value = undefined; }, NOTICE_MS * said.text.split("\n").length);
    return () => clearTimeout(timer);
  }, [said]);
  return (
    <div class="hw-foot" role="status">
      {said && <p class="hw-line" id="hub-notice">{said.text}</p>}
      {problem !== undefined && <p class="hw-line" id="hub-connection">{problem}</p>}
    </div>
  );
}

function Window({ host, fontScale }: { host: HubHost; fontScale: number }): JSX.Element {
  const pages = useMemo(() => hubPages(host), []);
  const sidebar = useSidebar(host);
  const onboarding = useOnboarding(host);
  const name = host.settings.value?.values["mainAgent.displayName"];
  return (
    <HubWindow
      navigator={host.navigator} modals={host.modals} pages={pages} sidebar={sidebar} fontScale={fontScale} mainAgentName={typeof name === "string" && name !== "" ? name : "Picky"}
      onClose={() => host.shell.close()} onRefreshStatistics={() => host.shared(statistics).refreshIfNeeded()} {...(onboarding ? { onboarding } : {})}
    />
  );
}

export function HubPage({ hub }: { hub: Hub }): JSX.Element {
  const { host } = hub;
  const settings = host.settings.value;
  const { locale } = lookOf(settings, systemLanguage());
  const root = document.documentElement;
  speak(locale, root);
  const size = useMemo(() => textSize(host.source, (failure) => host.say(saveFailure(failure).detail!)), []);
  useLayoutEffect(() => size.follow(settings), [settings]);
  useEffect(() => {
    const down = (event: KeyboardEvent): void => {
      const action = event.defaultPrevented || event.isComposing ? undefined : shortcutFor(event)?.action;
      if (action === undefined || !isTextSizeAction(action)) return;
      size.change(action);
      event.preventDefault();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, []);
  useFront(host);
  const { fontScale, images } = useLook(settings, size.value.value);
  // As the Mac's window: another language changes the words and nothing else.
  useLayoutEffect(redrawWords, [locale]);
  return <ThemeImages.Provider value={images}><Window host={host} fontScale={fontScale} /><Foot {...hub} /></ThemeImages.Provider>;
}
