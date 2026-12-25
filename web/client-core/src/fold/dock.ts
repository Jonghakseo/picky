/** The dock topic: the Host's layout and folder lists, and one summary row per active Pickle. */
import { sectionValue } from "@src/domain/session-projection-reducer";
import { cycleSessionIds } from "@src/gateway/dock-order";
import { DockLayoutSchema, type DockLayout } from "@src/host/dock-layout-policy";
import { DockLayoutSnapshotEventSchema } from "@src/host/dock-layout-protocol";
import { PickleFoldersSnapshotEventSchema } from "@src/host/pickle-folders-protocol";
import type { HostFrame } from "../host/host-client";
import type { ArchivedRow, CronRun, DockEntry, DockRow, DockState, PickleFolders } from "../page/protocol";
import type { RecordStore } from "../stores";
import { shortText } from "../topics/newest";
import { metaOf, type HeldSession, type Sessions } from "./sessions";

const EMPTY_LAYOUT: DockLayout = { entries: [] };
const NO_FOLDERS: PickleFolders = { pinned: [], recent: [], frequent: [] };
const MAX_SUMMARY_CHARS = 300;
/** A row says "3 minutes ago": its time moves in these steps, or every word a Pickle writes would draw the dock again (`gitRefreshBucketSeconds`). */
const UPDATED_STEP_MS = 20_000;
const LAYOUT_COPY = "layout";

export interface DockParts {
  isUnread(sessionId: string): boolean;
  cronRunsOf?(sessionId: string): CronRun[] | undefined;
  /** Its restore is on its way: it is in the dock from the click on, and archived again only when that failed (P22-087). */
  isRestoring?(sessionId: string): boolean;
  /** Its archive is on its way since then: it is in the archive from the click on, and back in the dock only when that failed (P22-080). */
  archivingSince?(sessionId: string): string | undefined;
  /** Where the Host's layout as last seen outlives this process. */
  copies?: RecordStore;
}

interface Kept<T> {
  revision: number;
  seeded: boolean;
  value: T;
}

export class Dock {
  private layout?: Kept<DockLayout>;
  private folders?: Kept<PickleFolders>;
  private live = false;
  private readonly rows = new Map<string, { session: HeldSession; unread: boolean; cronRuns: CronRun[] | undefined; row: DockRow }>();
  private archivedKey = "";
  private archivedVersion = 0;

  /** The user's layout until the Host sends one, and what a Host that lost it gets back (`PickyDockLayoutHostCoordinator.seedCopy`). */
  private copy: DockLayout | undefined;

  constructor(private readonly sessions: Sessions, private readonly parts: DockParts) {
    this.copy = DockLayoutSchema.safeParse(parts.copies?.get(LAYOUT_COPY)).data;
  }

  /** Takes the Host's own dock frames; returns false for any other. */
  receive(frame: HostFrame): boolean {
    if (frame.type === "dockLayoutSnapshot") {
      const parsed = DockLayoutSnapshotEventSchema.safeParse(frame);
      if (parsed.success) {
        this.layout = newer(this.live ? this.layout : undefined, { ...parsed.data, value: parsed.data.layout });
        if (this.layout.seeded) this.keepCopy(this.layout.value);
      }
    } else if (frame.type === "pickleFoldersSnapshot") {
      const parsed = PickleFoldersSnapshotEventSchema.safeParse(frame);
      if (parsed.success) {
        const { pinned, recent, frequent } = parsed.data;
        this.folders = newer(this.live ? this.folders : undefined, { ...parsed.data, value: { pinned, recent, frequent } });
      }
    } else return false;
    return true;
  }

  /** Revisions count from the start on every connection. The lists stay on screen until the new ones arrive. */
  setLive(live: boolean): void {
    if (live === this.live) return;
    this.live = live;
    if (!live) return;
    if (this.layout) this.layout = { ...this.layout, revision: -1 };
    if (this.folders) this.folders = { ...this.folders, revision: -1 };
  }

  /** What the Host does not hold yet and refuses to change until a client hands a copy over. */
  unseeded(): { layout: boolean; folders: boolean } {
    return { layout: this.layout?.seeded === false, folders: this.folders?.seeded === false };
  }

