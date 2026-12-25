/**
 * The rail's entries: Pickles, group headers, an empty group's placeholder and the `+` slot of a horizontal group
 * (Picky/HUD/Dock/PickyHUDDockListViews.swift). They only draw and say what they are (`data-row`, `data-group`); the rail
 * owns presses, because a drag outlives the element it began on.
 */
import type { CSSProperties, JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { DockGroup, DockRow } from "../../../client-core/src/page/protocol";
import { groupRunningCount, groupUnreadCount, needsResponse } from "@src/remote/status-presentation";
import { t } from "@ui/i18n";
import { PlusIcon } from "@ui/icons";
import { ArchiveBox } from "@ui/room/icons";
import { Glyph } from "@ui/icon/Glyph";
import { Icon } from "@ui/icon/Icon";
import { pinFill } from "@ui/icon/glyphs.generated";
import { useHover } from "../page/hover";
import { DOCK_TIMING } from "../tokens";
import { EmptySlotGlyph, FolderGlyph, RowGlyph, ScheduleClock } from "./glyphs";
import type { DockActions, DockModel, WorktreeNotice } from "./model";
import { groupAccent, groupColorName, groupName, pickleName, relativeTime, scheduleText, statusText } from "./text";

export type RowPlace = "vertical" | "horizontal";

/** One line that fades out over its last 10 points when it does not fit, where "..." would cost a character. */
export function FadingLine({ class: className, text }: { class: string; text: string }): JSX.Element {
  const line = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const node = line.current;
    if (node) setCut(node.scrollWidth > node.clientWidth);
  });
  return <span ref={line} class={`${className} is-fading${cut ? " is-cut" : ""}`}>{text}</span>;
}

function NumberBadge({ number }: { number: number }): JSX.Element {
  return <span class="shortcut-badge" aria-hidden="true">Ctrl {number}</span>;
}

export interface PickleRowProps {
  row: DockRow;
  model: DockModel;
  actions: DockActions;
  number: number | undefined;
  expanded: boolean;
  /** The copy under the pointer during a drag. */
  floating?: boolean;
  dragging?: boolean;
}

