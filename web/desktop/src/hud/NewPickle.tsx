/**
 * The New popover: the folders the Host remembers, and the form for a new dock group (Picky/HUD/Dock/
 * PickyRecentPickleFolderPicker.swift, PickyDockGroupCreatorView.swift). Any other folder comes from the shell's dialog.
 */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "@ui/i18n";
import { Icon } from "@ui/icon/Icon";
import { FolderIcon, PinIcon, PinSlashIcon } from "@ui/icons";
import { Checkmark, Xmark } from "@ui/room/icons";
import type { DockRow, PickleFolders } from "../../../client-core/src/page/protocol";
import type { Anchor } from "../dock/model";
import { GROUP_COLOR_ORDER, groupAccent, groupColorName, pickleName } from "../dock/text";
import { hudTokens, type DockSide } from "../tokens";
import { Layer } from "./Popups";

const FREQUENT_LIMIT = hudTokens.recentPickleFolder.maxVisibleFrequentPickleCwds;
const { maxVisibleRecentPickleCwds: RECENT_LIMIT, maxVisibleRecentPickleCwdsWhenPinned: RECENT_BESIDE_PINNED_LIMIT } = hudTokens.settings;

/** Each folder once: pinned, then at most 3 frequent, then at most 5 recent (3 beside pinned ones). */
export function folderSections(folders: PickleFolders): PickleFolders {
  const seen = new Set(folders.pinned);
  const take = (list: readonly string[], limit: number): string[] => {
    const kept = list.filter((cwd) => !seen.has(cwd)).slice(0, limit);
    for (const cwd of kept) seen.add(cwd);
    return kept;
  };
  const frequent = take(folders.frequent, FREQUENT_LIMIT);
  return { pinned: [...folders.pinned], frequent, recent: take(folders.recent, folders.pinned.length > 0 ? RECENT_BESIDE_PINNED_LIMIT : RECENT_LIMIT) };
}

export function folderName(cwd: string): { name: string; parent: string } {
  const at = Math.max(cwd.replace(/[/\\]+$/, "").lastIndexOf("/"), cwd.replace(/[/\\]+$/, "").lastIndexOf("\\"));
  const trimmed = cwd.replace(/[/\\]+$/, "");
  return { name: trimmed.slice(at + 1) || cwd, parent: at > 0 ? trimmed.slice(0, at) : trimmed.slice(0, at + 1) };
}

/** An accent the fewest groups use, never gray (`PickyDockGroupColor.forNewGroup`; the Host's rule is the same). */
export function newGroupColor(existing: readonly number[], random: number): number {
  const uses = [0, 1, 2, 3, 4, 5].map((color) => ({ color, count: existing.filter((held) => held === color).length }));
  const fewest = Math.min(...uses.map(({ count }) => count));
  const candidates = uses.filter(({ count }) => count === fewest);
  return candidates[Math.min(candidates.length - 1, Math.floor(random * candidates.length))]!.color;
}

export interface NewPickleProps {
  at: Anchor;
  side: DockSide;
  folders: PickleFolders;
  canEditFolders: boolean;
  canCreateGroup: boolean;
  /** Active Pickles in dock order, for a new group's members. */
  rows: DockRow[];
  groupColors: number[];
  /** The recording that runs, by its clock, or a new one. */
  meeting: { elapsed?: string; press: () => void };
  onStart: (cwd: string, more?: { newWorktree: true }) => void;
  /** Any other folder: the system's dialog. */
  onChooseFolder: () => void;
  /** Whether a folder is the top of a Git checkout, which is what a new worktree is made of. */
  isCheckout: (cwd: string) => Promise<boolean>;
  onPin: (cwd: string, pinned: boolean) => void;
  onForget: (cwd: string, list: "recent" | "frequent") => void;
  /** The pinned folders in their new order. */
  onReorder: (cwds: string[]) => void;
  onCreateGroup: (name: string, memberIds: string[], colorRaw: number) => void;
  onClose: () => void;
}

export function NewPicklePopover(props: NewPickleProps): JSX.Element {
  const [creating, setCreating] = useState(false);
  return (
    <Layer at={props.at} side={props.side} role="dialog" label={t(creating ? "dock.group.create.title" : "dock.newMenu")} width={286} class="hud-popover" onClose={props.onClose}>
      {creating ? <GroupCreator {...props} onBack={() => setCreating(false)} /> : <Folders {...props} onNewGroup={() => setCreating(true)} />}
    </Layer>
  );
}

