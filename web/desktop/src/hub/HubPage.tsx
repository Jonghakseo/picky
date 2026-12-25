/** The Hub's window on client-core and a shell. Its navigator, dialogs and pages last as long as the page does, also while it is hidden. */
import { effect, signal, type Signal } from "@preact/signals";
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useState } from "preact/hooks";
import { t } from "@ui/i18n";
import { createModalHost } from "@ui/hub/model/modal-host";
import { createNavigator } from "@ui/hub/model/navigator";
import { HubWindow } from "@ui/hub/shell/HubWindow";
import { connectionText } from "../page/connection-text";
import type { HubShell } from "../page/shell";
import type { PageSource } from "../page/source";
import { systemLanguage } from "../page/system-language";
import { createHubHost, openHub, type HubHost } from "./host";
import { useOnboarding } from "./onboarding";
import { lookOf, paint, redrawWords, speak } from "./look";
import { hubPages } from "./registry";
import { statistics } from "./shared/statistics";
import { useSidebar } from "./sidebar";

const NOTICE_MS = 5_000;

export interface Hub {
  host: HubHost;
  notice: Signal<{ text: string } | undefined>;
}

/** Everything that outlives the drawing. It follows the shell from now on. */
export function createHub(source: PageSource, shell: HubShell): Hub {
  const notice: Hub["notice"] = signal(undefined);
  const navigator = createNavigator({ isWindowVisible: shell.isVisible.peek() });
  const host = createHubHost({ source, shell, navigator, modals: createModalHost(), say: (text) => { notice.value = { text }; } });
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
    host.say(t("desktop.connection.back"));
  }, [problem, host.isConnected.value]);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => { if (notice.peek() === said) notice.value = undefined; }, NOTICE_MS);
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
  const { locale, appearance, fontScale, theme } = lookOf(hub.host.settings.value, systemLanguage());
  const root = document.documentElement;
  speak(locale, root);
  useLayoutEffect(() => paint({ appearance, fontScale, theme }, root), [appearance, fontScale, theme]);
  // As the Mac's window: another language changes the words and nothing else.
  useLayoutEffect(redrawWords, [locale]);
  return <><Window host={hub.host} fontScale={fontScale} /><Foot {...hub} /></>;
}