  /** For a Host that holds no layout: the user's own, and every session that one lacks, oldest first. */
  seed(): { layout: DockLayout; appendOrder: string[] } {
    const layout = this.copy ?? EMPTY_LAYOUT;
    const placed = new Set(layout.entries.flatMap((entry) => (entry.kind === "session" ? [entry.id] : entry.group.memberSessionIDs)));
    return { layout, appendOrder: this.known().sort((left, right) => byCreation(left, right) || descending(right.id, left.id)).map(({ id }) => id).filter((id) => !placed.has(id)) };
  }

  /** Active Pickles top to bottom, group members included. */
  order(): string[] {
    return cycleSessionIds(this.shown(), this.activeIds());
  }

  /** With the archived ones. */
  memberCount(groupId: string): number {
    const entry = this.shown().entries.find((candidate) => candidate.kind === "group" && candidate.group.id === groupId);
    return entry?.kind === "group" ? entry.group.memberSessionIDs.length : 0;
  }

  archivedIds(): string[] {
    return this.archived().map(({ id }) => id);
  }

  archivedPage(after: string | undefined, limit: number, query = ""): { rows: ArchivedRow[]; next: string | null } | undefined {
    const wanted = query.trim().toLowerCase();
    const archived = this.archived().filter(({ id }) => wanted === "" || searchText(this.sessions.get(id)!).includes(wanted));
    const start = after === undefined ? 0 : archived.findIndex(({ id }) => id === after) + 1;
    if (after !== undefined && start === 0) return undefined;
    const rows = archived.slice(start, start + limit);
    return { rows, next: start + rows.length < archived.length ? rows.at(-1)!.id : null };
  }

  state(): DockState {
    const active = this.activeIds();
    const rows: Record<string, DockRow> = {};
    for (const sessionId of active) rows[sessionId] = this.row(sessionId);
    for (const sessionId of [...this.rows.keys()]) if (!rows[sessionId]) this.rows.delete(sessionId);
    const archived = this.archived();
    const key = JSON.stringify(archived);
    if (key !== this.archivedKey) {
      this.archivedKey = key;
      this.archivedVersion += 1;
    }
    return {
      entries: dockEntries(this.shown(), active),
      rows,
      canEdit: this.live && this.layout?.seeded === true,
      archived: { count: archived.length, version: this.archivedVersion },
      folders: this.folders?.value ?? NO_FOLDERS,
      canEditFolders: this.live && this.folders?.seeded === true,
    };
  }

  private shown(): DockLayout {
    return (this.layout?.seeded ? undefined : this.copy) ?? this.layout?.value ?? EMPTY_LAYOUT;
  }

  private keepCopy(layout: DockLayout): void {
    if (JSON.stringify(layout) === JSON.stringify(this.copy)) return;
    this.copy = layout;
    this.parts.copies?.set(LAYOUT_COPY, layout);
  }

  private isArchived({ id, archived }: { id: string; archived?: boolean | undefined }): boolean {
    return (archived === true || this.parts.archivingSince?.(id) !== undefined) && this.parts.isRestoring?.(id) !== true;
  }

  private known() {
    return [...this.sessions.entries().values()].flatMap((session) => metaOf(session) ?? []);
  }

  private activeIds(): string[] {
    return this.known().filter((meta) => !this.isArchived(meta)).sort((left, right) => byCreation(left, right) || descending(left.id, right.id)).map(({ id }) => id);
  }

  /** Most recently archived first; then those without a time, newest first. */
  private archived(): ArchivedRow[] {
    return this.known()
      .filter((meta) => this.isArchived(meta))
      .map((meta) => ({ ...meta, archivedAt: meta.archived ? meta.archivedAt : this.parts.archivingSince?.(meta.id) }))
      .sort((left, right) => descending(left.archivedAt ?? "", right.archivedAt ?? "") || -byCreation(left, right) || descending(right.id, left.id))
      .map(({ id, title, titleOrigin, status, cwd, createdAt, archivedAt }) => ({
        id, title, status, createdAt,
        ...(titleOrigin ? { titleOrigin } : {}),
        ...(cwd ? { cwd } : {}),
        ...(archivedAt ? { archivedAt } : {}),
      }));
  }

