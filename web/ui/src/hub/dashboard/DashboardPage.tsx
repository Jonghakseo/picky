/** The Hub's dashboard (`PickyHubDashboardPage`): what needs the user, what comes next, and ways into the other pages. */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { hubTokens } from "../../desktop/tokens/hub";
import { ThemePicture, useThemeImage } from "../../desktop/ThemePicture";
import { Mark } from "../../icon/Mark";
import { t } from "../../i18n";
import type { JobsRead } from "../calendar/model/types";
import { HubColumn, HubInlineStatus, HubLoadingRow, HubSectionHeading } from "../components/states";
import type { Guide } from "../guides/catalog";
import type { MediaUrl } from "../guides/GuideViewer";
import type { IdentityState } from "../settings/model/name-editor";
import type { SettingsActions } from "../settings/model/types";
import { NameEditor } from "../settings/view/NameEditor";
import type { HubPageProps } from "../shell/registry";
import { AttentionCard, HealthCard, MedalStrip, RemoteRow, ShareRow, UpcomingCard, UpdateCard, type HealthAction, type MedalHighlight, type RemoteSummary, type ServiceHealth, type UpdateActions } from "./cards";
import { GuideCarousel } from "./GuideCarousel";
import { RecommendedPlugins, type PluginActions, type RecommendedPlugin } from "./RecommendedPlugins";
import { FirstRunLoginCard, isGranted, needsSetup, SetupCard, type SetupActions, type SetupState } from "./Setup";
import { attention, greeting, greetingDetail, startedToday, upcomingRuns, type Attention, type DashboardSession } from "./summary";
import type { UpdateNotice } from "./update";

export interface DashboardData {
  /** The account's full name; the greeting takes its first word. */
  userName: string;
  identity: IdentityState;
  health?: ServiceHealth;
  /** Absent in a build without an updater. */
  update?: { notice: UpdateNotice; currentVersion: string };
  setup: SetupState;
  /** Live. */
  sessions: readonly DashboardSession[];
  mainAskedAt?: number;
  /** Read while the dashboard is in view (`actions.refresh`). What did not answer keeps its last value: `keptSources`. */
  jobs?: JobsRead;
  memory?: { count: number; summary: string };
  expiredServices: readonly { id: string; title: string }[];
  /** `startedAt`: when each Pickle of the statistics was started. */
  activity: { kind: "loading" } | { kind: "failed"; message: string } | { kind: "loaded"; startedAt: readonly number[]; medal?: MedalHighlight };
  guides: readonly Guide[];
  remote?: RemoteSummary;
  plugins: readonly RecommendedPlugin[];
  pluginError?: string;
  pluginFeedback?: string;
}

export interface DashboardActions {
  /** Reads jobs, the memory cleanup and the sign-ins again. */
  refresh(): void;
  refreshStatistics(): void;
  identity: SettingsActions["identity"];
  health(action: HealthAction): void;
  update: UpdateActions;
  setup: SetupActions;
  plugins: PluginActions;
  /** False when that Pickle is not in the dock any more. */
  openPickle(id: string): boolean;
  copy(text: string): void;
}

/** Parts that other packages draw. */
export interface DashboardParts {
  /** The streak and the calendar of active days (`PickyHubActivityHabitView`). */
  habit: () => ComponentChildren;
  /** `PickyHubMedalDisc`, 44 points. */
  medalDisc: (medal: MedalHighlight) => ComponentChildren;
  /** `PickyHubPluginDetailDialog`. */
  pluginDetail: (id: string, close: () => void) => ComponentChildren;
}

export interface DashboardPageProps extends HubPageProps {
  data: DashboardData;
  actions: DashboardActions;
  parts: DashboardParts;
  mediaUrl: MediaUrl;
  /** The clock; tests stop it. */
  readNow?: () => number;
}

const { refreshInterval } = hubTokens.dashboardSummaryStore;

/** Now, read again with every refresh while the dashboard is in view. */
function useRefresh(isActive: boolean, refresh: () => void, readNow: () => number): number {
  const [now, setNow] = useState(readNow);
  const latest = useRef({ refresh, readNow });
  latest.current = { refresh, readNow };
  useEffect(() => {
    if (!isActive) return;
    const run = (): void => {
      setNow(latest.current.readNow());
      latest.current.refresh();
    };
    run();
    const timer = setInterval(run, refreshInterval);
    return () => clearInterval(timer);
  }, [isActive]);
  return now;
}

