/**
 * Room list projection (docs/remote-pwa-implementation.md 2.6).
 *
 * Pure on purpose: the list is the phone's whole home screen, and it is built
 * from two independent sources (daemon projections and the HUD overlay) that
 * arrive in any order. Keeping it a function of both makes "what should the
 * list look like right now" directly testable.
 */
import type { PickyAgentSession } from "../protocol.js";
import { MAIN_ROOM_ID } from "../remote/constants.js";
import type { RemoteCronRun, RemoteDockGroup, RemoteFolders, RemoteRoom, RemoteRoomStatus, RemoteTodoProgress } from "../remote/protocol.js";
import type { HubOverlay } from "./hub-link.js";

/** The default only. The shown title is the user's main-agent name (`GatewayCore.mainRoomTitle`). */
export const MAIN_ROOM_TITLE = "Picky";
const PREVIEW_MAX_CHARS = 160;

export interface MainRoomInput {
  /** The user's name for the main agent. Falls back to the product name. */
  title?: string;
  busy: boolean;
  pendingQuestion: boolean;
  /** A "hand this to a Pickle?" decision nobody answered yet. */
  pendingDecision: boolean;
  questionPrompt?: string;
  lastAssistantText?: string;
  updatedAt?: string;
  unread: boolean;
  /** Tasks of the main conversation that still occupy a worker. */
  backgroundTasks: number;
}

export interface RoomListInput {
  sessions: ReadonlyMap<string, PickyAgentSession>;
  overlay?: HubOverlay;
  main: MainRoomInput;
}

export interface RoomListResult {
  rooms: RemoteRoom[];
  groups: RemoteDockGroup[];
  folders: RemoteFolders;
}

function groupIndexOf(overlay: HubOverlay | undefined): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const group of overlay?.groups ?? []) {
    for (const memberId of group.memberIds) {
      index.set(memberId, [...(index.get(memberId) ?? []), group.id]);
    }
  }
  return index;
}

/**
 * Whether a Pickle is archived, for callers that must not wake an archived one. Any evidence of archive wins
 * (the app overlay or the daemon's own flag), so a stale half of the pair cannot hide it. `undefined` means
 * neither source knows the Pickle yet, for example before its first snapshot.
 */
export function pickleArchivedState(
  sessionId: string,
  session: PickyAgentSession | undefined,
  overlay: HubOverlay | undefined,
): boolean | undefined {
  if (overlay?.archivedSessionIds.includes(sessionId) || session?.archived === true) return true;
  if (session || overlay?.activeSessionIds.includes(sessionId)) return false;
  return undefined;
}

export function buildRoomList({ sessions, overlay, main }: RoomListInput): RoomListResult {
  const groupIdsBySession = groupIndexOf(overlay);
  const archived = new Set(overlay?.archivedSessionIds ?? []);
  // The overlay carries the Mac Dock order. Before it arrives there is no dock,
  // so creation order stands in: a Pickle's place never depends on activity.
  const visible = overlay
    ? [...overlay.activeSessionIds, ...overlay.archivedSessionIds]
    : [...sessions.values()].sort(compareCreation).map((session) => session.id);

  const pickleRooms: RemoteRoom[] = [];
  const seen = new Set<string>();
  for (const sessionId of visible) {
    if (seen.has(sessionId)) continue;
    seen.add(sessionId);
    const session = sessions.get(sessionId);
    if (!session) continue;
    const isArchived = overlay ? archived.has(sessionId) : session.archived === true;
    pickleRooms.push(pickleRoom(session, {
      archived: isArchived,
      groupIds: groupIdsBySession.get(sessionId) ?? [],
      // The Mac dock marks only active Pickles; the app sends runs only for those.
      cronRuns: isArchived ? [] : overlay?.cronSchedules?.[sessionId] ?? [],
    }));
  }
  const ordered = orderRooms(pickleRooms);

  return {
    rooms: [mainRoom(main), ...ordered],
    groups: (overlay?.groups ?? []).map((group) => ({ id: group.id, name: group.name, color: group.color })),
    folders: overlay?.folders ?? { pinned: [], recent: [] },
  };
}

/** The room list as phones last received it, one JSON string per part, so the next rebuild can tell what changed. */
export interface PublishedRoomList {
  order: string;
  groups: string;
  folders: string;
  rooms: ReadonlyMap<string, string>;
}

export type RoomListChange =
  /** Nothing a phone shows changed. */
  | { kind: "unchanged" }
  /** Only these rooms' content changed, in list order; ids, order, groups and folders are as before. */
  | { kind: "rooms"; rooms: RemoteRoom[] }
  /** A room came or went, the order moved, or groups or folders changed: phones need the whole list. */
  | { kind: "list" };

/**
 * What a rebuild changed for the phones. The gateway rebuilds the list after every projection frame of
 * every Pickle, a log line included, and the whole list with the archive runs to hundreds of KB, so most
 * rebuilds must send nothing and most of the rest only a room or two.
 */
export function diffRoomList(
  previous: PublishedRoomList | undefined,
  next: RoomListResult,
): { change: RoomListChange; published: PublishedRoomList } {
  const published: PublishedRoomList = {
    order: JSON.stringify(next.rooms.map((room) => room.id)),
    groups: JSON.stringify(next.groups),
    folders: JSON.stringify(next.folders),
    rooms: new Map(next.rooms.map((room) => [room.id, JSON.stringify(room)])),
  };
  if (
    !previous
    || previous.order !== published.order
    || previous.groups !== published.groups
    || previous.folders !== published.folders
  ) {
    return { change: { kind: "list" }, published };
  }
  const changed = next.rooms.filter((room) => previous.rooms.get(room.id) !== published.rooms.get(room.id));
  return { change: changed.length > 0 ? { kind: "rooms", rooms: changed } : { kind: "unchanged" }, published };
}

