/** The sidebar's data and actions. What client-core or the shell does not have yet says so when it is asked for. */
import { t } from "@ui/i18n";
import type { HubSidebarProps } from "@ui/hub/shell/Sidebar";
import { withDockVisible, type DockVisibility } from "@ui/hub/model/dock-control";
import type { AppSettings } from "@ui/hub/settings/model/types";
import type { SettingChange, SettingsState } from "../../../client-core/src/page/protocol";
import { pageLook } from "../page/look";
import type { HubHost } from "./host";
import { openFeedback } from "./shared/feedback";
import { useTopic } from "./topics";

export function dockVisibility(settings: SettingsState | undefined): DockVisibility {
  const app = settings?.app?.values as AppSettings | undefined;
  return { defaultVisible: app?.hudDockVisible ?? true, byDisplay: app?.hudDockVisibilityByDisplayID ?? {} };
}

/** Undefined when it is so already. Only this display's entry changes, so a change of another display meanwhile stays. */
export function dockChange(visibility: DockVisibility, display: string, isVisible: boolean): SettingChange | undefined {
  const next = withDockVisible(visibility, display, isVisible);
  if (next === visibility) return undefined;
  const path = ["hudDockVisibilityByDisplayID", display];
  return Object.hasOwn(next.byDisplay, display) ? { path, value: isVisible } : { path, remove: true };
}

/** The theme's own, over Picky's. */
function wordmark(settings: SettingsState | undefined): Pick<HubSidebarProps, "logo"> {
  const logo = pageLook(settings).theme?.images?.["logo.hub"];
  return typeof logo === "object" && logo.file !== undefined ? { logo: { url: logo.file, rendering: logo.rendering ?? "template" } } : {};
}

export function useSidebar(host: HubHost): Omit<HubSidebarProps, "navigator"> {
  const { source, shell, say } = host;
  const inbox = useTopic(host, "inbox");
  const unreadNotes = useTopic(host, "meetings")?.unreadNotes ?? 0;
  const isLocked = useTopic(host, "remote")?.access?.lock !== undefined;
  const settings = host.settings.value;
  const visibility = dockVisibility(settings);
  const display = shell.display.value;
  const change = async (next: SettingChange | undefined): Promise<void> => {
    if (!next) return;
    const outcome = await source.command("settings.change", { changes: [next] });
    if (!outcome.ok) say(outcome.error.uncertain ? t("desktop.action.uncertain") : outcome.error.code === "notConnected" ? t("desktop.hub.saveOffline") : t("desktop.action.failed", outcome.error.message));
  };
  const newCount = inbox?.newCount ?? 0;
  return {
    badges: { inbox: { count: newCount, label: t(newCount === 1 ? "hub.inbox.newCount.one" : "hub.inbox.newCount.other", newCount) }, meetings: { count: unreadNotes, label: t(unreadNotes === 1 ? "hub.meetings.unreadNotesCount.one" : "hub.meetings.unreadNotesCount.other", unreadNotes) }, ...(isLocked ? { remote: { isLocked } } : {}) },
    dock: { displays: shell.displays.value, visibility, ...(display === undefined ? {} : { hubDisplay: display }) },
    quit: { requiresRestart: settings?.requiresRestart === true, hostRunsInBackground: host.connection.value?.host?.lifetime === "background", isBusy: false },
    ...wordmark(settings),
    appearance: (settings?.app?.values as AppSettings | undefined)?.appearance ?? "dark",
    ...(shell.version === undefined ? {} : { version: shell.version }),
    actions: {
      // Never pressed: without an updater there is no row.
      runUpdate: () => {},
      setDockVisible: (id, isVisible) => void change(dockChange(dockVisibility(host.settings.peek()), id, isVisible)),
      sendFeedback: () => openFeedback(host),
      setAppearance: (appearance) => void change({ path: ["appearance"], value: appearance }),
      quit: (choice) => (shell.quit ? shell.quit(choice) : say(t("desktop.hub.needsApp"))),
    },
  };
}
