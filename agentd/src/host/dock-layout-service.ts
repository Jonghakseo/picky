import type { LogField } from "../local-log.js";
import {
  seedLayout,
  addSessionsToGroup,
  allKnownSessionIds,
  appendNewSessionIfMissing,
  containerOfSession,
  createGroup,
  groupWithId,
  moveGroupAnchored,
  moveSessionAnchored,
  pruneUnknownSessions,
  removeGroup,
  removeSession,
  removeSessionsFromGroups,
  renameGroup,
  setGroupCollapsed,
  setGroupColor,
  type DockGroup,
  type DockLayout,
} from "./dock-layout-policy.js";
import type { DockLayoutCommand, DockLayoutErrorCode } from "./dock-layout-protocol.js";
import type { DockLayoutSnapshot, DockLayoutStore } from "./dock-layout-store.js";
import { childDaemonId, PRIMARY_DAEMON, type DaemonId, type SessionDirectory, type SessionTopology } from "./session-directory.js";

/** One session connection that registered `dockLayout`: what the service sends it. */
export interface DockLayoutClient {
  /** `commandId` is set on the copy that answers that client's own command. */
  sendDockLayoutSnapshot(snapshot: DockLayoutSnapshot, commandId?: string): void;
  ackDockLayoutCommand(commandId: string): void;
  failDockLayoutCommand(commandId: string, code: DockLayoutErrorCode, message: string): void;
}

export interface DockLayoutServiceOptions {
  store: DockLayoutStore;
  directory: SessionDirectory;
  topology: Pick<SessionTopology, "liveChildren" | "restartReconciled">;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

class DockLayoutCommandError extends Error {
  constructor(readonly code: DockLayoutErrorCode, message: string) {
    super(message);
  }
}

/**
 * The Host's keeper of the dock layout (docs/multi-platform-plan.md 5.2, step 2e): the one place the rules run. It
 * applies the commands clients send, keeps the layout in step with the sessions the Host sees, and publishes every
 * change to the clients that registered `dockLayout`.
 *
 * Every change goes through the store, one at a time, and is written before anyone hears of it.
 *
 * Reconciling follows the user's decision that archiving never moves a Pickle: a session joins the layout at the bottom
 * the first time clients are given a frame for it, and leaves it only when it no longer exists.
 * - A daemon acknowledged its deletion.
 * - Or the Host has a complete view in which it is absent: every daemon that is live now (the primary and each child) has
 *   completed an authoritative bootstrap since this Host started, no handover is in flight, and the session is in
 *   none of the tables. A partial view never prunes: a bootstrap that is still incremental, a daemon that has not
 *   reported yet after a Host restart, a lease that is moving.
 *
 * Until the app seeds the store nothing here changes the layout (the seed replaces it wholesale). The seed itself is
 * followed by an append of every session the Host already knows.
 */
export class DockLayoutService {
  private readonly clients = new Set<DockLayoutClient>();
  /** Daemons that completed an authoritative bootstrap since this Host started. A restarted child is a new daemon id. */
  private readonly viewed = new Set<DaemonId>();
  /** The newest revision the attached clients have been given; -1 until the first client attaches. */
  private published = -1;
  /** Commands and the Host's own changes run one after the other, each published before the next starts, so no client sees revisions out of order. */
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly options: DockLayoutServiceOptions) {
    options.directory.onSessionPresent((sessionId) => this.sessionPresent(sessionId));
  }

  get store(): DockLayoutStore {
    return this.options.store;
  }

  // MARK: Clients

  /** Starts sending to a client, beginning with the current snapshot. Attaching twice sends nothing more. */
  attach(client: DockLayoutClient): void {
    if (this.clients.has(client)) return;
    this.clients.add(client);
    const snapshot = this.options.store.snapshot();
    if (this.published < 0) this.published = snapshot.revision;
    client.sendDockLayoutSnapshot(snapshot);
  }

  detach(client: DockLayoutClient): void {
    this.clients.delete(client);
  }

