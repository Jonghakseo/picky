/**
 * The gateway's one link to the Host and the session projections folded from it
 * (docs/remote-pwa-implementation.md 2.5, docs/multi-platform-plan.md 6.3).
 *
 * The Host's session endpoint behaves like one agentd: one epoch, ownership
 * decided by the Host, frames already attributed to the right daemon. So there
 * is nothing to attribute here and no second set of ownership rules. What stays
 * is the fold, gap and epoch detection with snapshot recovery, and the pruning
 * a completed bootstrap proves.
 *
 * The projections outlive the link on purpose: the Host restarting, or closing
 * the socket because membership changed, must not blank the rooms a phone has
 * open. The next bootstrap replaces what changed and its completion prunes
 * what is gone.
 *
 * Log lines are not kept. Nothing in the gateway reads them (the room list, file
 * references, commands and messengers read other sections) and the phone is told
 * they are omitted (`remote-projection.ts`), yet a Pickle whose extension logs
 * every second would grow them for as long as it runs. A frame that only adds
 * log lines still moves the revision and is still forwarded, so the phone's
 * revision chain holds, but it does not ask for a room list rebuild.
 */
import {
  applySessionProjectionSnapshot,
  applySessionProjectionTransaction,
  materializeSessionProjection,
  type SessionProjectionState,
} from "../domain/session-projection-reducer.js";
import { z } from "zod";
import { InboxItemSummarySchema, type InboxItemSummary } from "../domain/inbox.js";
import { AlarmSchema, type Alarm } from "../features/alarms/schema.js";
import type { PickyAgentSession } from "../protocol.js";
import type { RemoteAutoRetry } from "../remote/protocol.js";
import {
  DaemonLink,
  type DaemonBootstrapCompleteFrame,
  type DaemonEvent,
  type DaemonSnapshotFrame,
  type DaemonTransactionFrame,
} from "./daemon-link.js";
import { errorMessage, logGateway } from "./log.js";
import { nonLogMutations } from "./remote-projection.js";
import type { DockLayout } from "../host/dock-layout-policy.js";
import { DockLayoutSnapshotEventSchema } from "../host/dock-layout-protocol.js";
import { PickleFoldersSnapshotEventSchema } from "../host/pickle-folders-protocol.js";

/**
 * The Host link registers for the session projections, for the Host's dock layout and Pickle folder list, which give the phone
 * its room order, groups and New Pickle folders with or without the app (docs/remote-pwa-implementation.md 2.6), for the Host's
 * repository queries, which answer the phone's Git summary, and for live inbox arrivals, which a messenger forwards
 * (docs/remote-messenger-plan.md, "알림"). `inboxArrivals`, not `inbox`: the gateway takes no inbox snapshot and must not take the
 * arrivals the Host keeps for the app while it is quit; nothing of the inbox reaches a phone.
 */
const HOST_LINK_CAPABILITIES = ["sessionProjectionV2", "dockLayout", "pickleFolders", "repository", "inboxArrivals"] as const;

/** The Host's newest `dockLayoutSnapshot`. Until the app has handed its copy over (`seeded: false`) the layout is not the dock. */
export interface HostDockLayout {
  seeded: boolean;
  layout: DockLayout;
}

/** The Host's newest `pickleFoldersSnapshot`. */
export interface HostPickleFolders {
  seeded: boolean;
  pinned: string[];
  recent: string[];
  frequent: string[];
}

export interface HostEndpoint {
  token: string;
  /** Absent while the app knows no Host endpoint. */
  url?: string;
}

export interface SessionProjectionEntry {
  state: SessionProjectionState;
  epoch: string;
  revision: number;
  /** False while the newest snapshot omitted fields: a room open must refresh first. */
  complete: boolean;
  /**
   * The owner was asked for a snapshot in this epoch and answered, or need not be: a session too large for one frame
   * answers partial every time (`app-session-snapshot-policy.ts`), so asking again on every room open only repeats that
   * work, and a new epoch cut the same way as an answer already was is taken as it is.
   */
  refreshed?: boolean;
  /** The fields the newest snapshot left out, sorted and joined (`omittedKey`). */
  omitted?: string;
  /**
   * Moves on every snapshot and every transaction that changed more than log lines, never otherwise: what a cache of
   * something read from the session (its file references) is keyed by. Unique across sessions and epochs.
   */
  contentVersion: number;
  /**
   * The gateway holds the session's whole tool list. False after a snapshot that left `tools` out (a session too large for
   * one frame): the shared reducer then loads the section with the first `toolUpsert`, which holds only that call. Only a
   * snapshot that carries the list or a `toolsSet` makes it whole again. Read by the phone's tool history.
   */
  toolsComplete: boolean;
}

