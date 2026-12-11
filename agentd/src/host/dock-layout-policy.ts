import { z } from "zod";

/**
 * The dock layout and the rules that change it (docs/multi-platform-plan.md 5.2, step 2e). A port of the persisted
 * model in `Picky/Sessions/Dock/PickyDockLayout.swift` and of the group operations the app ran itself until c5d550df
 * made the Host the only writer (that commit removed `PickySessionDockLayoutController.swift`), as pure functions on
 * immutable values: every function returns a new layout and never touches the one it was given. The store
 * (`dock-layout-store.ts`) decides what to persist and when.
 *
 * The JSON shape is the one the Mac app wrote under the `dockLayout` key of its `settings.json` before the Host kept the
 * layout; the app hands that copy over once to seed `Host/dock-layout.json` (`dock-layout-store.ts`). It is pinned by the
 * fixtures in `contracts/dock-layout/` (this module's schema and `PickyDockLayoutContractTests.swift` both read them).
 * Note the property names: a group's colour is the integer `colorRaw`, and its members are `memberSessionIDs`.
 *
 * Two families of moves live here. The index-based ones are ports of the Swift primitives the app had until c5d550df,
 * kept as they were ported. The id-anchored ones ("before this sibling", "after this member", "at the end") are what
 * a client should send: an index measured on an older snapshot lands in the wrong slot once the Host can change the layout
 * under a client, while an anchor still names the intended neighbour.
 */

/** The accent palette, stored as an integer so reordering the picker never changes an existing group's colour. */
export const DOCK_GROUP_COLORS = { teal: 0, amber: 1, blue: 2, pink: 3, purple: 4, red: 5, gray: 6 } as const;
/** The neutral colour. A layout written before new groups got a random colour may hold it; a new group never starts with it. */
export const DEFAULT_DOCK_GROUP_COLOR = DOCK_GROUP_COLORS.gray;
/** The colours a new group may start with: every accent except the neutral gray. */
export const NEW_DOCK_GROUP_COLORS: readonly number[] = [
  DOCK_GROUP_COLORS.teal,
  DOCK_GROUP_COLORS.amber,
  DOCK_GROUP_COLORS.blue,
  DOCK_GROUP_COLORS.pink,
  DOCK_GROUP_COLORS.purple,
  DOCK_GROUP_COLORS.red,
];

export interface DockGroup {
  readonly id: string;
  readonly name: string;
  readonly colorRaw: number;
  /** Top to bottom, as rendered inside the group. */
  readonly memberSessionIDs: readonly string[];
  /** The stored default; each screen may override it locally. */
  readonly isCollapsed: boolean;
}

/** One top-level slot: an ungrouped Pickle, or a group. */
export type DockEntry =
  | { readonly kind: "session"; readonly id: string }
  | { readonly kind: "group"; readonly group: DockGroup };

/** Top of the dock is `entries[0]`; the bottom is the last entry, next to the `+` slot. */
export interface DockLayout {
  readonly entries: readonly DockEntry[];
}

const DockGroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  colorRaw: z.number().int(),
  memberSessionIDs: z.array(z.string()),
  isCollapsed: z.boolean(),
});

const DockEntrySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("session"), id: z.string() }),
  z.object({ kind: z.literal("group"), group: DockGroupSchema }),
]);

/** Rejects an unknown entry kind, as the Swift decoder does. */
export const DockLayoutSchema: z.ZodType<DockLayout> = z.object({ entries: z.array(DockEntrySchema) });

export const EMPTY_DOCK_LAYOUT: DockLayout = { entries: [] };

/** Where a session or group lands relative to one sibling. An anchor that is not in the container means "the end". */
export type DockPlacement =
  | { readonly kind: "before"; readonly anchorId: string }
  | { readonly kind: "after"; readonly anchorId: string }
  | { readonly kind: "end" };

/**
 * Where a session goes. At the top level an anchor is a top-level sibling: an ungrouped session's id or a group's
 * id. Inside a group an anchor is a member's session id.
 */
export type DockSessionDestination =
  | { readonly kind: "topLevel"; readonly placement: DockPlacement }
  | { readonly kind: "group"; readonly groupId: string; readonly placement: DockPlacement };

