import { randomUUID } from "node:crypto";
import type { LogField } from "../local-log.js";
import {
  seedLayout,
  addSessionsToGroup,
  allKnownSessionIds,
  appendNewSessionIfMissing,
  containerOfSession,
  createGroup,
  pickNewGroupColor,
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
  type DockSessionDestination,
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
  /** Picks a new group's colour (`pickNewGroupColor`); tests pass a fixed one. Defaults to `Math.random`. */
  random?: () => number;
}

class DockLayoutCommandError extends Error {
  constructor(readonly code: DockLayoutErrorCode, message: string) {
    super(message);
  }
}

/** A group as `picky pickle-group-list` and the main agent read it: the wire shape of `dockGroupsSnapshot`. */
export interface CliDockGroup {
  id: string;
  name: string;
  color: number;
  memberSessionIds: string[];
  collapsed: boolean;
}

/** What `picky pickle-group-*` asks for (`manageDockGroups`). */
export interface CliGroupRequest {
  groupAction: "create" | "addMembers" | "removeMembers" | "removeGroup" | "archiveGroup";
  groupId?: string | undefined;
  name?: string | undefined;
  sessionIds?: readonly string[] | undefined;
  archiveMode?: "continue" | "stopThenArchive" | undefined;
}

/** A refusal of a group command, with the text the CLI prints. */
export class CliGroupError extends Error {}

/** The fields of a `manageDockGroups` frame the layout needs. */
export function cliGroupRequest(frame: Record<string, unknown>): CliGroupRequest {
  return {
    groupAction: frame.groupAction as CliGroupRequest["groupAction"],
    ...(typeof frame.groupId === "string" ? { groupId: frame.groupId } : {}),
    ...(typeof frame.name === "string" ? { name: frame.name } : {}),
    ...(Array.isArray(frame.sessionIds) ? { sessionIds: frame.sessionIds.filter((id): id is string => typeof id === "string") } : {}),
    ...(frame.archiveMode === "continue" || frame.archiveMode === "stopThenArchive" ? { archiveMode: frame.archiveMode } : {}),
  };
}

/**
 * Where a session being created goes in the dock: into the group with this exact id (the HUD's "new Pickle in this group"), or
 * into the group with this name, which is created when none has it (`picky pickle-create --group`, the main agent's `group`).
 */
export type CreationPlacement = { groupId: string } | { groupName: string };

/** A creation announced to the layout whose session has not been reported yet. */
interface ExpectedSession {
  /** The group this announcement made, which goes again if the creation fails and the group is empty. */
  createdGroupId?: string;
  timer: NodeJS.Timeout;
}