export interface DaemonPoolListener {
  /**
   * A session's folded state was replaced or dropped; open rooms need a fresh snapshot. `previous` is what the pool held
   * before a replacement, which phones that had the room open still hold.
   */
  onSessionReset: (sessionId: string, previous?: SessionProjectionEntry) => void;
  /** A transaction the gateway accepted, ready to forward verbatim. `logOnly`: it changed nothing but log lines. */
  onSessionTransaction: (frame: DaemonTransactionFrame, logOnly: boolean) => void;
  /** Projection content changed in a way the room list may care about. */
  onSessionsChanged: () => void;
  onMainEvent: (event: DaemonEvent) => void;
  /** An item reached the inbox (`inboxItemArrived`); the Host sends its summary, without body or files. */
  onInboxArrival: (item: InboxItemSummary) => void;
  /** The Host's alarm list, sent on registration and after every change, ringing included (`alarmsUpdated`). */
  onAlarms: (alarms: Alarm[]) => void;
  /**
   * A session's live retry state changed (`sessionAutoRetryUpdated`); undefined once the model makes
   * progress, the turn ends, or the state is dropped with its session or the link.
   */
  onAutoRetry: (sessionId: string, retry: RemoteAutoRetry | undefined) => void;
  /**
   * The Host said a session was deleted (`sessionProjectionRemoved`, or this gateway's own deletion). Not for one a bootstrap
   * merely leaves out: a restarted Host can miss a child's sessions for a while, and they come back.
   */
  onSessionGone?: (sessionId: string) => void;
  /** The link registered with the Host; its bootstrap is on its way or done. */
  onLinkConnected: () => void;
  onConnectionChange: () => void;
}

const MAIN_EVENT_TYPES = new Set([
  "mainMessagesSnapshot",
  "mainMessageAppended",
  "mainActivityUpdated",
  "mainExtensionUiRequested",
  "mainExtensionUiCancelled",
  "mainTurnSettled",
  // Tasks and delegation decisions of the main conversation; the primary sends
  // the whole set on every change and once right after a client connects.
  "mainTasksUpdated",
  // A main turn that produced a reply ends with this, not mainTurnSettled.
  "quickReply",
]);

/** One string for a snapshot's omitted fields, so two cuts compare. */
function omittedKey(fields: readonly string[]): string {
  return [...fields].sort().join(",");
}

export class DaemonPool {
  private link?: DaemonLink;
  private readonly projections = new Map<string, SessionProjectionEntry>();
  /**
   * Sessions an answer to `getSessionProjectionSnapshot` came back cut anyway, with that cut: the owner cuts a session to
   * fit one frame the same way every time, so a later epoch's snapshot cut the same way needs no asking.
   */
  private readonly cutToFit = new Map<string, string>();
  /**
   * Live retry state per session. Like the Mac's `autoRetry`, it is not a projection field and is not
   * replayed by a bootstrap, so it lives only as long as the link and the session do.
   */
  private readonly autoRetries = new Map<string, HeldAutoRetry>();
  /**
   * The Host's dock layout and folder lists, newest first. Like the projections they outlive the link, so a Host restart does not
   * reshuffle the list; the next registration's snapshot replaces them.
   */
  private hostDockLayout?: HostDockLayout;
  private hostFolders?: HostPickleFolders;
  private lastContentVersion = 0;

  constructor(
    private readonly listener: DaemonPoolListener,
    private readonly now: () => number = Date.now,
  ) {}