function Folders({ folders, canEditFolders, canCreateGroup, onStart, onChooseFolder, isCheckout, onPin, onForget, onReorder, onNewGroup, meeting }: NewPickleProps & { onNewGroup: () => void }): JSX.Element {
  const [moving, setMoving] = useState<{ cwd: string; order: string[] } | undefined>(undefined);
  const sections = folderSections(moving ? { ...folders, pinned: moving.order } : folders);
  const titles = { pinned: "dock.recentFolders.pinned.title", frequent: "dock.recentFolders.frequent.title", recent: "dock.recentFolders.recent.title" } as const;
  const shown = (["pinned", "frequent", "recent"] as const).filter((section) => sections[section].length > 0);
  const listed = shown.flatMap((section) => sections[section]);
  const [checkouts, setCheckouts] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let isOver = false;
    for (const cwd of listed) void isCheckout(cwd).then((is) => { if (is && !isOver) setCheckouts((held) => new Set([...held, cwd])); });
    return () => { isOver = true; };
  }, [listed.join("\n")]);
  return (
    <>
      <h2>{t("dock.newMenu")}</h2>
      {/* A meeting starts at a set time, so it comes first. */}
      <button type="button" class={`hud-new-meeting${meeting.elapsed === undefined ? "" : " is-recording"}`} aria-description={t(meeting.elapsed === undefined ? "dock.newMenu.meeting.start.hint" : "dock.newMenu.meeting.open.hint")} onClick={meeting.press}>
        <Icon name={meeting.elapsed === undefined ? "mic" : "mic.fill"} size={12} /><span>{t(meeting.elapsed === undefined ? "dock.newMenu.meeting.start" : "dock.newMenu.meeting.open")}</span>
        {meeting.elapsed === undefined ? null : <span class="hud-new-meeting-clock">{meeting.elapsed}</span>}
      </button>
      <div class="hud-menu-separator" role="separator" />
      {shown.length === 0 ? <p>{t("dock.recentFolders.empty.newPickle")}</p> : null}
      {shown.map((section, index) => (
        <section key={section}>
          {section === "recent" && index === 0 ? null : <h3>{t(titles[section])}</h3>}
          {sections[section].map((cwd) => {
            const { name, parent } = folderName(cwd);
            const pinned = section === "pinned";
            return (
              <div key={cwd} class={`hud-folder${moving?.cwd === cwd ? " is-moving" : ""}`} data-pinned={pinned ? cwd : undefined} title={cwd}>
                <button type="button" class="hud-folder-start" aria-label={t("dock.startPickleIn", name)} onClick={() => onStart(cwd)}>
                  <FolderIcon size={15} />
                  <span><span class="hud-folder-name">{name}</span><span class="hud-folder-parent">{parent}</span></span>
                </button>
                {checkouts.has(cwd) ? <button type="button" class="hud-icon-button" data-worktree title={t("dock.recentFolders.startInWorktree")} aria-label={t("dock.recentFolders.startInWorktree")} aria-description={t("dock.recentFolders.startInWorktree.hint")} onClick={() => onStart(cwd, { newWorktree: true })}><Icon name="arrow.triangle.branch" size={12} /></button> : null}
                {canEditFolders ? (
                  <>
                    {pinned && sections.pinned.length > 1 ? <FolderHandle cwd={cwd} order={sections.pinned} onMove={(order) => setMoving({ cwd, order })} onEnd={(order) => { setMoving(undefined); if (order) onReorder(order); }} /> : null}
                    <button type="button" class="hud-icon-button" title={t(pinned ? "dock.recentFolders.unpin" : "dock.recentFolders.pin")} aria-label={t(pinned ? "dock.recentFolders.unpin" : "dock.recentFolders.pin")} onClick={() => onPin(cwd, !pinned)}>
                      {pinned ? <PinSlashIcon size={13} /> : <PinIcon size={13} />}
                    </button>
                    {pinned ? null : (
                      <button type="button" class="hud-icon-button" title={t(section === "recent" ? "dock.recentFolders.remove" : "dock.recentFolders.forgetFrequent")} aria-label={t(section === "recent" ? "dock.recentFolders.remove" : "dock.recentFolders.forgetFrequent")} onClick={() => onForget(cwd, section)}><Xmark size={9} /></button>
                    )}
                  </>
                ) : null}
              </div>
            );
          })}
        </section>
      ))}
      <button type="button" class="hud-text-button" onClick={onChooseFolder}>{t("dock.recentFolders.chooseFolder")}</button>
      {canCreateGroup ? <button type="button" class="hud-text-button" onClick={onNewGroup}>{t("dock.recentFolders.newGroup")}</button> : null}
    </>
  );
}

