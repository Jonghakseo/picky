import "@ui/hub/statistics/statistics.css";
import type { JSX } from "preact";
import { useEffect, useMemo } from "preact/hooks";
import type { HubPageProps } from "@ui/hub/shell/registry";
import { StatisticsPage } from "@ui/hub/statistics/StatisticsPage";
import type { HubHost, HubPageModule } from "../host";
import type { StatisticsParts } from "../parts";
import { statistics } from "../shared/statistics";
import { useTopic } from "../topics";

function Statistics({ host, parts, ...props }: HubPageProps & { host: HubHost; parts: StatisticsParts }): JSX.Element {
  const loader = host.shared(statistics);
  const { load, filter, lastRefreshedAt } = loader.state.value;
  const activity = useTopic(host, "hubActivity", props.isActive);
  const rows = useTopic(host, "dock", props.isActive)?.rows;
  const openable = useMemo(() => new Set(Object.keys(rows ?? {})), [rows]);
  const isConnected = host.isConnected.value;
  // Also after the connection came back: what failed for want of it is asked again.
  useEffect(() => { if (props.isActive && isConnected) loader.refreshIfNeeded(); }, [props.isActive, isConnected]);
  return (
    <StatisticsPage
      {...props}
      data={{ load, filter, ...(lastRefreshedAt === undefined ? {} : { lastRefreshedAt }), activity: activity?.days ?? {}, earned: activity?.earned ?? {}, openable }}
      // The section of the plan limits asks for them itself, once it is drawn.
      actions={{ refresh: () => void loader.refresh(), refreshLimits: () => {}, setFilter: loader.setFilter, openPickle: (id) => void host.openPickle(id) }}
      {...(parts.planLimits ? { planLimits: parts.planLimits } : {})}
    />
  );
}

export const page: HubPageModule<StatisticsParts> = (host, parts) => ({ component: (props) => <Statistics {...props} host={host} parts={parts} /> });