  /** Points the pool at the Host. No URL stops the link but keeps the projections. */
  setHost(endpoint: HostEndpoint): void {
    const url = endpoint.url;
    if (this.link && this.link.url === url) {
      this.link.updateToken(endpoint.token);
      return;
    }
    this.link?.stop();
    this.link = undefined;
    if (url) {
      const link = new DaemonLink(url, endpoint.token, {
        onSnapshot: (frame) => this.handleSnapshot(link, frame),
        onTransaction: (frame) => this.handleTransaction(link, frame),
        onBootstrapComplete: (frame) => this.handleBootstrapComplete(link, frame),
        onSessionRemoved: (sessionId) => this.handleSessionRemoved(link, sessionId),
        onEvent: (event) => this.handleEvent(link, event),
        onConnectionChange: (connected) => this.handleConnectionChange(link, connected),
      }, "host", HOST_LINK_CAPABILITIES);
      this.link = link;
      link.start();
    }
    this.listener.onConnectionChange();
    this.listener.onSessionsChanged();
  }

  stop(): void {
    this.link?.stop();
    this.link = undefined;
    this.projections.clear();
    this.cutToFit.clear();
    this.autoRetries.clear();
    this.hostDockLayout = undefined;
    this.hostFolders = undefined;
  }

  /** The Host's dock layout, once it sent one. */
  dockLayout(): HostDockLayout | undefined {
    return this.hostDockLayout;
  }

  /** The Host's recent, frequent and pinned Pickle folders, once it sent them. */
  pickleFolders(): HostPickleFolders | undefined {
    return this.hostFolders;
  }

  /** What a phone opening this room should be told now. */
  autoRetry(sessionId: string): RemoteAutoRetry | undefined {
    const held = this.autoRetries.get(sessionId);
    return held ? retryAsSentNow(held, this.now()) : undefined;
  }

  /** The Host link while it is registered, else nothing: every command and query goes through it. */
  host(): DaemonLink | undefined {
    return this.link?.connected ? this.link : undefined;
  }

  sessionIds(): string[] {
    return [...this.projections.keys()];
  }

  projection(sessionId: string): PickyAgentSession | undefined {
    const entry = this.projections.get(sessionId);
    return entry ? materializeSessionProjection(entry.state) : undefined;
  }

  entry(sessionId: string): SessionProjectionEntry | undefined {
    return this.projections.get(sessionId);
  }

  entries(): ReadonlyMap<string, SessionProjectionEntry> {
    return this.projections;
  }

  /** Asks the Host for a complete snapshot (room open, resync, gap). */
  async refreshSnapshot(sessionId: string): Promise<void> {
    const host = this.host();
    if (!host) throw new Error("The Host is not connected");
    await host.request(
      (commandId) => ({ type: "getSessionProjectionSnapshot", requestId: commandId, sessionId }),
      (event) => event.type === "sessionProjectionSnapshot" && event.sessionId === sessionId,
    );
    const entry = this.projections.get(sessionId);
    if (!entry) return;
    this.projections.set(sessionId, { ...entry, refreshed: true });
    if (entry.complete) this.cutToFit.delete(sessionId);
    else this.cutToFit.set(sessionId, entry.omitted ?? "");
  }

  private handleSnapshot(link: DaemonLink, frame: DaemonSnapshotFrame): void {
    if (link !== this.link) return;
    const previous = this.projections.get(frame.sessionId);
    const continues = previous !== undefined && previous.epoch === frame.epoch;
    const state = applySessionProjectionSnapshot(continues ? previous.state : undefined, {
      sessionId: frame.sessionId,
      revision: frame.revision,
      // The gateway drops log lines (see the file comment); "omitted" leaves the section unavailable, so none is held.
      omittedFields: [...frame.omittedFields, "logs"],
      projection: { ...frame.projection, logs: [] },
    });
    this.projections.set(frame.sessionId, {
      state,
      epoch: frame.epoch,
      revision: frame.revision,
      // Completeness is sticky within an epoch: a later partial snapshot layers
      // onto state a complete one already filled in.
      complete: frame.complete || (continues ? previous.complete : false),
      ...((continues && previous.refreshed) || (!frame.complete && this.cutToFit.get(frame.sessionId) === omittedKey(frame.omittedFields)) ? { refreshed: true } : {}),
      omitted: omittedKey(frame.omittedFields),
      contentVersion: ++this.lastContentVersion,
      toolsComplete: !frame.omittedFields.includes("tools"),
    });
    this.listener.onSessionReset(frame.sessionId, previous);
    this.listener.onSessionsChanged();
  }

