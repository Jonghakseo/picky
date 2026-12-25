/** What a page draws that belongs to another page. The registry hands it over. */
import "@ui/hub/plugins/plugins.css";
import "@ui/hub/statistics/statistics.css";
import type { ComponentChildren, JSX } from "preact";
import { useMemo } from "preact/hooks";
import type { DashboardParts } from "@ui/hub/dashboard/DashboardPage";
import type { MedalHighlight } from "@ui/hub/dashboard/cards";
import { PluginDialog } from "@ui/hub/plugins/view/PluginDialog";
import type { Tier } from "@ui/hub/statistics/badges";
import { Disc } from "@ui/hub/statistics/BadgesTab";
import { weekRules } from "@ui/hub/statistics/calendar";
import { HabitBlock } from "@ui/hub/statistics/HabitBlock";
import type { HubHost } from "./host";
import { plugins } from "./shared/plugins";
import { statistics } from "./shared/statistics";

const TIER: Record<MedalHighlight["tier"], Tier> = { bronze: 1, silver: 2, gold: 3 };

/** `PickyHubActivityHabitView` on the dashboard: nothing until the statistics are there. */
function Habit({ host }: { host: HubHost }): JSX.Element | null {
  const { load } = host.shared(statistics).state.value;
  const week = useMemo(() => weekRules(), []);
  return load.kind === "loaded" ? <HabitBlock records={load.snapshot.records} now={Date.now()} week={week} /> : null;
}

export const dashboardParts = (host: HubHost): DashboardParts => ({
  habit: () => <Habit host={host} />,
  // The metals are colors of the statistics panel; its space above belongs to that page's tabs.
  medalDisc: ({ icon, tier }) => <span class="st-panel" style={{ padding: 0 }}><Disc icon={icon} tier={TIER[tier]} size={44} /></span>,
  pluginDetail: (id, close) => {
    const model = host.shared(plugins);
    const item = model.item(id);
    return item ? <PluginDialog opened={item} model={model} onClose={close} /> : null;
  },
});

export interface StatisticsParts {
  /** "Plan limits" of the usage tab (`PickyHubUsageLimitsSection`). Undefined: the section is not on the page. */
  planLimits?: () => ComponentChildren;
}
/** web/ui has not drawn that section, and client-core has no limits. As on the Mac without a plan, there is no section. */
export const statisticsParts = (_host: HubHost): StatisticsParts => ({});
