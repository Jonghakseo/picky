/** Hub > Statistics (`PickyHubStatisticsPage`). `createStatisticsLoader` holds what the page draws. */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { t } from "../../i18n";
import { HubTextLink } from "../components/buttons";
import { HubColumn, HubInlineStatus, HubLoadingRow, HubPageHeader } from "../components/states";
import type { StatisticsTab } from "../model/navigator";
import { takeRequest, type HubPageProps } from "../shell/registry";
import type { ActivityDays, EarnedMedals } from "./badges";
import { BadgesTab } from "./BadgesTab";
import { relativeText, weekRules, type WeekRules } from "./calendar";
import { HallOfFameTab } from "./HallOfFameTab";
import type { StatisticsLoad } from "./loader";
import { ANCHOR_ID, RhythmTab } from "./RhythmTab";
import type { StatisticsFilter } from "./snapshot";
import { UsageTab } from "./UsageTab";

export interface StatisticsData {
  load: StatisticsLoad;
  lastRefreshedAt?: number;
  /** The dashboard draws the same slice. */
  filter: StatisticsFilter;
  /** Uses of Picky by day, for the first twelve badges. */
  activity: ActivityDays;
  /** Medals written down so far. `recordMedals` says what to add. */
  earned: EarnedMedals;
  /** Pickles that still exist. */
  openable: ReadonlySet<string>;
}
export interface StatisticsActions {
  refresh(): void;
  /** The accounts' plan limits, which the AI usage tab shows on top. */
  refreshLimits(): void;
  setFilter(filter: StatisticsFilter): void;
  openPickle(id: string): void;
}
export interface StatisticsPageProps extends HubPageProps {
  data: StatisticsData;
  actions: StatisticsActions;
  /** The "Plan limits" section. It does not wait for the statistics. */
  planLimits?: () => ComponentChildren;
  /** First day and weekend of the system's region; from the language without it. */
  week?: WeekRules;
  now?: () => number;
}

const TABS: readonly StatisticsTab[] = ["rhythm", "badges", "hallOfFame", "usage"];
const tabTitle = (tab: StatisticsTab): string => ({ rhythm: t("hub.stats.tab.rhythm"), badges: t("hub.stats.tab.badges"), hallOfFame: t("hub.stats.tab.hallOfFame"), usage: t("hub.stats.tab.usage") })[tab];

function Tabs({ selected, onSelect }: { selected: StatisticsTab; onSelect: (tab: StatisticsTab) => void }): JSX.Element {
  const list = useRef<HTMLDivElement>(null);
  return (
    <div ref={list} class="st-tabs" role="tablist" aria-label={t("hub.stats.tabs.accessibility")} onKeyDown={(event) => {
      const next = TABS.indexOf(selected) + ({ ArrowLeft: -1, ArrowRight: 1 }[event.key] ?? 0);
      if (next === TABS.indexOf(selected) || !TABS[next]) return;
      event.preventDefault();
      onSelect(TABS[next]);
      (list.current!.children[next] as HTMLElement).focus();
    }}>
      {TABS.map((tab) => <button key={tab} type="button" role="tab" class="st-tab hb-focus" id={`hub-statistics-tab-${tab}`} aria-selected={tab === selected} aria-controls="hub-statistics-panel" tabIndex={tab === selected ? 0 : -1} onClick={() => onSelect(tab)}>{tabTitle(tab)}</button>)}
    </div>
  );
}

export function StatisticsPage({ navigator, data, actions, planLimits, week: region, now: clock = Date.now }: StatisticsPageProps): JSX.Element {
  const [tab, setTab] = useState<StatisticsTab>("rhythm");
  const [anchor, setAnchor] = useState<{ id: string }>();
  const { statistics: request } = navigator.state.value.requests;
  const fallback = useMemo(() => weekRules(), []);
  const { load, lastRefreshedAt, filter, activity, earned, openable } = data;
  const [week, now] = [region ?? fallback, clock()];

  useEffect(() => {
    if (!request) return;
    const taken = takeRequest(navigator, "statistics")!;
    setTab(taken.tab);
    if (taken.anchor) setAnchor({ id: ANCHOR_ID[taken.anchor] });
  }, [request]);
  // Once the tab the link names is drawn.
  useEffect(() => { if (anchor) document.getElementById(anchor.id)?.scrollIntoView({ block: "start" }); }, [anchor]);

  return (
    <HubColumn>
      <HubPageHeader title={t("hub.nav.statistics")} subtitle={t("hub.page.statistics.subtitle")} />
      <Tabs selected={tab} onSelect={setTab} />
      <div class="st-panel" id="hub-statistics-panel" role="tabpanel" aria-labelledby={`hub-statistics-tab-${tab}`}>
        {tab === "usage" && planLimits && <div class="st-limits" id={ANCHOR_ID.planLimits}>{planLimits()}</div>}
        {load.kind === "failed" ? <HubInlineStatus tone="error" message={load.message} action={{ title: t("hub.common.retry"), onPress: actions.refresh }} /> : load.kind !== "loaded" ? <HubLoadingRow message={t("hub.stats.loading")} /> : (
          <>
            {tab === "rhythm" && <RhythmTab snapshot={load.snapshot} filter={filter} now={now} week={week} onFilter={actions.setFilter} onOpenDashboard={() => navigator.send({ type: "select", page: "dashboard" })} />}
            {tab === "badges" && <BadgesTab snapshot={load.snapshot} activity={activity} earned={earned} now={now} week={week} />}
            {tab === "hallOfFame" && <HallOfFameTab snapshot={load.snapshot} now={now} openable={openable} onOpen={actions.openPickle} />}
            {tab === "usage" && <UsageTab snapshot={load.snapshot} now={now} />}
            <footer class="st-footer">
              {lastRefreshedAt !== undefined && <span>{t("hub.stats.updated", relativeText(lastRefreshedAt, now))}</span>}
              <HubTextLink title={t("hub.stats.refresh")} onPress={() => { actions.refresh(); if (tab === "usage") actions.refreshLimits(); }} />
            </footer>
          </>
        )}
      </div>
    </HubColumn>
  );
}