/** Drags a pinned folder over the others: rows change places as it passes them, and the order is sent once. The arrow keys do the same. */
function FolderHandle({ cwd, order, onMove, onEnd }: { cwd: string; order: readonly string[]; onMove: (order: string[]) => void; onEnd: (order?: string[]) => void }): JSX.Element {
  const latest = useRef<{ from: string; order: string[] } | undefined>(undefined);
  const placed = (index: number): string[] => { const rest = (latest.current?.order ?? order).filter((held) => held !== cwd); rest.splice(index, 0, cwd); return rest; };
  const end = (isKept: boolean): void => {
    const held = latest.current;
    latest.current = undefined;
    if (held) onEnd(isKept && held.order.join("\n") !== held.from ? held.order : undefined);
  };
  return (
    <button
      type="button" class="hud-icon-button hud-folder-handle" title={t("dock.recentFolders.reorder")} aria-label={t("dock.recentFolders.reorder")}
      onPointerDown={(event) => { if (event.button === 0) { event.currentTarget.setPointerCapture(event.pointerId); latest.current = { from: order.join("\n"), order: [...order] }; } }}
      onPointerMove={(event) => {
        if (!latest.current) return;
        const over = [...event.currentTarget.closest("section")!.querySelectorAll<HTMLElement>("[data-pinned]")].findIndex((row) => { const { top, bottom } = row.getBoundingClientRect(); return event.clientY >= top && event.clientY < bottom; });
        if (over < 0 || over === latest.current.order.indexOf(cwd)) return;
        latest.current.order = placed(over);
        onMove(latest.current.order);
      }}
      onPointerUp={() => end(true)} onPointerCancel={() => end(false)}
      onKeyDown={(event) => {
        const to = order.indexOf(cwd) + (event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0);
        if (to === order.indexOf(cwd) || to < 0 || to >= order.length) return;
        event.preventDefault();
        onEnd(placed(to));
      }}
    ><Icon name="line.3.horizontal" size={11} /></button>
  );
}

function GroupCreator({ rows, groupColors, onCreateGroup, onClose, onBack }: NewPickleProps & { onBack: () => void }): JSX.Element {
  const [name, setName] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [color, setColor] = useState(() => newGroupColor(groupColors, Math.random()));
  const create = (): void => {
    if (!name.trim()) return;
    onClose();
    // Dock order, not the order they were ticked in.
    onCreateGroup(name.trim(), rows.filter((row) => chosen.has(row.id)).map((row) => row.id), color);
  };
  return (
    <form onSubmit={(event) => { event.preventDefault(); create(); }} onKeyDown={(event) => { if (event.key === "Enter" && (event.isComposing || event.keyCode === 229)) event.preventDefault(); }}>
      <h2>{t("dock.group.create.title")}</h2>
      <div class="hud-swatches" role="radiogroup" aria-label={t("group.menu.color")}>
        {GROUP_COLOR_ORDER.map((raw) => <button key={raw} type="button" role="radio" aria-checked={raw === color} aria-label={groupColorName(raw)} title={groupColorName(raw)} style={{ background: groupAccent(raw) }} onClick={() => setColor(raw)} />)}
      </div>
      <input ref={field} class="hud-field" value={name} placeholder={t("dock.group.create.placeholder")} aria-label={t("dock.group.create.name")} onInput={(event) => setName(event.currentTarget.value)} />
      {rows.length === 0 ? <p>{t("dock.group.create.empty")}</p> : (
        <>
          <h3>{t("dock.group.create.members")}{chosen.size > 0 ? ` · ${t("dock.group.create.selected", chosen.size)}` : ""}</h3>
          <div class="hud-members">
            {rows.map((row) => {
              const checked = chosen.has(row.id);
              const toggle = (): void => setChosen((held) => new Set(checked ? [...held].filter((id) => id !== row.id) : [...held, row.id]));
              return (
                <button key={row.id} type="button" role="checkbox" aria-checked={checked} class="hud-member" onClick={toggle}>
                  <span class="hud-box">{checked ? <Checkmark size={10} /> : null}</span><span>{pickleName(row)}</span>
                </button>
              );
            })}
          </div>
        </>
      )}
      <div class="hud-dialog-buttons">
        <button type="button" onClick={onBack}>{t("common.cancel")}</button>
        <button type="submit" class="is-primary" disabled={!name.trim()}>{t("dock.group.create.submit")}</button>
      </div>
    </form>
  );
}
