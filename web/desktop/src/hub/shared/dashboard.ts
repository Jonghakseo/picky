/** The dashboard's data from the topics of the pages it summarizes (`PickyHubDashboardSummaryStore`). */
import type { JobsRead } from "@ui/hub/calendar/model/types";
import type { DashboardData } from "@ui/hub/dashboard/DashboardPage";
import type { RemoteSummary } from "@ui/hub/dashboard/cards";
import { medalHighlight } from "@ui/hub/dashboard/medal";
import type { RecommendedPlugin } from "@ui/hub/dashboard/RecommendedPlugins";
import { CONNECTOR_TITLE, type ConnectorId } from "@ui/hub/integrations/model/connectors";
import { changeSummary, type CleanupState } from "@ui/hub/memory/model/cleanup";
import { dashboardPicks, type PluginItem } from "@ui/hub/plugins/model/item";
import { badgeBoard } from "@ui/hub/statistics/badges";
import type { WeekRules } from "@ui/hub/statistics/calendar";
import type { StatisticsLoad } from "@ui/hub/statistics/loader";
import { createdAt } from "@ui/hub/statistics/snapshot";
import type { DockState, HubActivityState, MainState } from "../../../../client-core/src/page/protocol";

/** Topics of the other pages, as far as the dashboard reads them. Undefined while client-core does not have them. */
export interface CronJobsTopic {
  snapshot: { state: JobsRead["kind"]; jobs: ReadonlyArray<Omit<Extract<JobsRead, { kind: "jobs" }>["jobs"][number], "executions">> } | null;
}
export interface MemoryTopic {
  cleanup: Pick<CleanupState, "proposal"> | null;
}
export interface ConnectorsTopic {
  connectors: ReadonlyArray<{ id: string; state: string }> | null;
}
export interface RemoteTopic {
  access: { gateway: { kind: RemoteSummary["gateway"] }; devices: ReadonlyArray<{ isOnline: boolean }> } | null;
}

/** Archived Pickles are not rows of the dock, and none of them waits for the user. */
export const dashboardSessions = (dock: DockState | undefined): DashboardData["sessions"] => Object.values(dock?.rows ?? {}).map(({ id, title, status, pendingQuestion, updatedAt }) => ({ id, title, status, hasQuestion: pendingQuestion, updatedAt: Date.parse(updatedAt) }));

export const mainAskedAt = (main: MainState | undefined): number | undefined => (main?.question ? Date.parse(main.question.createdAt) : undefined);

export const jobsRead = (topic: CronJobsTopic | undefined): JobsRead | undefined => {
  if (!topic?.snapshot) return undefined;
  const { state, jobs } = topic.snapshot;
  return state === "jobs" ? { kind: "jobs", jobs: jobs.map((job) => ({ ...job, executions: [] })) } : { kind: state };
};

/** No proposal is an answer too: the line of an earlier one goes. */
export function memoryReview(topic: MemoryTopic | undefined): DashboardData["memory"] {
  if (!topic?.cleanup) return undefined;
  const changes = topic.cleanup.proposal?.changes ?? [];
  return { count: changes.length, summary: changeSummary(changes) };
}

export const expiredServices = (topic: ConnectorsTopic | undefined): DashboardData["expiredServices"] | undefined => topic?.connectors
  ?.filter(({ id, state }) => state === "needsReauth" && Object.hasOwn(CONNECTOR_TITLE, id)).map(({ id }) => ({ id, title: CONNECTOR_TITLE[id as ConnectorId] }));

export function remoteSummary(setting: unknown, topic: RemoteTopic | undefined): RemoteSummary | undefined {
  const { enabled, telegram } = (setting ?? {}) as { enabled?: boolean; telegram?: { enabled?: boolean } };
  if (!topic?.access) return undefined;
  const { gateway, devices } = topic.access;
  return { isWebOn: enabled === true, isTelegramOn: telegram?.enabled === true, gateway: gateway.kind, paired: devices.length, online: devices.filter(({ isOnline }) => isOnline).length };
}

export function dashboardActivity(load: StatisticsLoad, activity: HubActivityState | undefined, { now, week, agent }: { now: number; week: WeekRules; agent: string }): DashboardData["activity"] {
  if (load.kind === "failed") return load;
  if (load.kind !== "loaded") return { kind: "loading" };
  const { snapshot } = load;
  return { kind: "loaded", startedAt: snapshot.records.map(createdAt), medal: medalHighlight(badgeBoard(snapshot, activity?.days ?? {}, activity?.earned ?? {}, now, week), agent) };
}

export const recommendedPlugins = (items: readonly PluginItem[]): RecommendedPlugin[] => dashboardPicks(items).map(({ id, title, summary, isInstalled, isBusy, error }) => ({ id, title, summary, isInstalled, isBusy, ...(error === undefined ? {} : { error }) }));
