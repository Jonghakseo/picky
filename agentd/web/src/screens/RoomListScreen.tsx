/**
 * Room list: the Picky room pinned on top, then Pickles in Mac Dock order with
 * dock groups as collapsible sections, and the archive at the bottom. Rows never
 * move because a Pickle replied; only the dock order places them. Ported from the reviewed prototype
 * (docs/prototypes/picky-remote-pwa/room-list.html).
 */
import { roomPreviewText } from "../room/policy/presentation-copy";
import { useComputed, useSignal } from "@preact/signals";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";
import { MAIN_ROOM_ID } from "../../../src/remote/constants";
import type { RemoteDockGroup, RemoteRoom, RemoteTodoProgress } from "../../../src/remote/protocol";
import { groupRunningCount, groupUnreadCount } from "../../../src/remote/status-presentation";
import { formatRoomTime, type RoomTimeLabels } from "../app/format";
import { t } from "../app/i18n";
import { navigate } from "../app/navigation";
import type { PlatformFacts } from "../app/platform";
import { nextSchedule, nextScheduleText } from "../app/schedule-marks";
import { buildRoomSections } from "../app/room-sections";
import { filterRooms, isFiltering, needsAnswerCount, searchTerms, type RoomFilter } from "../app/room-filter";
import type { AppStore } from "../app/store";
import {
  ArchiveIcon,
  BellSlashIcon,
  ChevronRightIcon,
  ClearFieldIcon,
  GearIcon,
  MacOfflineIcon,
  PickleGlyph,
  PickyMark,
  PlusIcon,
  SearchIcon,
  StatusGlyph,
  TrayInIcon,
  statusClass,
  statusLabelKey,
} from "../ui/icons";
import { InboxAddSheet, NewPickleSheet } from "./lazy-screens";
import type { CaptureKit } from "../room/composer/capture-kit";
import { PushPromptCard } from "./PushPromptCard";
import { AlarmStrip } from "./AlarmStrip";
import { LAZY_FAILURE_NOTICE_MS, lazyFailureIsNewBuild, lazyLoadFailure } from "../ui/lazy";
import { memo } from "../ui/memo";
import { groupClass } from "../ui/group-color";