  private handleTransaction(link: DaemonLink, frame: DaemonTransactionFrame): void {
    if (link !== this.link) return;
    const previous = this.projections.get(frame.sessionId);
    if (!previous || previous.epoch !== frame.epoch || previous.revision !== frame.baseRevision) {
      // A gap or an epoch change: the folded state would silently diverge, so
      // discard this transaction and let a fresh snapshot re-seed the session.
      void this.recoverFrom(frame.sessionId, previous ? "gap" : "unknown-session");
      return;
    }
    const mutations = nonLogMutations(frame.mutations);
    const state = applySessionProjectionTransaction(previous.state, {
      sessionId: frame.sessionId,
      revision: frame.revision,
      mutations,
    });
    if (!state) return;
    const logOnly = mutations.length === 0;
    this.projections.set(frame.sessionId, {
      ...previous,
      state,
      revision: frame.revision,
      contentVersion: logOnly ? previous.contentVersion : ++this.lastContentVersion,
      // A `toolsSet` restates the whole list; a `toolUpsert` adds one call to whatever was held.
      toolsComplete: previous.toolsComplete || mutations.some((mutation) => mutation.type === "toolsSet"),
    });
    this.listener.onSessionTransaction(frame, logOnly);
    // The room list reads no log line, and a frame with none left changed nothing it shows.
    if (!logOnly) this.listener.onSessionsChanged();
  }

  /**
   * The Host listed every session it holds for this link's current registration
   * (the link only passes that one). Whatever it does not list is gone, for
   * example an archived Pickle deleted while the gateway was disconnected.
   */
  private handleBootstrapComplete(link: DaemonLink, frame: DaemonBootstrapCompleteFrame): void {
    if (link !== this.link) return;
    if (frame.partial) {
      // The Host could not hear from every daemon: the list may omit live sessions, so nothing is removed.
      logGateway("host bootstrap incomplete, pruning skipped", { listed: frame.sessionIds.length });
      return;
    }
    const listed = new Set(frame.sessionIds);
    let removed = false;
    for (const sessionId of [...this.projections.keys()]) {
      if (listed.has(sessionId)) continue;
      this.projections.delete(sessionId);
      this.cutToFit.delete(sessionId);
      this.setAutoRetry(sessionId, undefined);
      removed = true;
      this.listener.onSessionReset(sessionId);
    }
    if (removed) this.listener.onSessionsChanged();
  }

  /**
   * A phone's own deletion was acknowledged. The Host tells every other client that the session is gone, not the one that
   * asked, so the gateway drops the room itself.
   */
  forgetSession(sessionId: string): void {
    if (this.link) this.handleSessionRemoved(this.link, sessionId);
  }

  /** Another client deleted the session: its room closes now rather than at the next bootstrap. */
  private handleSessionRemoved(link: DaemonLink, sessionId: string): void {
    if (link !== this.link || !this.projections.delete(sessionId)) return;
    this.cutToFit.delete(sessionId);
    this.setAutoRetry(sessionId, undefined);
    this.listener.onSessionReset(sessionId);
    this.listener.onSessionGone?.(sessionId);
    this.listener.onSessionsChanged();
  }

  private async recoverFrom(sessionId: string, reason: string): Promise<void> {
    try {
      await this.refreshSnapshot(sessionId);
    } catch (error) {
      logGateway("projection recovery failed", { sessionId, reason, error: errorMessage(error) });
    }
  }

