/**
 * The dock: one shell that grows toward the screen's interior over a box it never leaves, so icons, card and window stay put
 * (Picky/HUD/Dock/PickyHUDDockRailView.swift, PickyHUDDockChrome.swift, PickyHUDHorizontalDockChrome.swift). Vertical, the
 * shell uncovers the label lane; horizontal, it opens a name row beside the icons.
 */
import type { JSX, RefObject } from "preact";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { DockGroup } from "../../../client-core/src/page/protocol";
import { t } from "@ui/i18n";
import { PickyMark, PlusIcon } from "@ui/icons";
import { ArchiveBox, ChevronLeft, ChevronUp } from "@ui/room/icons";
import { useHover } from "../page/hover";
import { DOCK, DOCK_SIZE_PRESETS, DOCK_TIMING, hudTokens, orientationOf, type DockSizePreset } from "../tokens";
import { draggedLayout, useDockDrag } from "./drag";
import { NotchShape } from "./glyphs";
import { ExpansionState, presetAfterDrag, previewTarget, scrollFades, type PreviewTarget } from "./interaction";
import { entryId, groupWithId, horizontalNotchLength, listLength, notchShoulder, projectDock, railLayout, railSize, scrollTargetId, shortcutSessionIds, visibleMemberIds, withPlaceholders, type DockEntry, type DockProjection } from "./layout";
import type { Anchor, DockActions, DockModel } from "./model";
import { scrollAxisTo, slideFrom } from "./motion";
import { AlarmButtons, AlarmGlyph, AlarmRow, MailDismiss, MailGlyph, MailRow, MeetingButtons, MeetingGlyph, meetingLabel, MeetingRow, MeetingWords, type NoticeActions } from "./Notices";
import { AddButton, EmptyGroupRow, GroupHeader, PickleRow, WorktreeRow, accentStyle } from "./Rows";
import { groupColorName, groupName, pickleName, statusText } from "./text";

export interface RailProps {
  model: DockModel;
  actions: DockActions & NoticeActions;
  /** A menu or popover opened from the dock is up, or something else keeps it open. */
  held: boolean;
  /** The pointer is on something beside the dock: an open dock stays open for it, a resting one does not open. */
  stays?: boolean;
  /** The New popover's group while it is open: null for the dock's own `+`. */
  addingTo: string | null | undefined;
  /** Drawings only: the shell open without its motion, and a notice drawn as if pointed at. */
  still?: { expanded?: boolean; hovers?: "mail" };
}