function Activity({ activity, parts, onRetry, onBadges }: { activity: DashboardData["activity"]; parts: DashboardParts; onRetry: () => void; onBadges: () => void }): JSX.Element {
  switch (activity.kind) {
    case "loading": return <HubLoadingRow message={t("hub.stats.loading")} />;
    case "failed": return <div class="hb-card hd-note"><HubInlineStatus tone="error" message={activity.message} action={{ title: t("hub.common.retry"), onPress: onRetry }} /></div>;
    case "loaded":
      if (activity.startedAt.length === 0) return <div class="hb-card hd-no-work hb-selectable"><strong>{t("hub.dashboard.work.empty.all")}</strong><p>{t("hub.dashboard.work.empty.message")}</p></div>;
      return <div class="hd-activity">{parts.habit()}{activity.medal && <MedalStrip medal={activity.medal} disc={parts.medalDisc(activity.medal)} onOpen={onBadges} />}</div>;
  }
}

/** The theme's own symbol, tinted with the Hub's brand color where it has none. */
function HubSymbol(): JSX.Element {
  const shape = useThemeImage("logo.hubSymbol");
  return shape ? <ThemePicture slot="logo.hubSymbol" width={48} height={48} shape={shape} class="hd-theme-symbol" /> : <Mark name="PickyHubSymbol" size={48} />;
}

export function DashboardPage({ isActive, navigator, data, actions, parts, mediaUrl, readNow = Date.now }: DashboardPageProps): JSX.Element {
  const now = useRefresh(isActive, actions.refresh, readNow);
  const { sessions, mainAskedAt, jobs, memory, expiredServices, activity, setup, update, remote } = data;
  const needed = useMemo(() => attention({ sessions, expiredServices, ...(mainAskedAt === undefined ? {} : { mainAskedAt }), ...(jobs ? { jobs } : {}), ...(memory ? { memory } : {}) }), [sessions, mainAskedAt, jobs, memory, expiredServices]);
  const upcoming = useMemo(() => upcomingRuns(jobs, now), [jobs, now]);
  const started = activity.kind === "loaded" ? startedToday(activity.startedAt, now) : 0;
  const show = (page: "calendar" | "memory" | "integrations" | "guides" | "plugins" | "remote") => (): void => navigator.send({ type: "show", page });
  const open = (item: Attention): void => {
    switch (item.kind) {
      case "blockedJobs": return show("calendar")();
      case "memory": return show("memory")();
      case "service": return show("integrations")();
      case "questions": if (item.newest.kind === "main" || !actions.openPickle(item.newest.id)) navigator.send({ type: "showConversation" });
    }
  };
  return (
    <HubColumn>
      <div class="hd">
        <section class="hb-card hd-greeting"><HubSymbol /><div><h1>{greeting(now, data.userName)}</h1><p class="hb-selectable">{greetingDetail(now, { started, needed: needed.length, next: upcoming[0] })}</p></div></section>
        {data.identity.needsSetup && <section class="hb-card hd-name"><NameEditor identity={data.identity} actions={actions.identity} style="onboarding" /></section>}
        {data.health && <HealthCard health={data.health} onAction={actions.health} />}
        {update && <UpdateCard notice={update.notice} currentVersion={update.currentVersion} actions={actions.update} />}
        {needsSetup(setup) && <SetupCard setup={setup} actions={actions.setup} />}
        {setup.loginItem && isGranted(setup) && <FirstRunLoginCard loginItem={setup.loginItem} isActive={isActive} actions={actions.setup} />}
        {needed.length > 0 && <AttentionCard items={needed} onOpen={open} />}
        <section class="hd-section">
          <HubSectionHeading icon="calendar" title={t("hub.dashboard.habit.title")} link={{ title: t("hub.dashboard.habit.showStatistics"), onPress: () => navigator.send({ type: "showStatistics", tab: "rhythm" }) }} />
          <Activity activity={activity} parts={parts} onRetry={actions.refreshStatistics} onBadges={() => navigator.send({ type: "showStatistics", tab: "badges" })} />
        </section>
        <UpcomingCard runs={upcoming} now={now} onShowCalendar={show("calendar")} />
        <section class="hd-section">
          <HubSectionHeading icon="book.closed" title={t("hub.dashboard.guides.title")} link={{ title: t("hub.dashboard.guides.showAll"), onPress: show("guides") }} />
          {data.guides.length === 0 ? <div class="hb-card hd-note"><HubInlineStatus tone="neutral" message={t("hub.dashboard.guides.empty")} /></div> : <GuideCarousel guides={data.guides} mediaUrl={mediaUrl} />}
        </section>
        {remote && <RemoteRow remote={remote} onManage={show("remote")} />}
        <section class="hd-section">
          <HubSectionHeading icon="puzzlepiece.extension" title={t("hub.dashboard.plugins.title")} link={{ title: t("hub.dashboard.plugins.showAll"), onPress: show("plugins") }} />
          <RecommendedPlugins plugins={data.plugins} {...(data.pluginError === undefined ? {} : { error: data.pluginError })} {...(data.pluginFeedback === undefined ? {} : { feedback: data.pluginFeedback })} renderDetail={parts.pluginDetail} actions={actions.plugins} />
        </section>
        <ShareRow onCopy={actions.copy} />
      </div>
    </HubColumn>
  );
}