export function RoomListScreen({
  store,
  platform,
  onShowInstallGuide,
  selectedRoomId,
  sidebar = false,
  openNewPickle = false,
  openInbox = false,
  captureKit,
}: {
  store: AppStore;
  platform: PlatformFacts;
  /** The notification card's way to the Home Screen guide, where push needs the Home Screen app. */
  onShowInstallGuide: () => void;
  selectedRoomId?: string;
  /** Rendered as the wide layout's list column next to another page. */
  sidebar?: boolean;
  /** `/?new=pickle`, the Home Screen shortcut: the New Pickle sheet opens over the list. */
  openNewPickle?: boolean;
  /** `/?new=inbox`, the Home Screen shortcut and the share screen's Inbox: the quick capture sheet opens over the list. */
  openInbox?: boolean;
  /**
   * The composer's pieces the quick capture sheet uses (room/composer/capture-kit.ts), passed from the app shell: imported here,
   * a module the share screen's chunk also imports, they would leave the first load's entry file for worse-compressing chunks.
   * Without it the sheet is not offered.
   */
  captureKit?: CaptureKit;
}): JSX.Element {
  const archiveOpen = useSignal(false);
  const sheetOpen = useSignal(false);
  // The New Pickle sheet's code did not arrive (ui/lazy.tsx): the sheet closed itself, and the list says why for a moment.
  const [sheetFailed, setSheetFailed] = useState(false);
  // Taking the signal is its own effect: clearing it redraws this list, and a timer in the same effect would be cleared too.
  const failure = lazyLoadFailure.value;
  useEffect(() => {
    if (failure?.place !== "list") return;
    lazyLoadFailure.value = undefined;
    // The sheet's code arrived after all (the next tap): the line goes at once.
    setSheetFailed(!failure.recovered);
  }, [failure]);
  useEffect(() => {
    if (!sheetFailed) return;
    const timer = setTimeout(() => setSheetFailed(false), LAZY_FAILURE_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [sheetFailed]);
  // Quick capture (screens/InboxAddSheet.tsx), offered only by a gateway that takes `inbox.add`. What the share screen
  // handed over is taken once, when the sheet opens, and kept for that sheet.
  const captureOpen = useSignal(false);
  const capturePrefill = useRef<AppStore["pendingCapture"]>(undefined);
  const openCapture = (): void => {
    capturePrefill.current = takeCapture(store);
    captureOpen.value = true;
  };
  useEffect(() => {
    if (!openNewPickle && !openInbox) return;
    // The list's own address first, so a reload or the back after closing the sheet does not open it again.
    navigate({ name: "rooms" }, { replace: true });
    if (openNewPickle) sheetOpen.value = true;
    else openCapture();
  }, [openNewPickle, openInbox]);
  const canCapture = captureKit !== undefined && store.features.value.has("inbox.add");
  const captured = store.captureNotice.value;
  useEffect(() => {
    if (!captured) return;
    const timer = setTimeout(() => (store.captureNotice.value = undefined), CAPTURED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [captured]);
  // Relative times ("3분 전") go stale while the list sits open; one tick a minute keeps them honest.
  const now = useSignal(new Date());
  useEffect(() => {
    const timer = setInterval(() => (now.value = new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const visible = useComputed(() => keepMainFirst(store.rooms.value));
  const all = visible.value;
  const filter = store.roomFilter.value;
  // A Korean or Japanese word still being composed is left out of the search until it is settled (app/room-filter.ts).
  const [composing, setComposing] = useState(false);
  const terms = searchTerms(filter.query, composing);
  const filtering = isFiltering(filter, terms);
  const found = filterRooms(all, filter, terms);
  const waitingCount = needsAnswerCount(all);
  const rooms = filtering ? found.active : all.filter((room) => !room.archived);
  const archived = all.filter((room) => room.archived);
  const pickles = all.filter((room) => room.id !== MAIN_ROOM_ID && !room.archived);
  const sections = buildRoomSections(rooms, store.groups.value);
  // Results inside a folded group show anyway; folding it stays as it was for when the search is cleared.
  const collapsed = filtering ? NONE_COLLAPSED : store.collapsedGroups.value;
  const setFilter = (change: Partial<RoomFilter>): void => {
    store.roomFilter.value = { ...store.roomFilter.value, ...change };
  };
  // Rows are memoized, so the labels they share have to keep their identity between renders.
  const times = useMemo(() => roomTimeLabels(), []);
  const rowProps = { now: now.value, locale: store.locale, times, muted: store.mutedRooms.value };

  return (
    <div class="app-shell">
      <div class="app-topbar app-side-inset">
        {/* Beside an open room the list is a sidebar: the room's title is the page's h1. */}
        {!sidebar ? (
          <h1 class="app-topbar-title">{t("messages.title")}</h1>
        ) : (
          <h2 class="app-topbar-title">{t("messages.title")}</h2>
        )}
        <button class="icon-button" type="button" aria-label={t("remote.settings.title")} onClick={() => navigate({ name: "settings" })}>
          <GearIcon size={17} />
        </button>
        {canCapture && (
          <button class="icon-button capture-open" type="button" aria-label={t("remote.capture.open")} title={t("remote.capture.open")} onClick={openCapture}>
            <TrayInIcon size={17} />
          </button>
        )}
        <button class="list-new" type="button" onClick={() => (sheetOpen.value = true)}>
          <PlusIcon size={12} />
          <span>{t("remote.roomList.newPickle")}</span>
        </button>
      </div>

      <div class="app-scroll app-side-inset">
        {/* Only while the gateway answers: with the socket down the connection banner says what is known. */}
        {store.connection.value === "open" && !store.mac.value.connected && <MacOfflineBanner />}
        {sheetFailed && (
          <div class="notice error" role="alert">
            <span class="notice-text">{t(lazyFailureIsNewBuild() ? "remote.lazy.sheetUpdated" : "remote.lazy.sheetFailed")}</span>
          </div>
        )}
        {captured && (
          <div class="notice info" role="status">
            <span class="notice-text">{captured}</span>
          </div>
        )}
        <AlarmStrip store={store} />
        <PushPromptCard store={store} platform={platform} onShowInstallGuide={onShowInstallGuide} />

        {store.roomsLoaded.value && all.some((room) => room.id !== MAIN_ROOM_ID) && (
          <RoomSearch
            filter={filter}
            waitingCount={waitingCount}
            onQuery={(query) => setFilter({ query })}
            onComposing={setComposing}
            onToggleNeedsAnswer={() => setFilter({ needsAnswer: !filter.needsAnswer })}
          />
        )}

        <div class="list-rows">
          {sections.map((entry) =>
            entry.kind === "room" ? (
              <RoomRow key={entry.room.id} room={entry.room} selected={entry.room.id === selectedRoomId} {...rowProps} />
            ) : (
              <GroupSection
                key={entry.group.id}
                group={entry.group}
                rooms={entry.rooms}
                collapsed={collapsed.has(entry.group.id)}
                onToggle={filtering ? undefined : () => store.toggleGroupCollapsed(entry.group.id)}
                selectedRoomId={selectedRoomId}
                rowProps={rowProps}
              />
            ),
          )}

          {filtering && rooms.length === 0 && found.archived.length === 0 && (
            <div class="list-empty" role="status">
              <span class="list-empty-title">
                {terms.length > 0 ? t("remote.roomList.search.empty") : t("remote.roomList.needsAnswer.empty")}
              </span>
            </div>
          )}

          {/* Archived results follow the active ones, each marked; the archive's own section waits for the search to end. */}
          {filtering &&
            found.archived.map((room) => (
              <RoomRow key={room.id} room={room} selected={room.id === selectedRoomId} archivedMark {...rowProps} />
            ))}

          {!filtering && store.roomsLoaded.value && pickles.length === 0 && (
            <div class="list-empty">
              <span class="list-empty-title">{t("remote.roomList.empty.title")}</span>
              <button class="list-new" type="button" onClick={() => (sheetOpen.value = true)}>
                <PlusIcon size={12} />
                <span>{t("remote.roomList.newPickle")}</span>
              </button>
            </div>
          )}

          {!filtering && archived.length > 0 && (
            <>
              <button class="archived-row" type="button" onClick={() => (archiveOpen.value = !archiveOpen.value)} aria-expanded={archiveOpen.value}>
                <span class="archived-icon">
                  <ArchiveIcon size={15} />
                </span>
                <span class="archived-label">{t("hud.archivedList.title")}</span>
                <span class="archived-count">{archived.length}</span>
                <span class="archived-chevron" style={archiveOpen.value ? "transform:rotate(90deg)" : undefined}>
                  <ChevronRightIcon size={13} />
                </span>
              </button>
              {archiveOpen.value &&
                archived.map((room) => (
                  <RoomRow key={room.id} room={room} selected={room.id === selectedRoomId} {...rowProps} />
                ))}
            </>
          )}
        </div>
      </div>

      {captureOpen.value && canCapture && captureKit && (
        <InboxAddSheet
          store={store}
          prefill={capturePrefill.current}
          kit={captureKit}
          onClose={() => (captureOpen.value = false)}
          onLoadFailed={() => (captureOpen.value = false)}
        />
      )}
      {sheetOpen.value && <NewPickleSheet store={store} onClose={() => (sheetOpen.value = false)} onLoadFailed={() => (sheetOpen.value = false)} />}
    </div>
  );
}

/** `muted`: the rooms whose pushes this device turned off; one set for every row, so an unchanged row keeps its props. */
type RowProps = { now: Date; locale: "ko" | "en"; times: RoomTimeLabels; muted: ReadonlySet<string> };

/**
 * One thin header for both states: chevron, group color swatch, name and member count.
 * Collapsing only hides the rows, so a collapsed header keeps what the rows would have
 * shown, as the Mac's does (`PickyHUDDockListViews.swift`): a dot while any member is
 * unread or still waits on the user (input, blocked, failed), and a running mark with
 * the number of members at work.
 */
function GroupSection({
  group,
  rooms,
  collapsed,
  onToggle,
  selectedRoomId,
  rowProps,
}: {
  group: RemoteDockGroup;
  rooms: RemoteRoom[];
  collapsed: boolean;
  /** Missing while the list is searched or filtered: every group shows its matches open, and folding waits for the end. */
  onToggle: (() => void) | undefined;
  selectedRoomId?: string;
  rowProps: RowProps;
}): JSX.Element {
  const attention = groupUnreadCount(rooms);
  const running = groupRunningCount(rooms);
  const membersId = `group-members-${group.id}`;
  return (
    <div class={`group-section ${groupClass(group.color)}`}>
      <button
        class="group-header"
        type="button"
        aria-expanded={!collapsed}
        aria-controls={membersId}
        aria-label={
          (rooms.length === 1
            ? t("remote.roomList.group.label.one", group.name, rooms.length)
            : t("remote.roomList.group.label.other", group.name, rooms.length)) +
          (attention > 0 ? `, ${t("dock.unread")}` : "") +
          (collapsed && running > 0 ? `, ${t("group.folder.accessibility.running", running)}` : "")
        }
        disabled={onToggle === undefined}
        onClick={onToggle}
      >
        <span class="group-chevron" style={collapsed ? undefined : "transform:rotate(90deg)"}>
          <ChevronRightIcon size={12} />
        </span>
        <span class="group-swatch" aria-hidden="true" />
        <span class="group-name">{group.name}</span>
        <span class="group-count">{rooms.length}</span>
        {collapsed && running > 0 && <GroupRunningMark count={running} />}
        {collapsed && attention > 0 && <span class="group-unread" aria-hidden="true" />}
      </button>
      {!collapsed && (
        <div class="group-members" id={membersId}>
          {rooms.map((room) => (
            <RoomRow key={room.id} room={room} selected={room.id === selectedRoomId} {...rowProps} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The running Pickle's ring: the glyph alone for one member, the number for two or more, "9+" past nine
 * (`PickyHUDDockGroupRunningBadgeLayout.label`).
 */
function GroupRunningMark({ count }: { count: number }): JSX.Element {
  return (
    <span class="group-running" aria-hidden="true">
      {count < 2 ? <PickleGlyph class="group-running-glyph" /> : <span class="group-running-count">{count > 9 ? "9+" : count}</span>}
    </span>
  );
}

export function roomTimeLabels(): RoomTimeLabels {
  return {
    justNow: t("remote.time.justNow"),
    minutes: (count) => t("remote.time.minutesAgo", count),
    hours: (count) => t("remote.time.hoursAgo", count),
    yesterday: t("remote.time.yesterday"),
  };
}

function MacOfflineBanner(): JSX.Element {
  return (
    <div class="notice warning" role="status">
      <span class="notice-icon">
        <MacOfflineIcon size={14} />
      </span>
      <span class="notice-text">
        <span class="notice-title">{t("remote.mac.offline.title")}</span>
        <span class="notice-body">{t("remote.mac.offline.body")}</span>
      </span>
    </div>
  );
}

/**
 * Memoized: an update to one room redraws that row only. The open archive lists hundreds of rows,
 * and the list changes whenever any Pickle's status or latest message does.
 */
const RoomRow = memo(function RoomRow({
  room,
  now,
  locale,
  times,
  muted,
  selected,
  archivedMark = false,
}: RowProps & { room: RemoteRoom; selected: boolean; archivedMark?: boolean }): JSX.Element {
  const isMain = room.id === MAIN_ROOM_ID;
  const classes = ["room-row", statusClass(room.status)];
  if (selected) classes.push("is-selected");
  // `pinned` only means a Pi handoff pinned the session, which the Mac dock never marks; it still sorts first
  // (gateway/rooms.ts). Only the Picky room, pinned on top by this list, carries the mark.
  if (isMain) classes.push("pinned");
  if (room.unread) classes.push("unread");
  const schedule = nextSchedule(room, now.getTime());
  const scheduleText = schedule ? nextScheduleText(schedule, now.getTime(), locale) : null;

  return (
    <a
      class={classes.join(" ")}
      href={`/room/${encodeURIComponent(room.id)}`}
      data-room-id={room.id}
      aria-current={selected ? "page" : undefined}
      onClick={(event) => {
        event.preventDefault();
        navigate({ name: "room", roomId: room.id });
      }}
    >
      <RoomAvatar room={room} scheduled={schedule !== null} />
      <span class="row-main">
        <span class="row-top">
          <span class="row-title">{room.title}</span>
          {isMain && (
            <>
              <svg class="row-pin" width="10" height="10" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <path d="M9.6 1.6l4.8 4.8-1.4 1.4-1-.2-3 3 .3 2.1-1.2 1.2-3-3-3 3-.8-.8 3-3-3-3L2.5 5.9l2.1.3 3-3-.2-1z" />
              </svg>
              <span class="sr-only">{t("remote.roomList.pinned")}</span>
            </>
          )}
          {archivedMark && (
            <span class="row-archived">
              <ArchiveIcon size={11} />
              <span>{t("remote.roomList.archived")}</span>
            </span>
          )}
          {muted.has(room.id) && (
            <span class="row-muted">
              <BellSlashIcon size={11} />
              <span class="sr-only">{t("remote.roomList.muted")}</span>
            </span>
          )}
          <span class="row-time">{formatRoomTime(room.updatedAt, now, locale, times)}</span>
        </span>
        <span class="row-bottom">
          {room.status === "idle" ? null : (
            // An idle Picky room has nothing to report; "queued" or "done" would both mislead.
            <span class="row-status">
              <StatusGlyph status={room.status} />
              <span>{t(statusLabelKey(room.status))}</span>
            </span>
          )}
          {scheduleText && (
            <span class="row-schedule">
              <ScheduleClockMark />
              <span>{scheduleText}</span>
            </span>
          )}
          {roomPreviewText(room) && <span class="row-summary">{roomPreviewText(room)}</span>}
        </span>
      </span>
    </a>
  );
});

/**
 * The row's tile. The Picky room shows Picky's face in Action Blue, as the Mac draws Picky (the minimized dock,
 * the reply bubble beside the pointer): no running or plan ring, which the Mac keeps for Pickles, and the unread
 * dot. A Pickle room shows the Pickle glyph in its status color with the dock's rings.
 */
export function RoomAvatar({ room, scheduled }: { room: RemoteRoom; scheduled: boolean }): JSX.Element {
  const isMain = room.id === MAIN_ROOM_ID;
  const todo = !isMain && room.todo && room.todo.total > 0 ? room.todo : undefined;
  return (
    <span class={`avatar${isMain ? " picky" : ""}${room.status === "running" && !isMain ? " is-running" : ""}${todo ? " has-todo" : ""}`}>
      {/* A plan's progress ring replaces the running ring, as on the Mac dock glyph. */}
      {room.status === "running" && !isMain && !todo && <span class="avatar-ring" />}
      {todo && <TodoRing todo={todo} />}
      {isMain ? <PickyMark class="avatar-glyph" /> : <PickleGlyph class="avatar-glyph" />}
      {room.unread && (
        <>
          <span class="avatar-unread" />
          <span class="sr-only">{t("dock.unread")}</span>
        </>
      )}
      {scheduled && (
        // Diagonal to the unread dot, like the Mac dock's clock badge.
        <span class="avatar-schedule" aria-hidden="true">
          <ScheduleClockMark />
        </span>
      )}
    </span>
  );
}

/**
 * The plan's progress around the glyph: a faint track, an arc for the finished share, green once every item is
 * done (`PickyHUDDockRowGlyph.todoRing`). The count is spoken, since the ring is only a picture.
 */
function TodoRing({ todo }: { todo: RemoteTodoProgress }): JSX.Element {
  const complete = todo.done >= todo.total;
  const fraction = Math.min(1, Math.max(0, todo.done / todo.total));
  return (
    <>
      <svg class={`avatar-todo${complete ? " is-complete" : ""}`} viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
        <circle class="avatar-todo-track" cx="12" cy="12" r="11.3" />
        {fraction > 0 && <circle class="avatar-todo-arc" cx="12" cy="12" r="11.3" pathLength="100" stroke-dasharray={`${fraction * 100} 100`} />}
      </svg>
      <span class="sr-only">{t("hud.toolHistory.todoProgress", todo.done, todo.total)}</span>
    </>
  );
}

/** Clock face in the dock badge's grammar: a thin ring and two hands at three o'clock. */
function ScheduleClockMark(): JSX.Element {
  return (
    <svg class="schedule-mark" viewBox="0 0 10 10" fill="none" stroke="currentColor" aria-hidden="true" focusable="false">
      <circle cx="5" cy="5" r="4.4" stroke-width="1.1" />
      <path d="M5 5V2.4M5 5h1.9" stroke-width="1.1" stroke-linecap="round" />
    </svg>
  );
}

const NONE_COLLAPSED: ReadonlySet<string> = new Set();

/** How long "Added to your inbox" stays above the list. */
const CAPTURED_NOTICE_MS = 5_000;

/** The share screen's prefill goes to the first sheet that opens, once. */
function takeCapture(store: AppStore): AppStore["pendingCapture"] {
  const prefill = store.pendingCapture;
  store.pendingCapture = undefined;
  return prefill;
}

/**
 * Search over the list the phone holds, and the chip that keeps only rooms waiting for an answer. Both hide rows and never
 * move one (app/room-filter.ts). The chip is there only while a room waits, or while it is on.
 */
function RoomSearch({
  filter,
  waitingCount,
  onQuery,
  onComposing,
  onToggleNeedsAnswer,
}: {
  filter: RoomFilter;
  waitingCount: number;
  onQuery: (query: string) => void;
  onComposing: (composing: boolean) => void;
  onToggleNeedsAnswer: () => void;
}): JSX.Element {
  const field = useRef<HTMLInputElement | null>(null);
  return (
    <div class="list-search" role="search">
      <div class="list-search-field">
        <SearchIcon size={14} class="list-search-icon" />
        <input
          ref={field}
          class="list-search-input"
          type="search"
          value={filter.query}
          placeholder={t("remote.roomList.search.placeholder")}
          aria-label={t("remote.roomList.search.label")}
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          spellcheck={false}
          onInput={(event) => onQuery(event.currentTarget.value)}
          onCompositionStart={() => onComposing(true)}
          onCompositionEnd={(event) => {
            onComposing(false);
            onQuery(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !event.isComposing && filter.query.length > 0) {
              event.preventDefault();
              onQuery("");
            }
          }}
        />
        {filter.query.length > 0 && (
          <button
            class="list-search-clear"
            type="button"
            aria-label={t("hub.meetings.search.clear")}
            onClick={() => {
              onComposing(false);
              onQuery("");
              field.current?.focus();
            }}
          >
            <ClearFieldIcon size={15} />
          </button>
        )}
      </div>
      {(waitingCount > 0 || filter.needsAnswer) && (
        <button class="list-chip" type="button" aria-pressed={filter.needsAnswer} onClick={onToggleNeedsAnswer}>
          <span>{t("remote.roomList.needsAnswer")}</span>
          <span class="list-chip-count">{waitingCount}</span>
        </button>
      )}
    </div>
  );
}

/** The gateway owns the dock order; the phone only guarantees the Picky room stays on top. */
function keepMainFirst(rooms: readonly RemoteRoom[]): RemoteRoom[] {
  const main = rooms.filter((room) => room.id === MAIN_ROOM_ID);
  return [...main, ...rooms.filter((room) => room.id !== MAIN_ROOM_ID)];
}
