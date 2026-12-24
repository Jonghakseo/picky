/** The statistics, for `host.shared`: the dashboard, the statistics page and the settings read one snapshot. */
import { ConnectionLost, createStatisticsLoader, type StatisticsCommand, type StatisticsLoader } from "@ui/hub/statistics/loader";
import type { StatisticsSnapshot } from "@ui/hub/statistics/snapshot";
import type { HubHost } from "../host";
import { pendingCommand } from "../topics";

export function statistics(host: HubHost): StatisticsLoader {
  return createStatisticsLoader(async (command: StatisticsCommand) => {
    const { type, ...args } = command;
    const outcome = await pendingCommand<StatisticsSnapshot>(host, `statistics.${type}`, args);
    if (outcome.ok) return { ok: true, snapshot: outcome.value };
    if (outcome.error.code === "notConnected" || outcome.error.code === "noAnswer") throw new ConnectionLost();
    return { ok: false };
  });
}