  /** Applies one command, then answers: the snapshot that carries its id, then its ack; or an error carrying its id. */
  handle(client: DockLayoutClient, command: DockLayoutCommand): Promise<void> {
    return this.serialize(async () => {
      let snapshot: DockLayoutSnapshot;
      try {
        snapshot = await this.apply(command);
      } catch (error) {
        if (error instanceof DockLayoutCommandError) {
          client.failDockLayoutCommand(command.id, error.code, error.message);
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        this.options.log?.("dock layout write failed", { command: command.type, error: message });
        client.failDockLayoutCommand(command.id, "dockLayoutWriteFailed", "The dock layout could not be saved.");
        return;
      }
      this.publish(snapshot, { client, commandId: command.id });
      client.ackDockLayoutCommand(command.id);
    });
  }

  /** The groups that list this session as a member: one, or none; more than one is a layout a CLI caller cannot be placed in. */
  groupsOfSession(sessionId: string): DockGroup[] {
    return this.options.store.snapshot().layout.entries.flatMap((entry) => (entry.kind === "group" && entry.group.memberSessionIDs.includes(sessionId) ? [entry.group] : []));
  }

  // MARK: What the Host sees

  /** The directory gave clients a frame for this session for the first time. */
  private sessionPresent(sessionId: string): void {
    if (!this.options.store.snapshot().seeded) return;
    this.runInBackground("append session", () => this.options.store.update((layout) => (this.options.store.snapshot().seeded ? appendNewSessionIfMissing(layout, sessionId).layout : layout)));
  }

  /** A daemon acknowledged the deletion of this session. Its group, if any, stays, as an emptied group does everywhere. */
  noteSessionDeleted(sessionId: string): void {
    if (!this.options.store.snapshot().seeded) return;
    this.runInBackground("remove deleted session", () => this.options.store.update((layout) => removeSession(layout, sessionId).layout));
  }

  /** A client's bootstrap on one daemon completed. Only an authoritative completion counts toward a complete view. */
  noteBootstrapCompleted(daemon: DaemonId, authoritative: boolean): void {
    if (!authoritative) return;
    this.viewed.add(daemon);
    this.pruneOnCompleteView();
  }

  /** The topology changed (a child became ready or exited, a restart's returns started): the view may be complete now. */
  reevaluate(): void {
    this.pruneOnCompleteView();
  }

  private pruneOnCompleteView(): void {
    if (this.completeView() === undefined) return;
    this.runInBackground("reconcile on complete view", () => this.options.store.update((layout) => {
      // Decided again inside the serialized slot: a daemon may have started since this was scheduled.
      const universe = this.completeView();
      return universe ? this.reconcileWith(layout, universe) : layout;
    }));
  }

  /**
   * The layout holds exactly the sessions that exist: the ones it lacks join at the bottom (in the directory's order), then the
   * ones that are gone leave. Appending first means a session that exists is never left out, whatever happened to it before (a
   * seed that lacked it, a write that failed).
   */
  private reconcileWith(layout: DockLayout, universe: ReadonlySet<string>): DockLayout {
    let next = layout;
    for (const sessionId of this.options.directory.presentSessionIds()) next = appendNewSessionIfMissing(next, sessionId).layout;
    return pruneUnknownSessions(next, { universe }).layout;
  }

  /** The sessions that exist, when the Host has seen every live daemon's list; `undefined` when its view is partial. */
  private completeView(): Set<string> | undefined {
    const { store, directory, topology } = this.options;
    if (!store.snapshot().seeded) return undefined;
    const live = [PRIMARY_DAEMON, ...topology.liveChildren().map((child) => childDaemonId(child.sessionId, child.generation))];
    if (!live.every((daemon) => this.viewed.has(daemon))) return undefined;
    // After a Host restart the sessions whose child died meanwhile are in no list until their return starts.
    if (topology.restartReconciled?.() === false) return undefined;
    if (directory.hasPinned()) return undefined;
    return new Set(directory.presentSessionIds());
  }

  // MARK: Changes

  private async apply(command: DockLayoutCommand): Promise<DockLayoutSnapshot> {
    const { store } = this.options;
    if (command.type === "seedDockLayout") {
      const present = new Set(this.options.directory.presentSessionIds());
      const offered = seedLayout(command.layout, {
        present,
        ...(command.expandAllGroups === undefined ? {} : { expandAllGroups: command.expandAllGroups }),
        ...(command.legacyManualOrder === undefined ? {} : { legacyManualOrder: command.legacyManualOrder }),
        ...(command.appendOrder === undefined ? {} : { appendOrder: command.appendOrder }),
      });
      const seeded = await store.seed(offered);
      return seeded.changed ? this.afterSeed() : seeded.snapshot;
    }
    return store.update((layout) => {
      if (!store.snapshot().seeded) throw new DockLayoutCommandError("dockLayoutNotSeeded", "The dock layout has not been handed over yet.");
      return this.change(layout, command);
    });
  }

  /** Sessions the Host already knows and the seed lacks join at the bottom; a complete view also drops what is gone. */
  private afterSeed(): Promise<DockLayoutSnapshot> {
    return this.options.store.update((layout) => {
      let next = layout;
      for (const sessionId of this.options.directory.presentSessionIds()) next = appendNewSessionIfMissing(next, sessionId).layout;
      const universe = this.completeView();
      return universe ? this.reconcileWith(next, universe) : next;
    });
  }

  private change(layout: DockLayout, command: Exclude<DockLayoutCommand, { type: "seedDockLayout" }>): DockLayout {
    switch (command.type) {
      case "createDockGroup":
        if (groupWithId(layout, command.groupId)) throw new DockLayoutCommandError("dockGroupExists", `Dock group ${command.groupId} already exists.`);
        this.requireKnown(layout, command.memberSessionIds ?? []);
        return createGroup(layout, { id: command.groupId, ...(command.name === undefined ? {} : { name: command.name }), memberSessionIds: command.memberSessionIds ?? [] });
      case "renameDockGroup":
        requireGroup(layout, command.groupId);
        return renameGroup(layout, command.groupId, command.name);
      case "setDockGroupColor":
        requireGroup(layout, command.groupId);
        return setGroupColor(layout, command.groupId, command.colorRaw);
      case "setDockGroupCollapsedDefault":
        requireGroup(layout, command.groupId);
        return setGroupCollapsed(layout, command.groupId, command.isCollapsed);
      case "removeDockGroup":
        requireGroup(layout, command.groupId);
        return removeGroup(layout, command.groupId, true).layout;
      case "addDockGroupMembers":
        requireGroup(layout, command.groupId);
        this.requireKnown(layout, command.sessionIds);
        return addSessionsToGroup(layout, [...new Set(command.sessionIds)], command.groupId);
      case "removeDockGroupMembers": {
        const ids = [...new Set(command.sessionIds)];
        for (const id of ids) {
          if (containerOfSession(layout, id)?.kind !== "group") throw new DockLayoutCommandError("dockSessionNotInGroup", `Session ${id} is not in a dock group.`);
        }
        return removeSessionsFromGroups(layout, ids);
      }
      case "moveDockSession":
        if (command.destination.kind === "group") requireGroup(layout, command.destination.groupId);
        this.requireKnown(layout, [command.sessionId]);
        return moveSessionAnchored(layout, command.sessionId, command.destination);
      case "moveDockGroup":
        requireGroup(layout, command.groupId);
        return moveGroupAnchored(layout, command.groupId, command.placement);
    }
  }

  /** A session the layout or the Host's table has never heard of is refused, rather than parked in the layout until a prune. */
  private requireKnown(layout: DockLayout, sessionIds: readonly string[]): void {
    const known = allKnownSessionIds(layout);
    for (const id of sessionIds) {
      if (!known.has(id) && !this.options.directory.isPresent(id)) throw new DockLayoutCommandError("dockSessionUnknown", `Session ${id} is not known to the dock.`);
    }
  }

  // MARK: Publishing

  /** Everyone attached gets a snapshot newer than the last they were given; the client that asked always gets its own copy. */
  private publish(snapshot: DockLayoutSnapshot, origin?: { client: DockLayoutClient; commandId: string }): void {
    const newer = snapshot.revision > this.published;
    if (newer) this.published = snapshot.revision;
    for (const client of [...this.clients]) {
      if (origin && client === origin.client) client.sendDockLayoutSnapshot(snapshot, origin.commandId);
      else if (newer) client.sendDockLayoutSnapshot(snapshot);
    }
  }

  private runInBackground(what: string, work: () => Promise<DockLayoutSnapshot>): void {
    void this.serialize(async () => {
      try {
        this.publish(await work());
      } catch (error) {
        this.options.log?.("dock layout change failed", { what, error: error instanceof Error ? error.message : String(error) });
      }
    });
  }

  private serialize(work: () => Promise<void>): Promise<void> {
    const run = this.tail.then(work);
    this.tail = run.catch(() => undefined);
    return run;
  }
}

function requireGroup(layout: DockLayout, groupId: string): void {
  if (!groupWithId(layout, groupId)) throw new DockLayoutCommandError("dockGroupNotFound", `Dock group ${groupId} does not exist.`);
}