export function Rail({ model, actions, held, stays = false, addingTo, still }: RailProps): JSX.Element {
  const { side, metrics, openId } = model;
  const vertical = orientationOf(side) === "vertical";
  const root = useRef<HTMLDivElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [resizing, setResizing] = useState(false);
  const [handleDragging, setHandleDragging] = useState(false);
  const [tabHovered, setTabHovered] = useState(false);
  const [lastTarget, setLastTarget] = useState<PreviewTarget | undefined>(undefined);
  const hovered = useHover(shell);

  const ids = Object.keys(model.rows);
  const persisted = projectDock(model.layout, ids);
  const dragging = useDockDrag(root, list, model, actions, persisted);
  const { drag } = dragging;
  const making = model.worktrees ?? [];
  // A drag speaks of places the Host knows; what is being made is not one of them.
  const projection = drag ? projectDock(draggedLayout(model.layout, drag), ids) : making.length > 0 ? projectDock(withPlaceholders(model.layout, making), [...ids, ...making.map(({ id }) => id)]) : persisted;
  const notices = { alarm: model.alarm !== undefined, mail: model.mail !== undefined, meeting: model.meeting?.needsDetailLine ? "tall" as const : model.meeting !== undefined };
  // A drag over a collapsed group takes a row out of the list; the shell does not shrink for that.
  const minimum = drag?.kind === "session" ? listLength(persisted, orientationOf(side), metrics) : 0;
  const { railLength, viewportLength, needsScroll } = railLayout(projection, side, metrics, model.available, notices, minimum);
  const size = railSize(side, metrics, railLength);

  const hasPreview = vertical || lastTarget !== undefined || openId !== undefined || notices.alarm || notices.mail || model.meeting !== undefined;
  const holds = (vertical && model.pinned) || (!vertical && (notices.alarm || notices.mail)) || openId !== undefined || model.showsNumbers || held || addingTo !== undefined || handleDragging || drag !== undefined || tabHovered || resizing;
  const wasExpanded = useRef(false);
  const expansion = useExpansion(hovered && hasPreview, (holds || (stays && wasExpanded.current)) && hasPreview);
  wasExpanded.current = expansion;
  const expanded = still?.expanded ?? expansion;
  useEffect(() => { if (!expanded) setLastTarget(undefined); }, [expanded]);

  // The name row keeps the last cell while the pointer crosses into it, and a drag does not hand it over.
  useLayoutEffect(() => {
    const node = root.current;
    if (!node || vertical) return;
    const entered = (event: Event): void => {
      const target = targetOf(event.target as HTMLElement);
      if (target && !drag) setLastTarget(target);
    };
    node.addEventListener("hudenter", entered, true);
    return () => node.removeEventListener("hudenter", entered, true);
  }, [vertical, drag === undefined]);

  useLayoutEffect(() => { if (still?.hovers) root.current?.querySelector(`[data-notice="${still.hovers}"]`)?.setAttribute("data-hover", ""); }, []);
  useSlides(root, projection, drag);
  useReveal(list, vertical, openId, projection, needsScroll);
  const graced = useGrace(hovered, DOCK_TIMING.resizeTabGraceMs);
  const tabVisible = expanded && (hovered || tabHovered || graced || resizing);

  const listNode = <List {...{ model, actions, projection, drag, needsScroll, viewportLength, vertical, expanded, addingTo }} listRef={list} />;
  const classes = ["dock", `side-${side}`, `size-${metrics.preset}`, vertical ? "is-vertical" : "is-horizontal", expanded && "is-expanded", drag && "is-dragging", still && "is-still"].filter(Boolean).join(" ");
  const floatingRow = drag?.kind === "session" ? model.rows[drag.id] : undefined;
  return (
    <div
      ref={root} class={classes} role="region" aria-label={t("dock.handle.accessibility")}
      style={{ width: `${size.width}px`, height: `${size.height}px` }}
      onPointerDown={dragging.onPointerDown} onPointerMove={dragging.onPointerMove} onPointerUp={dragging.onPointerUp} onPointerCancel={dragging.onPointerUp}
      // Pointing at the dock never takes the keyboard from where it is.
      onMouseDown={(event) => event.preventDefault()}
      onContextMenu={(event) => {
        const node = (event.target as Element).closest<HTMLElement>("[data-row], [data-group]");
        if (!node) return;
        event.preventDefault();
        dragging.cancel();
        const at = { x: event.clientX, y: event.clientY };
        if (node.dataset.row !== undefined) actions.openRowMenu(node.dataset.row, at);
        else actions.openGroupMenu(node.dataset.group!, at);
      }}
    >
      <div ref={shell} class="dock-shell" data-chrome={DOCK.outerCornerRadius}>
        <div class="dock-surface" />
        <div class="dock-clip">
          {vertical ? null : (
            <div class="dock-name-row" aria-hidden={!expanded}>
              <NameRow target={previewTarget({ hovered, alarm: notices.alarm, mail: notices.mail, openId, last: lastTarget })} model={model} actions={actions} />
            </div>
          )}
          <div class="dock-body">
            {vertical ? <VerticalNotices model={model} actions={actions} expanded={expanded} /> : (
              <>
                <span class="dock-handle-space" />
                <HorizontalNotices model={model} actions={actions} />
              </>
            )}
            {listNode}
            <span class="dock-separator" />
            <div class="dock-utilities">
              {projection.items.length > 0 ? <NewButton onOpen={(anchor) => actions.openNew(anchor)} open={addingTo === null} /> : null}
              <button type="button" class="dock-utility is-archive" data-control data-target="archive" title={t("hud.archivedList.title")} aria-label={t("hud.archivedList.title")} onClick={(event) => actions.openArchive(event.currentTarget.getBoundingClientRect())}>
                <span class="dock-lane-icon"><ArchiveBox size={vertical ? 14 : 13} /></span>
                {vertical ? <span class="dock-lane-label">{t("hud.archivedList.title")}</span> : null}
              </button>
            </div>
            {vertical ? null : <span class="dock-notch-space" />}
          </div>
          {vertical && expanded ? <PinRibbon pinned={model.pinned} onToggle={() => actions.setPinned(!model.pinned)} /> : null}
          <MinimizeNotch vertical={vertical} cell={metrics.horizontalCellSide} onMinimize={() => actions.minimize()} />
        </div>
        <Handle onDrag={(delta, ended) => { setHandleDragging(!ended); actions.dragDock(delta, ended); }} onToggle={() => actions.toggleOrientation()} />
      </div>
      <ResizeTab visible={tabVisible} preset={metrics.preset} side={side} onHover={setTabHovered} onDragging={setResizing} onPreset={(preset) => actions.setPreset(preset)} />
      {drag?.kind === "session" && floatingRow ? (
        <div ref={dragging.floating} class="dock-floating" style={{ left: `${drag.center.x}px`, top: `${drag.center.y}px`, width: `${vertical ? size.width : metrics.horizontalCellSide}px` }}>
          <div class={`dock-floating-row${drag.armed ? " is-leaving" : ""}`}><PickleRow row={floatingRow} model={{ ...model, showsNumbers: false }} actions={actions} number={undefined} expanded floating /></div>
          {drag.armed ? <span class="dock-leave-badge">{t("dock.drag.archive.label")}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

function targetOf(node: HTMLElement): PreviewTarget | undefined {
  const { row, group, addSlot, emptyGroup, target } = node.dataset;
  if (row !== undefined) return { kind: "session", id: row };
  if (group !== undefined) return { kind: "group", id: group };
  if (emptyGroup !== undefined) return { kind: "group", id: emptyGroup };
  if (addSlot !== undefined) return { kind: "groupAdd", id: addSlot };
  return target === "newPickle" || target === "archive" || target === "alarm" || target === "mail" || target === "meeting" ? { kind: target } : undefined;
}

/* State ---------------------------------------------------------------------------------------------------------------------- */

function useExpansion(inside: boolean, held: boolean): boolean {
  const state = useRef(new ExpansionState());
  const [expanded, setExpanded] = useState(held);
  useLayoutEffect(() => {
    const { current } = state;
    current.update(inside, held, performance.now());
    setExpanded(current.isExpanded);
    if (current.deadline === undefined) return;
    const { deadline } = current;
    const timer = setTimeout(() => {
      // A timer may fire a fraction early; the deadline it was set for has come.
      current.advance(Math.max(performance.now(), deadline));
      setExpanded(current.isExpanded);
    }, Math.max(0, deadline - performance.now()));
    return () => clearTimeout(timer);
  }, [inside, held]);
  return expanded;
}

/** True for `ms` after `on` turned false. */
function useGrace(on: boolean, ms: number): boolean {
  const [graced, setGraced] = useState(false);
  const was = useRef(on);
  useEffect(() => {
    const left = was.current && !on;
    was.current = on;
    setGraced(left);
    if (!left) return;
    const timer = setTimeout(() => setGraced(false), ms);
    return () => clearTimeout(timer);
  }, [on]);
  return graced;
}

/** While something is dragged, every other entry springs to the place the preview gives it. */
function useSlides(root: RefObject<HTMLElement | null>, projection: DockProjection, drag: ReturnType<typeof useDockDrag>["drag"]): void {
  const places = useRef(new Map<string, { x: number; y: number }>());
  const order = projection.slots.map((slot) => slot.id).join("\n");
  useLayoutEffect(() => {
    const next = new Map<string, { x: number; y: number }>();
    for (const node of root.current?.querySelectorAll<HTMLElement>("[data-entry]") ?? []) {
      const id = node.dataset.entry!;
      next.set(id, { x: node.offsetLeft, y: node.offsetTop });
      const before = places.current.get(id);
      if (drag && before && id !== `${drag.kind}:${drag.id}`) slideFrom(node, before.x - node.offsetLeft, before.y - node.offsetTop);
      if (!drag && node.style.transform) node.style.transform = "";
    }
    places.current = next;
  }, [order, drag === undefined]);
}

function useReveal(list: RefObject<HTMLElement | null>, vertical: boolean, openId: string | undefined, projection: DockProjection, needsScroll: boolean): void {
  const shown = useRef(false);
  useEffect(() => {
    const target = openId === undefined ? undefined : scrollTargetId(projection, openId);
    const node = list.current;
    const row = target && node?.querySelector<HTMLElement>(target.startsWith("group:") ? `[data-group="${CSS.escape(target.slice(6))}"]` : `[data-row="${CSS.escape(target.slice(8))}"]`);
    if (!node || !row || !needsScroll) return;
    const [box, view] = [row.getBoundingClientRect(), node.getBoundingClientRect()];
    const offset = vertical ? node.scrollTop + (box.top + box.bottom - view.top - view.bottom) / 2 : node.scrollLeft + (box.left + box.right - view.left - view.right) / 2;
    scrollAxisTo(node, vertical, offset, shown.current ? hudTokens.motion.dockScrollReveal.duration : 1);
    shown.current = true;
  }, [openId, needsScroll]);
}

/* List ----------------------------------------------------------------------------------------------------------------------- */

interface ListProps {
  model: DockModel;
  actions: DockActions;
  projection: DockProjection;
  drag: ReturnType<typeof useDockDrag>["drag"];
  needsScroll: boolean;
  viewportLength: number;
  vertical: boolean;
  expanded: boolean;
  addingTo: string | null | undefined;
  listRef: RefObject<HTMLDivElement | null>;
}

function List({ model, actions, projection, drag, needsScroll, viewportLength, vertical, expanded, addingTo, listRef }: ListProps): JSX.Element {
  const { metrics } = model;
  const full = listLength(projection, vertical ? "vertical" : "horizontal", metrics);
  const [offset, setOffset] = useState(0);
  const fades = needsScroll ? scrollFades(offset, full, viewportLength) : { leading: false, trailing: false };
  const numbers = new Map(shortcutSessionIds(projection).filter((id) => model.rows[id]).slice(0, 9).map((id, index) => [id, index + 1]));
  const targeted = drag?.kind === "session" && drag.target?.kind === "group" ? drag.target.id : undefined;
  const last = projection.items.length - 1;

  const row = (id: string): JSX.Element | null => {
    const held = model.rows[id];
    const making = held ? undefined : model.worktrees?.find((worktree) => worktree.id === id);
    if (making) return <WorktreeRow key={id} worktree={making} vertical={vertical} />;
    return held ? <PickleRow key={id} row={held} model={model} actions={actions} number={numbers.get(id)} expanded={expanded} dragging={drag?.kind === "session" && drag.id === id} /> : null;
  };
  const block = (group: DockGroup): JSX.Element => {
    const members = group.memberIds.flatMap((id) => model.rows[id] ?? []);
    const shown = visibleMemberIds(projection, group.id);
    const dropTarget = targeted === group.id;
    const selected = group.isCollapsed && !drag && model.openId !== undefined && group.memberIds.includes(model.openId);
    return (
      <>
        <GroupHeader group={group} members={members} model={model} actions={actions} selected={selected} dropTarget={dropTarget && group.isCollapsed} expanded={expanded} adding={addingTo === group.id} moving={drag?.kind === "group" && drag.id === group.id} />
        {group.isCollapsed ? null : shown.length === 0 ? <EmptyGroupRow group={group} model={model} actions={actions} dropTarget={dropTarget} /> : (
          <div class="dock-members">{shown.map(row)}</div>
        )}
        {vertical || group.isCollapsed || shown.length === 0 ? null : (
          <button type="button" class={`dock-add-slot${addingTo === group.id ? " is-adding" : ""}`} data-control data-add-slot={group.id} aria-label={t("group.list.newPickle.accessibilityLabel")} onClick={(event) => actions.openNew(event.currentTarget.getBoundingClientRect(), group.id)}>
            <PlusIcon size={13} />
          </button>
        )}
        {dropTarget && !group.isCollapsed ? <span class="dock-card-outline" /> : null}
      </>
    );
  };
  const entry = (item: DockEntry, index: number): JSX.Element => {
    if (item.kind === "session") return <div key={entryId(item)} class="dock-entry" data-entry={entryId(item)}>{row(item.id)}</div>;
    const { group } = item;
    const classes = [
      "dock-entry is-group", group.isCollapsed ? "is-collapsed" : "is-open-group", index === 0 && "is-first", index === last && "is-last",
      targeted === group.id && "is-targeted", drag?.kind === "group" && drag.id === group.id && "is-moving",
      drag?.kind === "group" && drag.id === group.id && drag.armed && "is-leaving",
    ].filter(Boolean).join(" ");
    return (
      <div key={entryId(item)} class={classes} data-entry={entryId(item)} style={accentStyle(group)}>
        <div class="dock-group-card">{block(group)}</div>
        {drag?.kind === "group" && drag.id === group.id && drag.armed ? <span class="dock-leave-badge">{t("dock.drag.remove.label")}</span> : null}
      </div>
    );
  };
  return (
    <div
      ref={listRef}
      class={`dock-list${needsScroll ? " is-scrolling" : ""}${fades.leading ? " fades-leading" : ""}${fades.trailing ? " fades-trailing" : ""}`}
      style={needsScroll ? { [vertical ? "height" : "width"]: `${viewportLength}px` } : undefined}
      onScroll={(event) => setOffset(vertical ? event.currentTarget.scrollTop : event.currentTarget.scrollLeft)}
      onWheel={(event) => {
        // Most mice have no sideways wheel.
        if (vertical || !needsScroll || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
        event.preventDefault();
        event.currentTarget.scrollLeft += event.deltaY;
      }}
    >
      {projection.items.length === 0 ? <NewButton onOpen={(anchor) => actions.openNew(anchor)} open={addingTo === null} empty={vertical ? "row" : "cell"} /> : projection.items.map(entry)}
    </div>
  );
}

/* Chrome --------------------------------------------------------------------------------------------------------------------- */

function NewButton({ onOpen, open, empty }: { onOpen: (anchor: Anchor) => void; open: boolean; empty?: "row" | "cell" }): JSX.Element {
  return (
    <button type="button" class={`dock-utility is-new${empty ? " is-empty-dock" : ""}`} data-control data-target="newPickle" aria-haspopup="dialog" aria-expanded={open} title={t("dock.newMenu")} aria-label={t("dock.newMenu")} aria-description={t("dock.newMenu.hint")} onClick={(event) => onOpen(event.currentTarget.getBoundingClientRect())}>
      <span class="dock-lane-icon"><PlusIcon size={empty === "cell" ? 18 : 15} /></span>
      <span class="dock-lane-label">{t("dock.newMenu")}</span>
    </button>
  );
}

function VerticalNotices({ model, actions, expanded }: { model: DockModel; actions: NoticeActions; expanded: boolean }): JSX.Element {
  return (
    <>
      {model.alarm ? <><AlarmRow alarm={model.alarm} model={model} actions={actions} expanded={expanded} /><span class="dock-separator is-notice" /></> : null}
      {model.mail ? <><MailRow mail={model.mail} model={model} actions={actions} /><span class="dock-separator is-notice" /></> : null}
      {model.meeting ? <><MeetingRow meeting={model.meeting} model={model} actions={actions} expanded={expanded} /><span class="dock-separator is-notice" /></> : null}
    </>
  );
}

function HorizontalNotices({ model, actions }: { model: DockModel; actions: NoticeActions }): JSX.Element {
  const side = Math.round(model.metrics.horizontalCellSide * 0.6);
  return (
    <>
      {model.alarm ? <><span class="dock-notice-cell" data-target="alarm" title={model.alarm.message}><AlarmGlyph alarm={model.alarm} side={side} /></span><span class="dock-separator" /></> : null}
      {model.mail ? (
        <>
          <button type="button" class="dock-notice-cell" data-control data-target="mail" title={model.mail.title} aria-label={t("inbox.dock.accessibility", model.mail.title)} onClick={() => actions.openMail()}><MailGlyph mail={model.mail} side={side} /></button>
          <MailDismiss actions={actions} />
          <span class="dock-separator" />
        </>
      ) : null}
      {model.meeting ? (
        <>
          <button type="button" class="dock-notice-cell" data-control data-target="meeting" title={meetingLabel(model.meeting)} aria-label={meetingLabel(model.meeting)} onClick={() => actions.openMeeting()}><MeetingGlyph meeting={model.meeting} side={side} /></button>
          <span class="dock-separator" />
        </>
      ) : null}
    </>
  );
}

function NameRow({ target, model, actions }: { target: PreviewTarget; model: DockModel; actions: DockActions & NoticeActions }): JSX.Element {
  const words = (text: string, className = "dock-name-words"): JSX.Element => <span class={className}>{text}</span>;
  switch (target.kind) {
    case "session": {
      const row = model.rows[target.id];
      if (!row) return words("");
      return (
        <>
          {words(pickleName(row), "dock-name-title")}
          <span class="dock-fill" />
          <span class="dock-name-meta">{statusText(row.status)}</span>
          <button type="button" class="dock-name-button" data-control title={t("group.list.action.archive")} aria-label={t("group.list.action.archive")} onClick={() => actions.archive(row.id)}><ArchiveBox size={13} /></button>
        </>
      );
    }
    case "group": {
      const group = groupWithId(model.layout, target.id);
      if (!group) return words("");
      const members = group.memberIds.filter((id) => model.rows[id]).length;
      return (
        <>
          {words(groupName(group), "dock-name-group")}
          <span class="dock-fill" />
          <span class="dock-name-meta">{members}</span>
          <button type="button" class="dock-name-button" data-control style={accentStyle(group)} title={t("group.menu.color")} aria-label={`${t("group.menu.color")}, ${groupColorName(group.colorRaw)}`} onClick={(event) => actions.openColorMenu(group.id, event.currentTarget.getBoundingClientRect())}><span class="dock-swatch" /></button>
          {group.isCollapsed || members === 0 ? <AddButton onOpen={(anchor) => actions.openNew(anchor, group.id)} /> : null}
        </>
      );
    }
    case "groupAdd": {
      const group = groupWithId(model.layout, target.id);
      return <MiddleCut text={group ? t("dock.group.startPickle.preview", groupName(group)) : ""} />;
    }
    case "alarm":
      return model.alarm ? (
        <>
          {model.alarm.ringing ? null : words(t("alarm.card.missed"), "dock-name-missed")}
          {words(model.alarm.message, "dock-name-notice")}
          <span class="dock-fill" />
          <AlarmButtons alarm={model.alarm} actions={actions} />
        </>
      ) : words("");
    case "mail":
      return <button type="button" class="dock-name-notice is-button" data-control title={model.mail?.title} onClick={() => actions.openMail()}>{model.mail?.title}</button>;
    case "meeting":
      return model.meeting ? (
        <>
          <button type="button" class="dock-name-notice is-button is-meeting" data-tone={model.meeting.tone} data-control title={meetingLabel(model.meeting)} onClick={() => actions.openMeeting()}><span class="dock-name-meeting">{model.meeting.title}</span>{model.meeting.titleTimer ? <span class="dock-meeting-timer">{model.meeting.titleTimer}</span> : null}<MeetingWords meeting={model.meeting} /></button>
          {model.meeting.buttons?.length ? <MeetingButtons meeting={model.meeting} actions={actions} /> : null}
        </>
      ) : words("");
    case "newPickle": return words(t("dock.newMenu"));
    case "archive": return words(t("hud.archivedList.title"));
  }
}

/** Cut in the middle, which CSS cannot do: both ends stay readable. */
function MiddleCut({ text }: { text: string }): JSX.Element {
  const node = useRef<HTMLSpanElement>(null);
  const [kept, setKept] = useState(text.length);
  useLayoutEffect(() => setKept(text.length), [text]);
  useLayoutEffect(() => {
    if (node.current && node.current.scrollWidth > node.current.clientWidth && kept > 2) setKept(kept - 1);
  });
  const half = Math.ceil(kept / 2);
  return <span ref={node} class="dock-name-words is-strong">{kept >= text.length ? text : `${text.slice(0, half)}…${text.slice(text.length - (kept - half))}`}</span>;
}

function MinimizeNotch({ vertical, cell, onMinimize }: { vertical: boolean; cell: number; onMinimize: () => void }): JSX.Element {
  const length = vertical ? DOCK.collapseNotchWidth : horizontalNotchLength(cell);
  return (
    <button type="button" class="dock-notch" data-control title={t("dock.minimize")} aria-label={t("dock.minimize")} style={{ [vertical ? "width" : "height"]: `${length}px` }} onClick={onMinimize}>
      <span class="dock-notch-shape"><NotchShape length={length} depth={DOCK.notchDepth} shoulder={notchShoulder(length)} /></span>
      <span class="dock-notch-chevron">{vertical ? <ChevronUp size={11} /> : <ChevronLeft size={10} />}</span>
    </button>
  );
}

function PinRibbon({ pinned, onToggle }: { pinned: boolean; onToggle: () => void }): JSX.Element {
  const label = t(pinned ? "dock.pin.unpin" : "dock.pin.pin");
  return <button type="button" class={`dock-ribbon${pinned ? " is-pinned" : ""}`} data-control aria-pressed={pinned} title={label} aria-label={label} onClick={onToggle}><span /></button>;
}

/** Presses that follow the pointer over the whole screen: the handle and the resize tab. */
function useScreenDrag(onMove: (delta: { x: number; y: number }, ended: boolean) => void) {
  const start = useRef<{ x: number; y: number } | undefined>(undefined);
  const move = (event: PointerEvent, ended: boolean): void => {
    if (!start.current) return;
    const delta = { x: event.screenX - start.current.x, y: event.screenY - start.current.y };
    if (ended) start.current = undefined;
    onMove(delta, ended);
  };
  return {
    onPointerDown: (event: PointerEvent) => {
      if (event.button !== 0) return;
      start.current = { x: event.screenX, y: event.screenY };
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    },
    onPointerMove: (event: PointerEvent) => move(event, false),
    onPointerUp: (event: PointerEvent) => move(event, true),
    onPointerCancel: (event: PointerEvent) => move(event, true),
  };
}

function Handle({ onDrag, onToggle }: { onDrag: (delta: { x: number; y: number }, ended: boolean) => void; onToggle: () => void }): JSX.Element {
  const [active, setActive] = useState(false);
  const drag = useScreenDrag((delta, ended) => { setActive(!ended); onDrag(delta, ended); });
  return (
    <div class={`dock-handle${active ? " is-active" : ""}`} data-control role="separator" aria-label={t("dock.handle.accessibility")} aria-description={t("dock.handle.help")} title={t("dock.handle.help")} onDblClick={onToggle} {...drag}>
      <span />
    </div>
  );
}

function ResizeTab({ visible, preset, side, onHover, onDragging, onPreset }: { visible: boolean; preset: DockSizePreset; side: DockModel["side"]; onHover: (on: boolean) => void; onDragging: (on: boolean) => void; onPreset: (preset: DockSizePreset) => void }): JSX.Element {
  const node = useRef<HTMLDivElement>(null);
  const start = useRef<DockSizePreset | undefined>(undefined);
  useHover(node, useCallback((on: boolean) => onHover(on), []));
  const drag = useScreenDrag((delta, ended) => {
    start.current ??= preset;
    onDragging(!ended);
    const next = presetAfterDrag(start.current, preset, delta, side);
    if (next !== preset) onPreset(next);
    if (ended) start.current = undefined;
  });
  const step = (by: number): void => {
    const next = DOCK_SIZE_PRESETS[DOCK_SIZE_PRESETS.indexOf(preset) + by];
    if (next) onPreset(next);
  };
  const names = { small: "S", medium: "M", large: "L" } as const;
  return (
    <div
      ref={node} class={`dock-resize-tab${visible ? " is-visible" : ""}`} data-control {...(visible ? { "data-chrome": 5, "data-chrome-transient": "" } : {})}
      role="slider" tabIndex={visible ? 0 : -1} title={t("dock.resize.help")} aria-label={t("dock.resize.accessibility")}
      aria-valuemin={0} aria-valuemax={2} aria-valuenow={DOCK_SIZE_PRESETS.indexOf(preset)} aria-valuetext={names[preset]}
      onKeyDown={(event) => { if (event.key === "ArrowUp" || event.key === "ArrowRight") step(1); else if (event.key === "ArrowDown" || event.key === "ArrowLeft") step(-1); }}
      {...drag}
    ><span /></div>
  );
}

/** The dock put away: one button where the handle was. */
export function MinimizedDock({ unread, onRestore, onDrag }: { unread: number; onRestore: () => void; onDrag: (delta: { x: number; y: number }, ended: boolean) => void }): JSX.Element {
  const moved = useRef(false);
  const drag = useScreenDrag((delta, ended) => {
    // Four points tell a move from a click.
    if (!moved.current && Math.hypot(delta.x, delta.y) < 4) {
      if (ended) onRestore();
      return;
    }
    moved.current = !ended;
    onDrag(delta, ended);
  });
  const count = unread > 0 ? t("dock.restore.unreadCount", unread) : undefined;
  return (
    <button type="button" class="dock-minimized" data-chrome={10} title={[count, t("dock.restore.help")].filter(Boolean).join("\n")} aria-label={t("dock.restore")} aria-description={count} onClick={(event) => { if (event.detail === 0) onRestore(); }} {...drag}>
      <PickyMark size={21} />
      {unread > 0 ? <span class="dock-minimized-count" aria-hidden="true">{unread > 99 ? "99+" : unread}</span> : null}
    </button>
  );
}