  private row(sessionId: string): DockRow {
    const session = this.sessions.get(sessionId)!;
    const unread = this.parts.isUnread(sessionId);
    const held = this.rows.get(sessionId);
    const cronRuns = this.parts.cronRunsOf?.(sessionId);
    if (held && held.session === session && held.unread === unread && held.cronRuns === cronRuns) return held.row;
    const row = { ...dockRow(session, unread), ...(cronRuns ? { cronRuns } : {}) };
    this.rows.set(sessionId, { session, unread, cronRuns, row });
    return row;
  }
}

/** What a search for a Pickle looks in (P22-061). */
function searchText(session: HeldSession): string {
  const { title, cwd, status, lastSummary, finalAnswer } = metaOf(session)!;
  const links = (sectionValue(session.state.sections.artifacts) ?? []).flatMap((artifact) => [artifact.title, artifact.url]);
  return [title, cwd, status, lastSummary, finalAnswer, ...links].filter((part) => part !== undefined).join("\n").toLowerCase();
}

function newer<T>(held: Kept<T> | undefined, next: Kept<T>): Kept<T> {
  return held && next.revision < held.revision ? held : { revision: next.revision, seeded: next.seeded, value: next.value };
}

function descending(left: string, right: string): number {
  return left < right ? 1 : left > right ? -1 : 0;
}

/** Oldest first. Of two from the same moment the dock has the later id first, as `sortedForHUD` read from its end; the lists have it last. */
function byCreation(left: { createdAt: string }, right: { createdAt: string }): number {
  return descending(right.createdAt, left.createdAt);
}

/**
 * The layout as it is drawn: archived members keep their stored place but are not drawn, a Pickle listed twice keeps its first
 * place, and one the layout does not know yet goes last. Read top to bottom it is the shared order of `contracts/dock-order/`.
 */
export function dockEntries(layout: DockLayout, activeIds: readonly string[]): DockEntry[] {
  const unplaced = new Set(activeIds);
  const take = (sessionId: string): boolean => unplaced.delete(sessionId);
  const entries = layout.entries.flatMap((entry): DockEntry[] => {
    if (entry.kind === "session") return take(entry.id) ? [{ kind: "session", id: entry.id }] : [];
    const { id, name, colorRaw, isCollapsed, memberSessionIDs } = entry.group;
    return [{ kind: "group", group: { id, name, colorRaw, isCollapsed, memberIds: memberSessionIDs.filter(take) } }];
  });
  return [...entries, ...activeIds.filter(take).map((id): DockEntry => ({ kind: "session", id }))];
}

function dockRow(session: HeldSession, unread: boolean): DockRow {
  const meta = metaOf(session)!;
  const { sections } = session.state;
  const work = meta.asyncWorkSummary;
  const tasks = sectionValue(sections.todo)?.tasks ?? [];
  const nextScheduledAt = (sectionValue(sections.queue)?.scheduled ?? []).map(({ dueAt }) => dueAt).sort((left, right) => Date.parse(left) - Date.parse(right))[0];
  const optional = {
    titleOrigin: meta.titleOrigin,
    cwd: meta.cwd,
    piSessionFilePath: meta.piSessionFilePath,
    lastSummary: meta.lastSummary === undefined ? undefined : shortText(meta.lastSummary, MAX_SUMMARY_CHARS),
    todo: tasks.length > 0 ? { done: tasks.filter(({ status }) => status === "completed").length, total: tasks.length } : undefined,
    nextScheduledAt,
  };
  return {
    id: meta.id,
    title: meta.title,
    status: meta.status,
    createdAt: meta.createdAt,
    updatedAt: steppedTime(meta.updatedAt),
    unread,
    pinned: meta.pinned === true,
    pendingQuestion: isBlockingQuestion(sectionValue(sections.extensionUiRequest)?.method),
    backgroundWork: work !== undefined && (work.activeRootCount > 0 || work.pendingCompletionCount > 0 || work.uncertainExecutionCount > 0 || work.tracking !== "ready"),
    backgroundAttention: work?.attentionCount ?? 0,
    ...(Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)) as Partial<DockRow>),
  };
}

function steppedTime(at: string): string {
  const time = Date.parse(at);
  return Number.isNaN(time) ? at : new Date(Math.floor(time / UPDATED_STEP_MS) * UPDATED_STEP_MS).toISOString();
}

/** `notify`, `setStatus`, and the like are shown and forgotten; these wait for the user. */
function isBlockingQuestion(method: string | undefined): boolean {
  return method === "select" || method === "confirm" || method === "input" || method === "editor" || method === "askUserQuestion";
}
