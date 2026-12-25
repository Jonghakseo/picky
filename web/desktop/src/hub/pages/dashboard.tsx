import "@ui/hub/dashboard/dashboard.css";
import type { JSX } from "preact";
import { useEffect, useMemo, useRef } from "preact/hooks";
import { currentLocale, t } from "@ui/i18n";
import { confirm } from "@ui/hub/components/modal";
import { DashboardPage, type DashboardActions, type DashboardData, type DashboardParts } from "@ui/hub/dashboard/DashboardPage";
import type { HealthAction } from "@ui/hub/dashboard/cards";
import type { HubPageProps } from "@ui/hub/shell/registry";
import { weekRules } from "@ui/hub/statistics/calendar";
import { DOWNLOAD_PAGE, serviceHealth } from "../../page/service-health";
import type { HubHost, HubPageModule } from "../host";
import { dashboardActivity, dashboardSessions, expiredServices, jobsRead, mainAskedAt, memoryReview, recommendedPlugins, remoteSummary, type ConnectorsTopic, type CronJobsTopic, type MemoryTopic, type RemoteTopic } from "../shared/dashboard";
import { openFeedback } from "../shared/feedback";
import { identityActions, identityOf } from "../shared/identity";
import { hasNoUsableModel, models } from "../shared/models";
import { plugins } from "../shared/plugins";
import { installShellCommand } from "../shared/shell-command";
import { statistics } from "../shared/statistics";
import { pendingCommand, usePendingTopic, useTopic } from "../topics";

/** What was known stays while its source has no answer: a line the user still has to act on does not go with the connection. */
function useKept<Value>(value: Value | undefined): Value | undefined {
  const kept = useRef(value);
  if (value !== undefined) kept.current = value;
  return kept.current;
}

function healthActions(host: HubHost): (action: HealthAction) => void {
  const run = async (name: "host.retry" | "host.stopOther" | "host.showLogs"): Promise<void> => {
    const outcome = await host.source.command(name, {});
    if (!outcome.ok) host.say(outcome.error.code === "noShell" ? t("desktop.hub.needsApp") : t("desktop.action.failed", outcome.error.message));
  };
  return (action) => {
    switch (action) {
      case "retry": return void run("host.retry");
      case "openDownloadPage": return host.shell.openExternal(DOWNLOAD_PAGE);
      case "stopOtherHostAndStart": return void confirm(host.modals, {
        title: t("daemonHealth.otherHost.confirm.title"), message: t("daemonHealth.otherHost.confirm.body"), confirmTitle: t("daemonHealth.otherHost.confirm.stop"), onConfirm: () => void run("host.stopOther"),
      });
      case "viewLogs": return void run("host.showLogs");
      case "reportProblem": return openFeedback(host);
      case "switchNow": return host.say(t("desktop.hub.actionPending"));
    }
  };
}

function dashboardActions(host: HubHost): DashboardActions {
  const { source, say } = host;
  const loader = host.shared(statistics);
  const model = host.shared(plugins);
  const pending = (): void => say(t("desktop.hub.actionPending"));
  return {
    refresh() {
      if (!host.isConnected.peek()) return;
      loader.refreshIfNeeded();
      // Their answers come through the topics.
      void pendingCommand(host, "memory.cleanup.read", {});
      void pendingCommand(host, "connectors.list", {});
    },
    refreshStatistics: () => void loader.refresh(),
    identity: identityActions(source),
    health: healthActions(host),
    update: { run: pending, openReleaseNotes: pending, later: pending, noticeEnded: () => {} },
    setup: { grant: pending, findApp: pending, connectAccount: () => host.openLink("picky://settings/accounts"), reinstallCommand: () => void installShellCommand(host), setLoginItem: pending, openLoginItems: pending, loginItemSeen: () => {} },
    plugins: { install: (id) => void model.install(id), remove: (id) => void model.remove(id) },
    openPickle(id) {
      const isListed = host.shared(listed).rows.has(id);
      if (isListed) void host.openPickle(id);
      return isListed;
    },
    async copy(text) {
      if (!(await source.command("shell.writeClipboard", { text })).ok) await navigator.clipboard.writeText(text).catch(() => undefined);
    },
  };
}
/** The dock's Pickles as the page last drew them, for an answer that cannot wait. */
const listed = (): { rows: ReadonlySet<string> } => ({ rows: new Set() });

function Dashboard({ host, parts, ...props }: HubPageProps & { host: HubHost; parts: DashboardParts }): JSX.Element {
  const { isActive } = props;
  const week = useMemo(() => weekRules(), []);
  const actions = useMemo(() => dashboardActions(host), []);
  const { load } = host.shared(statistics).state.value;
  const model = host.shared(plugins);
  const settings = host.settings.value;
  const identity = identityOf(settings);
  const isConnected = host.isConnected.value;
  const dock = useTopic(host, "dock", isActive);
  const main = useTopic(host, "main", isActive);
  const ledger = useTopic(host, "hubActivity", isActive);
  const jobs = useKept(jobsRead(usePendingTopic<CronJobsTopic>(host, "cronJobs", isActive)));
  const memory = useKept(memoryReview(usePendingTopic<MemoryTopic>(host, "memory", isActive)));
  const expired = useKept(expiredServices(usePendingTopic<ConnectorsTopic>(host, "connectors", isActive)));
  const remote = remoteSummary(settings?.values.remoteAccess, usePendingTopic<RemoteTopic>(host, "remote", isActive));
  const command = useTopic(host, "shellCommand", isActive);
  // The page itself asks when it comes into view, and every 30 seconds.
  useEffect(() => { if (isActive && isConnected) actions.refresh(); }, [isConnected]);
  // An account may have been connected since the page was last in view.
  useEffect(() => { if (isActive) host.shared(models).refresh(); }, [isActive]);

  const sessions = useMemo(() => dashboardSessions(dock), [dock]);
  host.shared(listed).rows = new Set(sessions.map(({ id }) => id));
  const activity = useMemo(() => dashboardActivity(load, ledger, { now: Date.now(), week, agent: identity.name }), [load, ledger, identity.name, currentLocale()]);
  const askedAt = mainAskedAt(main);
  const health = serviceHealth(host.connection.value?.service);
  const { feedback } = model.state.value;
  const data: DashboardData = {
    // The shell does not say who is signed in to the computer yet: the greeting goes without a name.
    userName: "", identity, activity, sessions, expiredServices: expired ?? [],
    ...(health ? { health } : {}), ...(askedAt === undefined ? {} : { mainAskedAt: askedAt }), ...(jobs ? { jobs } : {}), ...(memory ? { memory } : {}), ...(remote ? { remote } : {}),
    // Permissions and the login item are the shell's to report.
    setup: { permissions: [], hasNoUsableModel: hasNoUsableModel(host.shared(models).state.value), isCommandStale: command?.status === "stale" },
    guides: [], plugins: recommendedPlugins(model.items.value), ...(feedback ? (feedback.isError ? { pluginError: feedback.text } : { pluginFeedback: feedback.text }) : {}),
  };
  return <DashboardPage {...props} data={data} actions={actions} parts={parts} mediaUrl={(name) => name} />;
}

export const page: HubPageModule<DashboardParts> = (host, parts) => ({ component: (props) => <Dashboard {...props} host={host} parts={parts} /> });