/** A creation that never reports its session is forgotten this long after it was announced: the session id is not kept in the layout. */
const EXPECTED_SESSION_TTL_MS = 120_000;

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
  /** Sessions placed in the layout before they exist, by id: a complete view must not take them for sessions that are gone. */
  private readonly expected = new Map<string, ExpectedSession>();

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
    this.forgetExpectation(sessionId);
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
    return new Set([...directory.presentSessionIds(), ...this.expected.keys()]);
  }

  // MARK: CLI groups and creation placement

  /** The groups, top to bottom, as the CLI reads them. */
  cliGroups(): CliDockGroup[] {
    return this.options.store.snapshot().layout.entries.flatMap((entry) => (entry.kind === "group" ? [toCliGroup(entry.group)] : []));
  }

  /**
   * `picky pickle-group-create|add|remove-members|remove|delete`: the same rules, order of checks, and texts the app applied
   * before it sent the Host an intent. `archiveMember` archives one member through its owner (the relay knows which daemon that
   * is); a group is removed only after every member has settled, so a failure leaves it as it is and the members archived so far
   * stay archived. Answers with the groups as they are afterwards.
   */
  async manageGroups(request: CliGroupRequest, archiveMember: (sessionId: string, mode: "continue" | "stopThenArchive" | undefined) => Promise<void>): Promise<CliDockGroup[]> {
    const ids = request.sessionIds ?? [];
    switch (request.groupAction) {
      case "create": {
        const name = validatedName(request.name);
        this.requireKnownForCli(ids);
        await this.cliChange((layout) => createGroup(layout, { id: randomUUID(), name, memberSessionIds: ids, colorRaw: this.newGroupColor(layout) }));
        break;
      }
      case "addMembers": {
        const group = this.validatedGroup(request.groupId);
        this.requireKnownForCli(ids);
        if (ids.length === 0) throw new CliGroupError("At least one Pickle session ID is required.");
        await this.cliChange((layout) => addSessionsToGroup(layout, [...new Set(ids)], group.id));
        break;
      }
      case "removeMembers": {
        const group = this.validatedGroup(request.groupId);
        if (ids.length === 0) throw new CliGroupError("At least one Pickle session ID is required.");
        for (const id of ids) if (!group.memberSessionIDs.includes(id)) throw new CliGroupError(`Pickle session ${id} is not a member of group ${group.id}.`);
        await this.cliChange((layout) => removeSessionsFromGroups(layout, [...new Set(ids)]));
        break;
      }
      case "removeGroup": {
        const group = this.validatedGroup(request.groupId);
        await this.cliChange((layout) => removeGroup(layout, group.id, true).layout);
        break;
      }
      case "archiveGroup": {
        const group = this.validatedGroup(request.groupId);
        // Owner changes cannot be undone by a failed layout change, so the group stays until every member has settled; the archived
        // members then keep the group's former slot, where restoring one puts it back.
        // A member that is archived already is the owner's no-op, since the Host reads no projection field.
        for (const sessionId of group.memberSessionIDs) {
          if (this.options.directory.isPresent(sessionId)) await archiveMember(sessionId, request.archiveMode);
        }
        const remaining = this.validatedGroup(group.id);
        await this.cliChange((layout) => removeGroup(layout, remaining.id, true).layout);
        break;
      }
    }
    return this.cliGroups();
  }

  private validatedGroup(groupId: string | undefined): DockGroup {
    const id = (groupId ?? "").trim();
    if (id === "") throw new CliGroupError("An exact Pickle group ID is required.");
    const group = groupWithId(this.options.store.snapshot().layout, id);
    if (!group) throw new CliGroupError(`Pickle group not found: ${id}`);
    return group;
  }

  private requireKnownForCli(sessionIds: readonly string[]): void {
    for (const id of sessionIds) if (!this.options.directory.isPresent(id)) throw new CliGroupError(`Pickle session not found: ${id}`);
  }

  /** One change from the CLI, published to every attached client, with the Host's own answer as the text when it cannot be saved. */
  private cliChange(change: (layout: DockLayout) => DockLayout): Promise<void> {
    return this.serialize(async () => {
      try {
        this.publish(await this.options.store.update((layout) => {
          if (!this.options.store.snapshot().seeded) throw new CliGroupError("The Pickle dock cannot be changed right now. Try again in a moment.");
          return change(layout);
        }));
      } catch (error) {
        if (error instanceof CliGroupError) throw error;
        this.options.log?.("dock layout write failed", { command: "cli group", error: error instanceof Error ? error.message : String(error) });
        throw new CliGroupError("The Pickle dock cannot be changed right now. Try again in a moment.");
      }
    });
  }

  /**
   * A session is about to be created into a group. The layout gets it at the top of that group, newest first, and every attached client its snapshot,
   * before the session exists, so the first frame a client sees of the Pickle finds it already drawn there. A group that does
   * not exist (the user removed it while the creation was in flight) leaves the Pickle where a new Pickle goes, at the bottom.
   * Nothing changes until the app handed its layout over. Resolves when the layout is written.
   */
  placeNewSession(sessionId: string, placement: CreationPlacement): Promise<void> {
    return this.serialize(async () => {
      if (!this.options.store.snapshot().seeded) return;
      // A session that exists is not new: a creation that names its id again is refused, and must not move it.
      if (this.options.directory.isPresent(sessionId) || allKnownSessionIds(this.options.store.snapshot().layout).has(sessionId)) return;
      let createdGroupId: string | undefined;
      try {
        const snapshot = await this.options.store.update((layout) => {
          if ("groupId" in placement) {
            const group = groupWithId(layout, placement.groupId);
            return group ? moveSessionAnchored(layout, sessionId, atGroupTop(group)) : layout;
          }
          const name = placement.groupName.trim();
          if (name === "") return layout;
          const existing = groupNamed(layout, name);
          if (existing) return moveSessionAnchored(layout, sessionId, atGroupTop(existing));
          createdGroupId = randomUUID();
          return createGroup(layout, { id: createdGroupId, name, memberSessionIds: [sessionId], colorRaw: this.newGroupColor(layout) });
        });
        if (!allKnownSessionIds(snapshot.layout).has(sessionId)) return;
        this.expect(sessionId, createdGroupId);
        this.publish(snapshot);
      } catch (error) {
        this.options.log?.("dock group placement failed", { sessionId, error: error instanceof Error ? error.message : String(error) });
      }
    });
  }

  /** The creation did not produce the session: it leaves the layout, and so does the group that only it caused. */
  cancelNewSessionPlacement(sessionId: string): void {
    const expected = this.expected.get(sessionId);
    if (!expected) return;
    this.forgetExpectation(sessionId);
    this.runInBackground("cancel placement", () => this.options.store.update((layout) => {
      let next = removeSession(layout, sessionId).layout;
      const created = expected.createdGroupId === undefined ? undefined : groupWithId(next, expected.createdGroupId);
      if (created && created.memberSessionIDs.length === 0) next = removeGroup(next, created.id, true).layout;
      return next;
    }));
  }

  private expect(sessionId: string, createdGroupId: string | undefined): void {
    this.forgetExpectation(sessionId);
    const timer = setTimeout(() => this.cancelNewSessionPlacement(sessionId), EXPECTED_SESSION_TTL_MS);
    timer.unref?.();
    this.expected.set(sessionId, { ...(createdGroupId === undefined ? {} : { createdGroupId }), timer });
  }

  private forgetExpectation(sessionId: string): void {
    const expected = this.expected.get(sessionId);
    if (!expected) return;
    clearTimeout(expected.timer);
    this.expected.delete(sessionId);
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

  /** A new group starts in the colour its creator asked for, or else a random accent, never gray, preferring one no group uses yet. */
  private newGroupColor(layout: DockLayout, requested?: number): number {
    return requested ?? pickNewGroupColor(layout, this.options.random ?? Math.random);
  }

  private change(layout: DockLayout, command: Exclude<DockLayoutCommand, { type: "seedDockLayout" }>): DockLayout {
    switch (command.type) {
      case "createDockGroup":
        if (groupWithId(layout, command.groupId)) throw new DockLayoutCommandError("dockGroupExists", `Dock group ${command.groupId} already exists.`);
        this.requireKnown(layout, command.memberSessionIds ?? []);
        return createGroup(layout, {
          id: command.groupId,
          ...(command.name === undefined ? {} : { name: command.name }),
          memberSessionIds: command.memberSessionIds ?? [],
          colorRaw: this.newGroupColor(layout, command.colorRaw),
        });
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

function toCliGroup(group: DockGroup): CliDockGroup {
  return { id: group.id, name: group.name, color: group.colorRaw, memberSessionIds: [...group.memberSessionIDs], collapsed: group.isCollapsed };
}

function validatedName(value: string | undefined): string {
  const name = (value ?? "").trim();
  if (name === "") throw new CliGroupError("A non-empty Pickle group name is required.");
  return name;
}

/** The first group whose trimmed name matches, ignoring case: how a name finds the group a Pickle joins. */
function groupNamed(layout: DockLayout, name: string): DockGroup | undefined {
  const target = name.trim().toLowerCase();
  return layout.entries.flatMap((entry) => (entry.kind === "group" ? [entry.group] : [])).find((group) => group.name.trim().toLowerCase() === target);
}

function requireGroup(layout: DockLayout, groupId: string): void {
  if (!groupWithId(layout, groupId)) throw new DockLayoutCommandError("dockGroupNotFound", `Dock group ${groupId} does not exist.`);
}

/** A new Pickle joins its group at the top, above the first member; an empty group just takes it. */
function atGroupTop(group: DockGroup): DockSessionDestination {
  const first = group.memberSessionIDs[0];
  return { kind: "group", groupId: group.id, placement: first === undefined ? { kind: "end" } : { kind: "before", anchorId: first } };
}