  private handleEvent(link: DaemonLink, event: DaemonEvent): void {
    if (link !== this.link) return;
    if (MAIN_EVENT_TYPES.has(event.type)) this.listener.onMainEvent(event);
    else if (event.type === "sessionAutoRetryUpdated") this.handleAutoRetry(event);
    else if (event.type === "dockLayoutSnapshot") {
      const snapshot = DockLayoutSnapshotEventSchema.safeParse(event);
      if (!snapshot.success) return;
      this.hostDockLayout = { seeded: snapshot.data.seeded, layout: snapshot.data.layout };
      this.listener.onSessionsChanged();
    } else if (event.type === "pickleFoldersSnapshot") {
      const snapshot = PickleFoldersSnapshotEventSchema.safeParse(event);
      if (!snapshot.success) return;
      const { seeded, pinned, recent, frequent } = snapshot.data;
      this.hostFolders = { seeded, pinned, recent, frequent };
      this.listener.onSessionsChanged();
    }
    else if (event.type === "inboxItemArrived") {
      const item = InboxItemSummarySchema.safeParse(event.item);
      if (item.success) this.listener.onInboxArrival(item.data);
    } else if (event.type === "alarmsUpdated") {
      const alarms = z.array(AlarmSchema).safeParse(event.alarms);
      if (alarms.success) this.listener.onAlarms(alarms.data);
    }
  }

  private handleAutoRetry(event: DaemonEvent): void {
    if (typeof event.sessionId !== "string") return;
    this.setAutoRetry(event.sessionId, heldAutoRetry(event.retry));
  }

  private setAutoRetry(sessionId: string, retry: HeldAutoRetry | undefined): void {
    const held = this.autoRetries.get(sessionId);
    if (!retry && !held) return;
    if (retry) this.autoRetries.set(sessionId, retry);
    else this.autoRetries.delete(sessionId);
    this.listener.onAutoRetry(sessionId, retry ? retryAsSentNow(retry, this.now()) : undefined);
  }

  private handleConnectionChange(link: DaemonLink, connected: boolean): void {
    if (link !== this.link) return;
    logGateway("host connection", { connected });
    // Retry state is live-only: after a drop nobody tells the gateway that the retry ended.
    if (!connected) for (const sessionId of [...this.autoRetries.keys()]) this.setAutoRetry(sessionId, undefined);
    if (connected) this.listener.onLinkConnected();
    this.listener.onConnectionChange();
    this.listener.onSessionsChanged();
  }
}

/** Longest provider message a phone gets: the cause of a retry, not a log. */
const RETRY_MESSAGE_CHARS = 500;

/**
 * A session's retry as the gateway keeps it: what a phone receives, and when Pi sends the request again on the Mac's
 * clock (`retryAt`, ms). The gateway runs on the same Mac as the daemon, so it turns that moment into the time left
 * each time it tells a phone.
 */
interface HeldAutoRetry {
  retry: Omit<RemoteAutoRetry, "retryInMs">;
  retryAt?: number;
}

/** The wire's `retry` (an object, or null once the model makes progress) as the gateway keeps it. */
function heldAutoRetry(value: unknown): HeldAutoRetry | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const retry = value as Record<string, unknown>;
  if (typeof retry.attempt !== "number" || typeof retry.maxAttempts !== "number" || typeof retry.errorMessage !== "string") return undefined;
  const retryAt = typeof retry.retryAt === "string" ? Date.parse(retry.retryAt) : Number.NaN;
  return {
    retry: {
      attempt: retry.attempt,
      maxAttempts: retry.maxAttempts,
      ...(typeof retry.errorCode === "string" && retry.errorCode ? { errorCode: retry.errorCode.slice(0, 80) } : {}),
      errorMessage: retry.errorMessage.length <= RETRY_MESSAGE_CHARS ? retry.errorMessage : `${retry.errorMessage.slice(0, RETRY_MESSAGE_CHARS - 1)}…`,
      ...(retry.waitingForNetwork === true ? { waitingForNetwork: true as const } : {}),
    },
    ...(Number.isFinite(retryAt) ? { retryAt } : {}),
  };
}

/** What a phone is told at `now`: the time left until the retry, while there is some. */
function retryAsSentNow(held: HeldAutoRetry, now: number): RemoteAutoRetry {
  const retryInMs = held.retryAt === undefined ? 0 : Math.round(held.retryAt - now);
  return retryInMs > 0 ? { ...held.retry, retryInMs } : held.retry;
}
