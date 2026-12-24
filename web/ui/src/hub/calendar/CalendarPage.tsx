/**
 * The Hub's calendar (`PickyHubCalendarPage`): meetings and Google events beside the scheduled jobs. It never waits for Cron; while
 * its package is missing only the jobs are absent, and the page says why.
 */
import type { ComponentChildren, JSX } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { t } from "../../i18n";
import { HubGlyphButton } from "../components/buttons";
import { useHub } from "../components/environment";
import { confirm } from "../components/modal";
import { HubInlineStatus, HubPageHeader } from "../components/states";
import type { HubPageProps } from "../shell/registry";
import type { Span } from "./model/days";
import type { CalendarItem } from "./model/items";
import { jobTitle, setupLine } from "./model/jobs";
import { askMessage } from "./model/recovery";
import type { CalendarActions, CalendarData, CronJob } from "./model/types";
import { CalendarCard } from "./view/CalendarCard";
import type { JobRecovery } from "./view/JobDetail";

/** `pickyHubTaskWhileActive` in PickyHubCalendarPage. */
export const CALENDAR_REFRESH_MS = 30_000;
/** `present(width:)` of the calendar's questions. */
const JOB_DIALOG = 420;
const SERIES_DIALOG = 390;

export interface CalendarPageProps extends HubPageProps {
  data: CalendarData;
  actions: CalendarActions;
  /** What installed plugins still wait for (`PickyHubPluginReloadBanner`), from the Plugins package. */
  reloadBanner?: ComponentChildren;
  /** The clock; tests stop it. */
  readNow?: () => number;
}

const NO_JOBS: readonly CronJob[] = [];

/** Why there are no jobs, when there are none for a reason. */
function JobsStatus({ data: { cron, jobs }, actions, onRefresh }: { data: CalendarData; actions: CalendarActions; onRefresh: () => void }): JSX.Element | null {
  const refresh = { title: t("extensions.cron.jobs.refresh"), onPress: onRefresh };
  if (!cron) return <HubInlineStatus tone="warning" message={t("hub.calendar.unavailable.message")} action={refresh} />;
  if (!cron.isInstalled) {
    const line = setupLine(cron);
    switch (line.kind) {
      case "failed": return <HubInlineStatus tone="error" message={t("hub.calendar.jobs.setupFailed", line.error)} action={{ title: t("hub.calendar.jobs.retry"), onPress: actions.installCron }} />;
      case "duplicate": return <div class="hc-duplicate"><HubInlineStatus tone="warning" message={t("hub.calendar.jobs.duplicate", line.paths.join("\n"))} {...(line.canRemove ? { action: { title: t("hub.plugins.duplicate.remove"), onPress: actions.removeCronConflicts } } : {})} /></div>;
      case "settingUp": return <HubInlineStatus tone="neutral" message={t("hub.calendar.jobs.settingUp")} />;
    }
  }
  switch (jobs?.kind) {
    case "malformed": return <HubInlineStatus tone="warning" message={t("extensions.cron.jobs.malformed.title")} action={refresh} />;
    case "unsupportedVersion": return <HubInlineStatus tone="warning" message={t("hub.calendar.unsupported.message")} action={refresh} />;
    case "unreadable": return <HubInlineStatus tone="warning" message={t("extensions.cron.jobs.unreadable.title")} action={refresh} />;
    default: return null;
  }
}

export function CalendarPage({ isActive, navigator, data, actions, reloadBanner, readNow = Date.now }: CalendarPageProps): JSX.Element {
  const { modals, mainAgentName } = useHub();
  const [now, setNow] = useState(readNow);
  const period = useRef<Span | undefined>(undefined);
  const latest = useRef(actions);
  latest.current = actions;
  const load = useCallback((isForced: boolean): void => {
    setNow(readNow());
    if (period.current) latest.current.load(period.current, isForced);
  }, []);
  const onPeriod = useCallback((next: Span): void => {
    const isFirst = period.current === undefined;
    period.current = next;
    // The first period is read when the page becomes active, just below.
    if (!isFirst) load(false);
  }, []);
  useEffect(() => {
    if (!isActive) return;
    load(false);
    const timer = setInterval(() => load(false), CALENDAR_REFRESH_MS);
    return () => clearInterval(timer);
  }, [isActive]);

  const jobs = data.cron?.isInstalled && data.jobs?.kind === "jobs" ? data.jobs.jobs : NO_JOBS;
  const recovery: JobRecovery = {
    states: data.recovery,
    ask: (job) => void actions.askAboutJob(job.id, askMessage(job, data.cronFolder)).then((isSent) => { if (isSent) navigator.send({ type: "show", page: "conversation" }); }),
    createFolder: (job) => job.blocker?.cwd !== undefined && confirm(modals, {
      width: JOB_DIALOG, title: t("hub.calendar.blocked.createFolder.confirm.title"), message: t("hub.calendar.blocked.createFolder.confirm.message", job.blocker.cwd, jobTitle(job)),
      confirmTitle: t("hub.calendar.blocked.createFolder.confirm.action"), confirmRole: "primary", onConfirm: () => actions.createJobFolder(job.id),
    }),
    remove: (job) => confirm(modals, { width: JOB_DIALOG, title: t("hub.calendar.blocked.delete.confirm.title", jobTitle(job)), message: t("hub.calendar.blocked.delete.confirm.message"), confirmTitle: t("hub.calendar.blocked.delete"), onConfirm: () => actions.deleteJob(job.id) }),
  };
  const exclude = (item: CalendarItem, seriesRef: string, title: string): void => void confirm(modals, {
    width: SERIES_DIALOG, title: t("hub.meetings.series.exclude.confirm.title"), message: t("hub.meetings.series.exclude.confirm.message", title), confirmTitle: t("hub.meetings.series.exclude.confirm.action"), confirmRole: "primary",
    onConfirm: () => actions.setSeriesExcluded(item.id, seriesRef, true, title),
  });
  const openMeeting = (id: string): void => {
    actions.openMeeting(id);
    navigator.send({ type: "show", page: "meetings" });
  };
  const isWithoutJobs = data.cron?.isInstalled === true && (data.jobs?.kind === "missing" || data.jobs?.kind === "empty");
  return (
    <div class="hc-page">
      <div class="hc-head"><HubPageHeader title={t("hub.nav.calendar")} subtitle={t("hub.calendar.subtitle")} /><HubGlyphButton icon="arrow.clockwise" size={14} label={t("extensions.cron.jobs.refresh")} onPress={() => load(true)} /></div>
      {data.cron?.isInstalled && reloadBanner}
      <JobsStatus data={data} actions={actions} onRefresh={() => load(true)} />
      <CalendarCard
        data={data} jobs={jobs} now={now} isActive={isActive} actions={{ ...actions, openMeeting }} recovery={recovery} onPeriod={onPeriod} onConnect={() => navigator.send({ type: "show", page: "integrations" })} onRetry={() => load(true)}
        onOpenBriefing={(itemId) => navigator.send({ type: "open", link: { kind: "inbox", itemId } })} onExclude={exclude}
      />
      {isWithoutJobs && <div class="hc-no-jobs"><p>{t("hub.calendar.empty.message", mainAgentName)}</p><button type="button" class="hc-link hb-focus" onClick={() => navigator.send({ type: "show", page: "conversation" })}>{t("hub.calendar.conversation", mainAgentName)}</button></div>}
    </div>
  );
}