/** A position in the layout, as an index: the Swift `PickyDockContainer`. */
export type DockContainer =
  | { readonly kind: "topLevel"; readonly index: number }
  | { readonly kind: "group"; readonly groupId: string; readonly memberIndex: number };

// MARK: - Reading

export function groupsOf(layout: DockLayout): DockGroup[] {
  return layout.entries.flatMap((entry) => (entry.kind === "group" ? [entry.group] : []));
}

export function groupWithId(layout: DockLayout, id: string): DockGroup | undefined {
  for (const entry of layout.entries) {
    if (entry.kind === "group" && entry.group.id === id) return entry.group;
  }
  return undefined;
}

/** Every session id the layout knows, top level or grouped. */
export function allKnownSessionIds(layout: DockLayout): Set<string> {
  const ids = new Set<string>();
  for (const entry of layout.entries) {
    if (entry.kind === "session") ids.add(entry.id);
    else for (const member of entry.group.memberSessionIDs) ids.add(member);
  }
  return ids;
}

/** Which container holds a session; `undefined` when the layout does not know it. */
export function containerOfSession(layout: DockLayout, id: string): DockContainer | undefined {
  for (const [index, entry] of layout.entries.entries()) {
    if (entry.kind === "session") {
      if (entry.id === id) return { kind: "topLevel", index };
    } else {
      const memberIndex = entry.group.memberSessionIDs.indexOf(id);
      if (memberIndex !== -1) return { kind: "group", groupId: entry.group.id, memberIndex };
    }
  }
  return undefined;
}

// MARK: - Index-based primitives (the Swift port)

/** Every group expanded: the one-time migration away from the folder dock, which stored all groups collapsed. */
export function expandingAllGroups(layout: DockLayout): DockLayout {
  return { entries: layout.entries.map((entry) => (entry.kind === "group" ? { kind: "group", group: { ...entry.group, isCollapsed: false } } : entry)) };
}

export interface PruneOptions {
  /** The sessions that still exist. */
  readonly universe: ReadonlySet<string>;
  /**
   * Group members kept in their group even when absent from `universe`, so an archived Pickle returns to its group
   * and slot on restore. Applies to group members only: a top-level session absent from `universe` is dropped.
   */
  readonly retainedGroupMemberIds?: ReadonlySet<string>;
}

/** Drops every session id outside `universe` from the top level and from each group. */
export function pruneUnknownSessions(layout: DockLayout, options: PruneOptions): { layout: DockLayout; changed: boolean } {
  const retained = options.retainedGroupMemberIds ?? new Set<string>();
  let changed = false;
  const entries: DockEntry[] = [];
  for (const entry of layout.entries) {
    if (entry.kind === "session") {
      if (options.universe.has(entry.id)) entries.push(entry);
      else changed = true;
      continue;
    }
    const members = entry.group.memberSessionIDs.filter((id) => options.universe.has(id) || retained.has(id));
    if (members.length !== entry.group.memberSessionIDs.length) {
      changed = true;
      entries.push({ kind: "group", group: { ...entry.group, memberSessionIDs: members } });
    } else {
      entries.push(entry);
    }
  }
  return changed ? { layout: { entries }, changed } : { layout, changed };
}

/** Appends a brand-new session at the bottom of the dock. A session the layout already knows is left alone. */
export function appendNewSessionIfMissing(layout: DockLayout, id: string): { layout: DockLayout; changed: boolean } {
  if (allKnownSessionIds(layout).has(id)) return { layout, changed: false };
  return { layout: { entries: [...layout.entries, { kind: "session", id }] }, changed: true };
}

/**
 * Removes a session wherever it lives. A group left empty stays, so the user can still drop Pickles into it or
 * delete it. `from` is where the session was, or `undefined` when the layout did not know it.
 */
export function removeSession(layout: DockLayout, id: string): { layout: DockLayout; from: DockContainer | undefined } {
  const from = containerOfSession(layout, id);
  if (from === undefined) return { layout, from };
  if (from.kind === "topLevel") return { layout: { entries: layout.entries.filter((_, index) => index !== from.index) }, from };
  return { layout: replaceGroup(layout, from.groupId, (group) => ({ ...group, memberSessionIDs: group.memberSessionIDs.filter((_, index) => index !== from.memberIndex) })), from };
}