/**
 * Active rooms keep the dock order they arrived in, so a reply never moves a
 * row. Ungrouped pinned rooms go first; a pinned group member stays in its
 * group, because the phone draws a group where its first member sits. Archived
 * rooms are not live, so they stay newest first.
 */
function orderRooms(rooms: RemoteRoom[]): RemoteRoom[] {
  const active = rooms.filter((room) => !room.archived);
  const hoisted = (room: RemoteRoom) => room.pinned && room.groupIds.length === 0;
  const archived = rooms
    .filter((room) => room.archived)
    .sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));
  return [...active.filter(hoisted), ...active.filter((room) => !hoisted(room)), ...archived];
}

function compareCreation(left: PickyAgentSession, right: PickyAgentSession): number {
  return (left.createdAt ?? "").localeCompare(right.createdAt ?? "") || left.id.localeCompare(right.id);
}

function mainRoom(main: MainRoomInput): RemoteRoom {
  // A pending delegation decision blocks on the user exactly like a question:
  // nothing runs until it is answered. It reuses `pendingQuestion` rather than
  // a new status so the list badge, the push trigger and the badge count all
  // treat it the same way.
  const needsUser = main.pendingQuestion || main.pendingDecision;
  const status: RemoteRoomStatus = needsUser ? "waiting_for_input" : main.busy ? "running" : "idle";
  const preview = truncatePreview(main.questionPrompt ?? main.lastAssistantText);
  return {
    id: MAIN_ROOM_ID,
    kind: "main",
    title: main.title ?? MAIN_ROOM_TITLE,
    status,
    ...(preview ? { preview } : {}),
    ...(main.updatedAt ? { updatedAt: main.updatedAt } : {}),
    unread: main.unread,
    pinned: false,
    archived: false,
    groupIds: [],
    pendingQuestion: needsUser,
    backgroundTasks: main.backgroundTasks,
  };
}

function pickleRoom(
  session: PickyAgentSession,
  overlayState: { archived: boolean; groupIds: string[]; cronRuns: RemoteCronRun[] },
): RemoteRoom {
  const question = session.pendingExtensionUiRequest;
  // `lastSummary` is the daemon's status line ("Agent started", "Steering
  // message sent", "Running bash: ..."), not something a person wrote; a
  // messenger list shows the newest message in the conversation instead.
  const preview = truncatePreview(questionPreview(session) ?? latestMessageText(session));
  return {
    id: session.id,
    kind: "pickle",
    title: session.title,
    status: session.status,
    ...(preview ? { preview } : {}),
    updatedAt: session.updatedAt,
    // The owning daemon decides unread (domain/session-unread.ts) and clears it on archive.
    unread: session.unread === true,
    pinned: session.pinned === true,
    archived: overlayState.archived,
    groupIds: overlayState.groupIds,
    ...(session.cwd ? { cwd: session.cwd } : {}),
    pendingQuestion: question !== undefined && isUserFacingQuestion(question.method),
    backgroundTasks: session.asyncWorkSummary?.activeRootCount ?? 0,
    ...nextScheduledMessage(session, overlayState.archived),
    ...todoProgress(session),
    ...(overlayState.cronRuns.length > 0
      ? { cronRuns: [...overlayState.cronRuns].sort((left, right) => left.nextRunAt.localeCompare(right.nextRunAt)) }
      : {}),
  };
}

/** Plan progress for the row's ring: finished and total items. A Pickle without a plan has none. */
function todoProgress(session: PickyAgentSession): { todo?: RemoteTodoProgress } {
  const tasks = session.todoState?.tasks ?? [];
  if (tasks.length === 0) return {};
  return { todo: { done: tasks.filter((task) => task.status === "completed").length, total: tasks.length } };
}

/** The phone decides what is still upcoming against its own clock; the list only carries the earliest. */
function nextScheduledMessage(session: PickyAgentSession, archived: boolean): { nextScheduledMessageAt?: string } {
  if (archived) return {};
  const earliest = (session.scheduledMessages ?? [])
    .map((message) => message.dueAt)
    .sort((left, right) => Date.parse(left) - Date.parse(right))[0];
  return earliest ? { nextScheduledMessageAt: earliest } : {};
}

/** Methods that actually block on the user; `notify`/`setStatus` do not. */
function isUserFacingQuestion(method: string): boolean {
  return method === "select" || method === "confirm" || method === "input" || method === "editor" || method === "askUserQuestion";
}

function questionPreview(session: PickyAgentSession): string | undefined {
  const request = session.pendingExtensionUiRequest;
  if (!request || !isUserFacingQuestion(request.method)) return undefined;
  return request.prompt ?? request.title ?? request.description;
}

/**
 * The newest thing said in the conversation: the agent's reply, or the user's
 * own message while the agent has not answered it yet. Without a journal
 * (a summary-only projection) the final answer stands in.
 */
function latestMessageText(session: PickyAgentSession): string | undefined {
  const messages = session.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if ((message.kind === "agent_text" || message.kind === "user_text") && message.text?.trim()) return message.text;
  }
  return session.finalAnswer;
}

/** Markdown as it reads: link and image text, no emphasis, code ticks, headings or quote and list markers. */
export function plainPreviewText(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~)(.+?)\1/g, "$2")
    .replace(/`+([^`]+)`+/g, "$1")
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/gm, "");
}

export function truncatePreview(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const collapsed = plainPreviewText(text).replace(/\s+/g, " ").trim();
  if (!collapsed) return undefined;
  return collapsed.length > PREVIEW_MAX_CHARS ? `${collapsed.slice(0, PREVIEW_MAX_CHARS - 1)}…` : collapsed;
}
