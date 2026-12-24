/** The thirteen pages of the Hub, each from its module in `pages/`. */
import type { HubPageId } from "@ui/hub/model/pages";
import type { HubPageEntry } from "@ui/hub/shell/registry";
import type { HubHost } from "./host";
import { page as calendar } from "./pages/calendar";
import { page as conversation } from "./pages/conversation";
import { page as dashboard } from "./pages/dashboard";
import { page as guides } from "./pages/guides";
import { page as inbox } from "./pages/inbox";
import { page as integrations } from "./pages/integrations";
import { page as meetings } from "./pages/meetings";
import { page as memory } from "./pages/memory";
import { page as plugins } from "./pages/plugins";
import { page as remote } from "./pages/remote";
import { page as settings } from "./pages/settings";
import { page as statistics } from "./pages/statistics";
import { page as vault } from "./pages/vault";
import { dashboardParts, statisticsParts } from "./parts";

export function hubPages(host: HubHost): Record<HubPageId, HubPageEntry> {
  return {
    conversation: conversation(host), inbox: inbox(host), meetings: meetings(host), guides: guides(host), plugins: plugins(host), integrations: integrations(host),
    vault: vault(host), memory: memory(host), calendar: calendar(host), remote: remote(host), settings: settings(host),
    dashboard: dashboard(host, dashboardParts(host)), statistics: statistics(host, statisticsParts(host)),
  };
}