/**
 * Inserts a session at an index of a container, clamped to its bounds. The caller removes the session from its
 * old place first (`moveSession` does both). An unknown group falls back to appending at the top level, so the
 * session is not lost.
 */
export function insertSession(layout: DockLayout, id: string, destination: DockContainer): DockLayout {
  if (destination.kind === "topLevel") {
    const index = clamp(destination.index, layout.entries.length);
    return { entries: insertAt(layout.entries, index, { kind: "session", id }) };
  }
  if (groupWithId(layout, destination.groupId) === undefined) return { entries: [...layout.entries, { kind: "session", id }] };
  return replaceGroup(layout, destination.groupId, (group) => ({ ...group, memberSessionIDs: insertAt(group.memberSessionIDs, clamp(destination.memberIndex, group.memberSessionIDs.length), id) }));
}

/**
 * Atomic move: `destination` is the final address in the layout after the move ("drop where the cursor points"), so
 * the session is removed first and then inserted at that index.
 */
export function moveSession(layout: DockLayout, id: string, destination: DockContainer): DockLayout {
  return insertSession(removeSession(layout, id).layout, id, destination);
}

/** Reorders a group among the top-level entries to a final index, clamped. A missing group changes nothing. */
export function moveGroup(layout: DockLayout, id: string, toTopLevelIndex: number): DockLayout {
  const index = layout.entries.findIndex((entry) => entry.kind === "group" && entry.group.id === id);
  if (index === -1) return layout;
  const entry = layout.entries[index]!;
  const rest = layout.entries.filter((_, position) => position !== index);
  return { entries: insertAt(rest, clamp(toTopLevelIndex, rest.length), entry) };
}

/** Changes one group in place; a missing group changes nothing. */
export function updateGroup(layout: DockLayout, id: string, transform: (group: DockGroup) => DockGroup): DockLayout {
  return replaceGroup(layout, id, transform);
}

/**
 * Removes a group. With `keepMembers` its members are spliced back into the top level where the group was ("ungroup"),
 * and `removedMemberIds` is empty. Without it the members go too and are returned, for the caller to archive.
 */
export function removeGroup(layout: DockLayout, id: string, keepMembers: boolean): { layout: DockLayout; removedMemberIds: string[] } {
  const index = layout.entries.findIndex((entry) => entry.kind === "group" && entry.group.id === id);
  if (index === -1) return { layout, removedMemberIds: [] };
  const group = (layout.entries[index] as { kind: "group"; group: DockGroup }).group;
  const before = layout.entries.slice(0, index);
  const after = layout.entries.slice(index + 1);
  if (keepMembers) {
    const members = group.memberSessionIDs.map((memberId): DockEntry => ({ kind: "session", id: memberId }));
    return { layout: { entries: [...before, ...members, ...after] }, removedMemberIds: [] };
  }
  return { layout: { entries: [...before, ...after] }, removedMemberIds: [...group.memberSessionIDs] };
}

// MARK: - Group and bookkeeping operations (the Swift controller)

export interface CreateGroupOptions {
  /** The new group's id; the caller generates it so this module stays deterministic. */
  readonly id: string;
  readonly name?: string;
  readonly memberSessionIds?: readonly string[];
  /** The new group's colour; the caller picks it (`pickNewGroupColor`) so this module stays deterministic. */
  readonly colorRaw: number;
}

/**
 * The colour for a new group: one of `NEW_DOCK_GROUP_COLORS` (never gray), chosen at random among those the fewest
 * existing groups use, so a colour no group has yet comes first. `random` returns a number in [0, 1).
 */
export function pickNewGroupColor(layout: DockLayout, random: () => number): number {
  const uses = new Map<number, number>(NEW_DOCK_GROUP_COLORS.map((color) => [color, 0]));
  for (const group of groupsOf(layout)) {
    const count = uses.get(group.colorRaw);
    if (count !== undefined) uses.set(group.colorRaw, count + 1);
  }
  const fewest = Math.min(...uses.values());
  const candidates = NEW_DOCK_GROUP_COLORS.filter((color) => uses.get(color) === fewest);
  const index = Math.min(candidates.length - 1, Math.max(0, Math.floor(random() * candidates.length)));
  return candidates[index] as number;
}