export function PickleRow({ row, model, actions, number, expanded, floating = false, dragging = false }: PickleRowProps): JSX.Element {
  const { metrics, side } = model;
  const horizontal = side === "top" || side === "bottom";
  const node = useRef<HTMLDivElement>(null);
  const hovered = useHover(node);
  const [archiveShown, setArchiveShown] = useState(false);
  useEffect(() => {
    setArchiveShown(false);
    if (!hovered || floating || horizontal) return;
    const timer = setTimeout(() => setArchiveShown(true), DOCK_TIMING.archiveRevealMs);
    return () => clearTimeout(timer);
  }, [hovered, floating, horizontal]);

  const flashes = model.flashing.has(row.id);
  useEffect(() => {
    const target = node.current;
    if (!flashes || !target) return;
    // Up 0.18 s, held to 0.22 s, down 0.45 s, and again 0.48 s after it began to fall. Peak 24%.
    const peak = "color-mix(in srgb, var(--ds-color-success) 24%, transparent)";
    target.querySelector(".dock-row-flash")?.animate(
      [{ background: "transparent" }, { background: peak, offset: 0.257 }, { background: peak, offset: 0.314, easing: "ease-in" }, { background: "transparent", offset: 0.957 }, { background: "transparent" }],
      { duration: 700, iterations: 2, easing: "ease-out" },
    );
    // Taken once: the set shrinks now, and the animation runs to its end.
    actions.flashed(row.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flashes]);

  const open = model.openId === row.id;
  const armed = model.armed?.sessionId === row.id;
  const sticky = armed && model.armed?.sticky === true;
  const name = pickleName(row);
  const schedule = scheduleText(row, model.now, model.locale);
  const showsNumber = model.showsNumbers && number !== undefined;
  const showsArchive = archiveShown && expanded && !showsNumber && !dragging && !floating;
  const clock = schedule === undefined ? undefined : side === "left" ? "bottom-right" : "bottom-left";
  const managed = model.managed?.[row.id];
  const badge = row.unread ? "is-unread" : needsResponse(row.status) ? `is-attention is-${row.status}` : undefined;
  const classes = [
    "dock-row", `status-${row.status}`,
    open && "is-open", armed && "is-armed", floating && "is-floating", dragging && "is-placeholder", model.menuId === row.id && "has-menu",
    (row.unread || open || row.status !== "completed") && "is-strong",
  ].filter(Boolean).join(" ");
  const badgeInLane = metrics.dense || horizontal;
  return (
    <div ref={node} class={classes} data-row={row.id} title={horizontal || floating ? undefined : name}>
      <span class="dock-row-flash" />
      <span class="dock-lane-icon" aria-hidden="true">
        {showsNumber && badgeInLane ? <NumberBadge number={number} /> : (
          <span class="dock-glyph-box">
            <RowGlyph status={row.status} side={metrics.rowGlyphSide} armed={armed} {...(row.todo ? { todo: row.todo } : {})} {...(clock ? { clock } : {})} {...(managed ? { managed: { state: managed, corner: side === "left" ? "top-left" as const : "top-right" as const } } : {})} />
            {badge ? <span class={`dock-dot ${badge}`} /> : null}
            {sticky && badgeInLane ? <span class="dock-pin-mark"><Glyph glyph={pinFill} size={11} /></span> : null}
          </span>
        )}
      </span>
      {horizontal ? null : (
        <span class="dock-lane-label" aria-hidden="true">
          <span class="dock-row-text">
            {metrics.dense ? <FadingLine class="dock-title" text={name} /> : <span class="dock-title">{name}</span>}
            {metrics.showsDetailLine ? (
              <span class="dock-detail">
                {row.status === "completed" ? null : <><span class="dock-detail-status">{statusText(row.status)}</span><span> · </span></>}
                {schedule === undefined ? relativeTime(row.updatedAt, model.now, model.locale) : <span class="dock-detail-schedule"><ScheduleClock />{schedule}</span>}
              </span>
            ) : null}
          </span>
          {badgeInLane ? null : (
            <span class="dock-row-accessory">
              {sticky ? <Glyph glyph={pinFill} size={11} /> : null}
              {showsNumber ? <NumberBadge number={number} /> : null}
            </span>
          )}
        </span>
      )}
      {floating ? null : (
        <button
          type="button"
          class="dock-hit"
          aria-pressed={open}
          aria-label={t("dock.pickle.open.accessibility", name)}
          aria-description={[statusText(row.status), row.unread ? t("dock.unread") : undefined, schedule].filter(Boolean).join(", ")}
          // A pointer's press is the rail's (it may become a drag); this is the keyboard's and the screen reader's.
          onClick={(event) => { if (event.detail === 0) actions.toggleCard(row.id); }}
        />
      )}
      {showsArchive ? (
        <button type="button" class="dock-mini-button dock-archive" data-control tabIndex={-1} title={t("group.list.action.archive")} aria-label={t("group.list.action.archive")} onClick={() => actions.archive(row.id)}>
          <ArchiveBox size={12} />
        </button>
      ) : null}
    </div>
  );
}

export interface GroupHeaderProps {
  group: DockGroup;
  members: DockRow[];
  model: DockModel;
  actions: DockActions;
  selected: boolean;
  dropTarget: boolean;
  expanded: boolean;
  /** The New popover of this group is open. */
  adding: boolean;
  /** Being dragged. */
  moving: boolean;
}

export function GroupHeader({ group, members, model, actions, selected, dropTarget, expanded, adding, moving }: GroupHeaderProps): JSX.Element {
  const { metrics, side } = model;
  const horizontal = side === "top" || side === "bottom";
  const node = useRef<HTMLDivElement>(null);
  const hovered = useHover(node);
  const name = groupName(group);
  const collapsed = group.isCollapsed;
  const unread = groupUnreadCount(members);
  const running = groupRunningCount(members);
  const showsActions = (hovered || adding) && !horizontal && expanded && !moving;
  const showsCount = !metrics.dense || (collapsed && !showsActions);
  const value = [
    t("group.folder.accessibility.value", members.length, unread),
    running > 0 ? t("group.folder.accessibility.running", running) : undefined,
  ].filter(Boolean).join(", ");
  const classes = ["dock-header", collapsed && "is-collapsed", selected && "is-selected", dropTarget && "is-drop-target", adding && "is-adding"].filter(Boolean).join(" ");
  return (
    <div ref={node} class={classes} data-group={group.id} title={horizontal ? undefined : name}>
      <button
        type="button"
        class="dock-hit"
        aria-expanded={!collapsed}
        aria-label={name}
        aria-description={value}
        onClick={(event) => { if (event.detail === 0) actions.setCollapsed(group.id, !collapsed); }}
      />
      <span class="dock-lane-icon" aria-hidden="true">
        <span class="dock-folder-box">
          <FolderGlyph collapsed={collapsed} running={running} corner={side === "left" ? "bottom-left" : "bottom-right"} outset={horizontal ? 4 : metrics.groupRunningBadgeOutset} />
          {collapsed && unread > 0 ? <span class="dock-dot is-unread" /> : null}
        </span>
      </span>
      {horizontal ? null : (
        <span class="dock-lane-label">
          {metrics.dense || !expanded ? null : (
            <button
              type="button" class="dock-swatch" data-control tabIndex={-1}
              title={t("group.menu.color")} aria-label={`${t("group.menu.color")}, ${groupColorName(group.colorRaw)}`}
              onClick={(event) => actions.openColorMenu(group.id, event.currentTarget.getBoundingClientRect())}
            />
          )}
          {!metrics.dense && !expanded ? <span class="dock-swatch" /> : null}
          {metrics.dense ? <FadingLine class="dock-group-name" text={name} /> : <span class="dock-group-name">{name}</span>}
          {showsCount ? <span class="dock-count">{members.length}</span> : null}
          {metrics.dense ? null : <span class="dock-fill" />}
          {showsActions ? <AddButton onOpen={(anchor) => actions.openNew(anchor, group.id)} /> : null}
        </span>
      )}
    </div>
  );
}

export function AddButton({ onOpen }: { onOpen: (anchor: DOMRect) => void }): JSX.Element {
  return (
    <button
      type="button" class="dock-mini-button" data-control
      title={t("group.list.newPickle.accessibilityLabel")} aria-label={t("group.list.newPickle.accessibilityLabel")}
      onClick={(event) => onOpen(event.currentTarget.getBoundingClientRect())}
    >
      <PlusIcon size={11} />
    </button>
  );
}

export function EmptyGroupRow({ group, model, actions, dropTarget }: { group: DockGroup; model: DockModel; actions: DockActions; dropTarget: boolean }): JSX.Element {
  const horizontal = model.side === "top" || model.side === "bottom";
  const node = useRef<HTMLButtonElement>(null);
  const hovered = useHover(node);
  const copy = dropTarget ? t("dock.group.empty.dropTarget") : hovered ? t("dock.startPickle") : t("dock.group.empty.dropHint");
  return (
    <button
      ref={node} type="button" data-control data-empty-group={group.id}
      class={`dock-empty${dropTarget ? " is-drop-target" : ""}`}
      aria-label={t("dock.startPickle")}
      onClick={(event) => actions.openNew(event.currentTarget.getBoundingClientRect(), group.id)}
    >
      {horizontal ? <PlusIcon size={13} /> : (
        <>
          <span class="dock-lane-icon"><EmptySlotGlyph side={model.metrics.rowGlyphSide} solid={hovered || dropTarget} /></span>
          <span class="dock-lane-label"><span class="dock-title">{copy}</span></span>
        </>
      )}
    </button>
  );
}

export function accentStyle(group: DockGroup): CSSProperties {
  return { "--group-accent": groupAccent(group.colorRaw) } as CSSProperties;
}

/** "0:03", from the third second on. */
export function worktreeElapsed(startedAt: number, now: number): string | undefined {
  const seconds = Math.floor((now - startedAt) / 1_000);
  return seconds < 3 ? undefined : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** A Pickle whose worktree is being made (Picky/HUD/Dock/PickyDockWorktree.swift). */
export function WorktreeRow({ worktree, vertical }: { worktree: WorktreeNotice; vertical: boolean }): JSX.Element {
  const { repository, failed, startedAt } = worktree;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (failed) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [failed]);
  const words = failed ? t("dock.worktree.failed.accessibility", repository) : t("dock.worktree.creating.accessibility", repository);
  const elapsed = failed ? undefined : worktreeElapsed(startedAt, now);
  return (
    <div class={`dock-row dock-worktree${failed ? " has-failed" : ""}`} data-making={worktree.id} role="status" aria-label={words} title={words}>
      <span class="dock-lane-icon" aria-hidden="true">{failed ? <Icon name="exclamationmark.circle" size={15} /> : <span class="dock-worktree-progress" />}</span>
      {vertical ? (
        <span class="dock-lane-label" aria-hidden="true">
          {failed ? <b>{t("dock.worktree.failed")}</b> : <Icon name="arrow.triangle.branch" size={12} />}
          <span class="dock-worktree-name">{repository}</span>
          {elapsed ? <span class="dock-worktree-time">{elapsed}</span> : null}
        </span>
      ) : null}
    </div>
  );
}
