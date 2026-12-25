/** The statistics, for `host.shared`: the dashboard, the statistics page and the settings read one snapshot under one filter. */
import { ConnectionLost, createStatisticsLoader, type StatisticsAnswer, type StatisticsCommand, type StatisticsLoader } from "@ui/hub/statistics/loader";
import type { HubHost } from "../host";

export const statistics = ({ source }: HubHost): StatisticsLoader => createStatisticsLoader(async (command: StatisticsCommand): Promise<StatisticsAnswer> => {
  const outcome = await (command.type === "configureHubStatistics" ? source.command("statistics.configure", { classificationEnabled: command.classificationEnabled })
    : source.command(command.type === "getHubStatistics" ? "statistics.read" : "statistics.reset", {}));
  if (outcome.ok) return { ok: true, snapshot: outcome.value };
  const { code, message } = outcome.error;
  if (code === "notConnected" || code === "noAnswer") throw new ConnectionLost();
  // Only the daemon's own words are for the user.
  return { ok: false, ...(code === "statisticsFailed" && message !== "" ? { message } : {}) };
});