/**
 * Appends a group at the bottom, expanded so its members show. The name is trimmed; members are deduplicated in
 * request order and taken out of wherever they were. A member the layout does not know yet is still listed.
 */
export function createGroup(layout: DockLayout, options: CreateGroupOptions): DockLayout {
  let next = layout;
  const members: string[] = [];
  const seen = new Set<string>();
  for (const memberId of options.memberSessionIds ?? []) {
    if (seen.has(memberId)) continue;
    seen.add(memberId);
    next = removeSession(next, memberId).layout;
    members.push(memberId);
  }
  const group: DockGroup = { id: options.id, name: (options.name ?? "").trim(), colorRaw: options.colorRaw, memberSessionIDs: members, isCollapsed: false };
  return { entries: [...next.entries, { kind: "group", group }] };
}

/** Sets a group's name, trimmed. */
export function renameGroup(layout: DockLayout, id: string, name: string): DockLayout {
  return updateGroup(layout, id, (group) => ({ ...group, name: name.trim() }));
}

export function setGroupColor(layout: DockLayout, id: string, colorRaw: number): DockLayout {
  return updateGroup(layout, id, (group) => ({ ...group, colorRaw }));
}

/** The stored default only; each display keeps its own override on top. */
export function setGroupCollapsed(layout: DockLayout, id: string, collapsed: boolean): DockLayout {
  return updateGroup(layout, id, (group) => ({ ...group, isCollapsed: collapsed }));
}

/** Moves sessions to the end of one group, one after the other, so they keep the request order. */
export function addSessionsToGroup(layout: DockLayout, sessionIds: readonly string[], groupId: string): DockLayout {
  let next = layout;
  for (const sessionId of sessionIds) {
    const memberIndex = groupWithId(next, groupId)?.memberSessionIDs.length ?? 0;
    next = moveSession(next, sessionId, { kind: "group", groupId, memberIndex });
  }
  return next;
}

/** Moves sessions out of their groups to the bottom of the top level, keeping the request order. */
export function removeSessionsFromGroups(layout: DockLayout, sessionIds: readonly string[]): DockLayout {
  let next = layout;
  for (const sessionId of sessionIds) next = moveSession(next, sessionId, { kind: "topLevel", index: next.entries.length });
  return next;
}

export interface ReconcileOptions {
  /** The sessions that exist and are active, newest first. */
  readonly activeSessionIds: readonly string[];
  /** Archived sessions: they leave the active set but keep their place inside a group. */
  readonly archivedSessionIds?: readonly string[];
  /** The pre-grouping drag order, newest first. Seeds an empty layout only. */
  readonly legacyManualOrder?: readonly string[];
}

/**
 * Keeps the layout in step with the sessions that exist: drops the ones that are gone, and appends brand-new ones at the
 * bottom with the newest last. Active ids arrive newest first and entries run top down, so the list is walked backwards.
 */
export function reconcile(layout: DockLayout, options: ReconcileOptions): { layout: DockLayout; changed: boolean } {
  const universe = new Set(options.activeSessionIds);
  const pruned = pruneUnknownSessions(layout, { universe, retainedGroupMemberIds: new Set(options.archivedSessionIds ?? []) });
  let next = pruned.layout;
  let changed = pruned.changed;
  const legacy = options.legacyManualOrder ?? [];
  if (next.entries.length === 0 && legacy.length > 0) {
    for (const sessionId of [...legacy].reverse()) {
      if (!universe.has(sessionId)) continue;
      const appended = appendNewSessionIfMissing(next, sessionId);
      next = appended.layout;
      changed ||= appended.changed;
    }
  }
  for (const sessionId of [...options.activeSessionIds].reverse()) {
    const appended = appendNewSessionIfMissing(next, sessionId);
    next = appended.layout;
    changed ||= appended.changed;
  }
  return { layout: next, changed };
}

export interface SeedOptions {
  /** The one-time migration away from the folder dock: every group expanded. */
  readonly expandAllGroups?: boolean;
  /** The pre-grouping drag order, newest first. Replayed onto an empty layout only. */
  readonly legacyManualOrder?: readonly string[];
  /** Sessions the app knows that its copy lacks, in the order they should join at the bottom. */
  readonly appendOrder?: readonly string[];
  /** The sessions that exist: an id outside it is never put into the layout. */
  readonly present: ReadonlySet<string>;
}

