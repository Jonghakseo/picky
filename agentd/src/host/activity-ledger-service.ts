import type { AlarmService } from "../features/alarms/alarm-service.js";
import { PickyHubStatisticsSnapshotSchema } from "../features/hub/schema.js";
import type { LogField } from "../local-log.js";
import { earnedMedals, type MedalStatistics } from "./activity-ledger-medals.js";
import { activityOfAlarms, recordActivity, type ActivityEntry, type ActivityLedger } from "./activity-ledger-policy.js";
import type { HubActivityCommand, HubActivityErrorCode } from "./activity-ledger-protocol.js";
import type { ActivityLedgerState, ActivityLedgerStore } from "./activity-ledger-store.js";

/** One session connection that registered `hubActivity`: what the service sends it. */
export interface HubActivityClient {
  /** `commandId` is set on the copy that answers that client's own command. */
  sendHubActivitySnapshot(state: ActivityLedgerState, commandId?: string): void;
  ackHubActivityCommand(commandId: string): void;
  failHubActivityCommand(commandId: string, code: HubActivityErrorCode, message: string): void;
}

export interface ActivityLedgerServiceOptions {
  store: ActivityLedgerStore;
  alarms?: Pick<AlarmService, "snapshot" | "onChange">;
  now?: () => number;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

const NO_STATISTICS: MedalStatistics = { records: [], usageSamples: [] };

/**
 * The Host's keeper of the activity ledger and the medals (`activity-ledger-policy.ts`, `activity-ledger-medals.ts`). Every change of
 * the counts, and every statistics snapshot a client is sent, may earn a medal; one that was earned is written down and stays.
 *
 * Nothing is counted until a client has registered `hubActivity`, in this run or an earlier one: a Mac app that keeps its own ledger
 * leaves no second one here.
 */
export class ActivityLedgerService {
  private readonly clients = new Set<HubActivityClient>();
  private wasUsed = false;
  private published = -1;
  private tail: Promise<void> = Promise.resolve();
  private readonly now: () => number;

  constructor(private readonly options: ActivityLedgerServiceOptions) {
    this.now = options.now ?? Date.now;
    options.alarms?.onChange((alarms) => this.record(activityOfAlarms(alarms)));
  }

  /** Whether this Host keeps the counts for anyone. */
  get isUsed(): boolean {
    return this.wasUsed || this.options.store.state().revision > 0;
  }

  /** Starts sending to a client, beginning with the current snapshot. Attaching twice sends nothing more. */
  attach(client: HubActivityClient): void {
    if (this.clients.has(client)) return;
    this.wasUsed = true;
    this.clients.add(client);
    const state = this.options.store.state();
    if (this.published < 0) this.published = state.revision;
    client.sendHubActivitySnapshot(state);
    // One may have begun to ring before anyone was counting.
    if (this.options.alarms) this.record(activityOfAlarms(this.options.alarms.snapshot()));
  }

  detach(client: HubActivityClient): void {
    this.clients.delete(client);
  }

  /** Applies one command, then answers: the snapshot that carries its id, then its ack; or an error carrying its id. */
  handle(client: HubActivityClient, command: HubActivityCommand): Promise<void> {
    return this.serialize(async () => {
      try {
        const { store } = this.options;
        if (command.type === "seedHubActivity") await store.seed(command.ledger);
        const entries: ActivityEntry[] = command.type === "recordHubActivity" ? [{ kind: command.activity, count: command.count, id: command.activityId }] : [];
        this.publish(await this.apply(entries), { client, commandId: command.id });
      } catch (error) {
        this.logFailure(command.type, error);
        client.failHubActivityCommand(command.id, "hubActivityWriteFailed", "The activity could not be saved.");
        return;
      }
      client.ackHubActivityCommand(command.id);
    });
  }

  /** Counts what the Host saw itself. Nobody asked, so nobody is answered. */
  record(entries: readonly ActivityEntry[]): void {
    if (entries.length === 0 || !this.isUsed) return;
    void this.serialize(async () => {
      try {
        this.publish(await this.apply(entries));
      } catch (error) {
        this.logFailure("record", error);
      }
    });
  }

  /** The statistics a client was just sent (`hubStatisticsResult`): what they prove is written down. */
  noteStatistics(snapshot: unknown): void {
    if (!this.isUsed) return;
    void this.serialize(async () => {
      const parsed = PickyHubStatisticsSnapshotSchema.safeParse(snapshot);
      if (!parsed.success) return;
      try {
        this.publish(await this.apply([], parsed.data));
      } catch (error) {
        this.logFailure("noteStatistics", error);
      }
    });
  }

  private apply(entries: readonly ActivityEntry[], statistics: MedalStatistics = NO_STATISTICS): Promise<ActivityLedgerState> {
    const now = this.now();
    return this.options.store.update((ledger): ActivityLedger => {
      const next = recordActivity(ledger, entries, now);
      return { ...next, medals: earnedMedals(statistics, next.days, next.medals, now) };
    });
  }

  /** Everyone attached gets a snapshot newer than the last they were given; the client that asked always gets its own copy. */
  private publish(state: ActivityLedgerState, origin?: { client: HubActivityClient; commandId: string }): void {
    const isNewer = state.revision > this.published;
    if (isNewer) this.published = state.revision;
    for (const client of [...this.clients]) {
      if (client === origin?.client) client.sendHubActivitySnapshot(state, origin.commandId);
      else if (isNewer) client.sendHubActivitySnapshot(state);
    }
  }

  private logFailure(what: string, error: unknown): void {
    this.options.log?.("activity ledger write failed", { command: what, error: error instanceof Error ? error.message : String(error) });
  }

  private serialize(work: () => Promise<void>): Promise<void> {
    const run = this.tail.then(work);
    this.tail = run.catch(() => undefined);
    return run;
  }
}
