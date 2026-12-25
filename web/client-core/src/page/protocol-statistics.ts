/** What the Statistics and Dashboard pages read: the daemon's statistics, the plan limits, and what people do with Picky itself. */
import type { HubActivitySnapshotEventSchema } from "@src/host/activity-ledger-protocol";
import type { EventEnvelope } from "@src/protocol";

type HubActivitySnapshot = (typeof HubActivitySnapshotEventSchema)["_output"];
export type HubStatisticsSnapshot = NonNullable<Extract<EventEnvelope, { type: "hubStatisticsResult" }>["snapshot"]>;
export type MainAgentModel = Extract<EventEnvelope, { type: "mainAgentModelsSnapshot" }>["models"][number];
export type UsageLimits = NonNullable<Extract<EventEnvelope, { type: "usageLimitsResult" }>["snapshot"]>;

export interface StatisticsTopicStates {
  /**
   * Counts by kind and local day, and the medals earned so far, as the Host keeps them. Only with a presenter: the Host starts counting
   * with the first client that asks, and beside a Mac app that would be a second ledger. `loaded` is false until the Host sent them,
   * and stays so for a Host that keeps none.
   */
  hubActivity: HubActivityState;
}

export interface HubActivityState {
  loaded: boolean;
  days: HubActivitySnapshot["activity"];
  /** `streak.2` to when it was earned, in epoch milliseconds. */
  earned: HubActivitySnapshot["earned"];
}

/** Each is refused with `statisticsFailed` and the daemon's words when it could not. The daemon tells of no change by itself: a page asks again. */
export interface StatisticsPageCommands {
  /** Everything, unfiltered. Can be megabytes, and then arrives in parts. */
  "statistics.read": { args: Record<string, never>; result: HubStatisticsSnapshot };
  /** Forgets what the Pickles' work was classified as. Counts and medals stay. */
  "statistics.reset": { args: Record<string, never>; result: HubStatisticsSnapshot };
  /** The user's consent to have the work classified. */
  "statistics.configure": { args: { classificationEnabled: boolean }; result: HubStatisticsSnapshot };
  /** The limits of the subscriptions Picky is signed in to. `force`: past the daemon's 60 seconds of reuse. Refused with `limitsFailed`. */
  "usage.limits": { args: { force?: boolean }; result: UsageLimits };
  /** The models an account of the user can run. An empty list: no request can run until an account is connected. */
  "main.models": { args: Record<string, never>; result: { models: MainAgentModel[] } };
  /** The review window delivered this many line comments: only the page knows how many a message held. */
  "hubActivity.reviewComments": { args: { count: number }; result: null };
}