/**
 * What the app's own copy becomes when the Host takes it: the expand migration if asked, the legacy order replayed onto an empty
 * layout (the ported branch of `reconcile`: newest first, so walked backwards, existing sessions only), then the sessions of
 * `appendOrder` the layout lacks, in that order. Other sessions the Host knows are appended by the caller.
 */
export function seedLayout(layout: DockLayout, options: SeedOptions): DockLayout {
  let next = options.expandAllGroups ? expandingAllGroups(layout) : layout;
  const legacy = options.legacyManualOrder ?? [];
  if (next.entries.length === 0) {
    for (const sessionId of [...legacy].reverse()) {
      if (options.present.has(sessionId)) next = appendNewSessionIfMissing(next, sessionId).layout;
    }
  }
  for (const sessionId of options.appendOrder ?? []) {
    if (options.present.has(sessionId)) next = appendNewSessionIfMissing(next, sessionId).layout;
  }
  return next;
}

// MARK: - Id-anchored moves

/**
 * Moves a session so it lands relative to a named neighbour, or at the end of a container.
 *
 * - An anchor that is not in the target container lands the session at the end of that container.
 * - An anchor that is the session itself, or a target group that does not exist, changes nothing: the move cannot
 *   be honoured, and dropping the session somewhere else would surprise the user more than leaving it.
 * - A session the layout does not know yet is inserted, as `moveSession` does, so a Pickle that is not in the layout
 *   yet can still be placed.
 */
export function moveSessionAnchored(layout: DockLayout, sessionId: string, destination: DockSessionDestination): DockLayout {
  if (destination.placement.kind !== "end" && destination.placement.anchorId === sessionId) return layout;
  if (destination.kind === "group" && groupWithId(layout, destination.groupId) === undefined) return layout;
  const without = removeSession(layout, sessionId).layout;
  if (destination.kind === "topLevel") {
    return { entries: place(without.entries, { kind: "session", id: sessionId }, destination.placement, topLevelKey) };
  }
  return replaceGroup(without, destination.groupId, (group) => ({ ...group, memberSessionIDs: place(group.memberSessionIDs, sessionId, destination.placement, (member) => member) }));
}

/**
 * Moves a group among the top-level entries so it lands before or after a top-level sibling (a session id or another
 * group's id), or at the end. A missing anchor means the end; a missing group, or an anchor that is the group itself,
 * changes nothing.
 */
export function moveGroupAnchored(layout: DockLayout, groupId: string, placement: DockPlacement): DockLayout {
  if (placement.kind !== "end" && placement.anchorId === groupId) return layout;
  const index = layout.entries.findIndex((entry) => entry.kind === "group" && entry.group.id === groupId);
  if (index === -1) return layout;
  const entry = layout.entries[index]!;
  const rest = layout.entries.filter((_, position) => position !== index);
  return { entries: place(rest, entry, placement, topLevelKey) };
}

// MARK: - Helpers

function topLevelKey(entry: DockEntry): string {
  return entry.kind === "session" ? entry.id : entry.group.id;
}

/** Inserts `item` before or after the element whose key is the anchor; at the end when there is no such element. */
function place<T>(items: readonly T[], item: T, placement: DockPlacement, keyOf: (item: T) => string): T[] {
  if (placement.kind === "end") return [...items, item];
  const anchorIndex = items.findIndex((candidate) => keyOf(candidate) === placement.anchorId);
  if (anchorIndex === -1) return [...items, item];
  return insertAt(items, placement.kind === "before" ? anchorIndex : anchorIndex + 1, item);
}

function replaceGroup(layout: DockLayout, id: string, transform: (group: DockGroup) => DockGroup): DockLayout {
  let found = false;
  const entries = layout.entries.map((entry): DockEntry => {
    if (found || entry.kind !== "group" || entry.group.id !== id) return entry;
    found = true;
    return { kind: "group", group: transform(entry.group) };
  });
  return found ? { entries } : layout;
}

function insertAt<T>(items: readonly T[], index: number, item: T): T[] {
  return [...items.slice(0, index), item, ...items.slice(index)];
}

function clamp(index: number, length: number): number {
  return Math.max(0, Math.min(length, index));
}
