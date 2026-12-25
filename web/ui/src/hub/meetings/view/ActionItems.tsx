/** The action items and the sheet that hands them to a Pickle (`PickyMeetingActionRowView`, `PickyMeetingHandoffSheet`). */
import type { JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { classes } from "../../components/environment";
import { HubMenu, useContextMenu } from "../../components/menu";
import { HubPopover } from "../../components/popover";
import { useMeetings, useSelected } from "../context";
import { actionReason, actionState, canHandOff, canRemoveAction, confirmTitle, evidenceTime, existingFolders, folderNames, folderSections, initialFolder, initiallyChecked, ownerTag, reordered, shortFolder, trailingOf } from "../model/actions";
import type { HandOffFolders, MeetingAction, MeetingsActions } from "../types";
import { DialogButtons, Label, Note } from "./parts";

function Leading({ action, onSetDone }: { action: MeetingAction; onSetDone: (isDone: boolean) => void }): JSX.Element {
  const state = actionState(action);
  if (state === "failed") return <Icon name="exclamationmark.circle" size={15} class="hb-tone-warning" />;
  // A ring with a gap that stands still: work goes on, without something that never stops turning.
  if (state === "handing" || state === "running") return <svg class="hm-ring" data-faint={state === "handing" || undefined} viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" /><circle cx="8" cy="8" r="7" pathLength="100" /></svg>;
  const isDone = state === "done";
  return <button type="button" class={classes("hm-done hb-focus", isDone && "hb-tone-success")} aria-label={t(isDone ? "meeting.action.markOpen" : "meeting.action.markDone")} onClick={() => onSetDone(!isDone)}><Icon name={isDone ? "checkmark.circle.fill" : "circle"} size={15} /></button>;
}

function Trailing({ action }: { action: MeetingAction }): JSX.Element | null {
  const { actions } = useMeetings();
  const { handOff } = useSelected();
  const trailing = trailingOf(action);
  if (!trailing) return null;
  if (trailing.kind === "tag") return <span class="hm-tag">{trailing.isOwner && <Icon name="person" size={9} />}{trailing.text}</span>;
  if (trailing.kind === "retry") return <button type="button" class="hm-chip hb-focus" onClick={() => handOff(action.number)}><Icon name="arrow.clockwise" size={9} />{t("meeting.action.chip.retry")}</button>;
  const session = action.pickleSessionId;
  return <button type="button" class={classes("hm-chip hb-focus", trailing.isFinished && "hm-chip-done")} disabled={session === undefined || !actions.canOpenPickle(session)} onClick={() => actions.openPickle(session!)}><Icon name="arrow.up.right" size={9} />{trailing.text}</button>;
}

function Row({ action }: { action: MeetingAction }): JSX.Element {
  const { actions, attempt, isCompact } = useMeetings();
  const { meeting } = useSelected();
  const menu = useContextMenu();
  const [time, reason, canRemove] = [evidenceTime(action), actionReason(action), canRemoveAction(action)];
  const remove = (): void => void attempt(undefined, () => actions.removeAction(meeting.id, action.number));
  return (
    <li class="hm-action" onContextMenu={canRemove ? menu.open : undefined}>
      <span class="hm-action-lead"><Leading action={action} onSetDone={(isDone) => void attempt(undefined, () => actions.setActionDone(meeting.id, action.number, isDone))} /></span>
      <div class="hm-action-text">
        <p class="hm-action-title hb-selectable" data-done={action.status === "done" || undefined}>{action.title}</p>
        {(time || action.quote) && <p class="hm-action-quote">{time && <time>{time}</time>}{action.quote && <span>{`\u201c${action.quote}\u201d`}</span>}</p>}
        {reason && <p class={`hm-action-reason hb-tone-${reason.tone}`} title={reason.detail}>{reason.text}</p>}
        {isCompact && <Trailing action={action} />}
      </div>
      {!isCompact && <Trailing action={action} />}
      {/* Its place is kept, so nothing moves under the pointer. */}
      <button type="button" class="hm-action-remove hb-focus" aria-label={t("meeting.action.remove")} title={t("meeting.action.remove")} disabled={!canRemove} onClick={remove}><Icon name="xmark" size={9} /></button>
      {menu.at && <HubMenu anchor={menu.at} label={action.title} items={[{ title: t("meeting.action.remove"), icon: "trash", isDestructive: true, onSelect: remove }]} onClose={menu.close} />}
    </li>
  );
}

export function ActionItems({ actions }: { actions: readonly MeetingAction[] }): JSX.Element {
  const { handOff, isHandOffOpening } = useSelected();
  return (
    <section class="hm-actions">
      <header><Label text={t("hub.meetings.actions.title", actions.length)} />{actions.some(canHandOff) && <HubButton title={t("hub.meetings.actions.handOff")} icon="arrow.turn.up.right" isBusy={isHandOffOpening} keepsFocus onPress={() => handOff()} />}</header>
      <ul class="hm-panel">{actions.map((action) => <Row key={action.number} action={action} />)}</ul>
    </section>
  );
}

/** The dock's own folder list: choosing one, and pinning, unpinning, ordering and forgetting them. */
function FolderList({ folders, actions, onChoose }: { folders: HandOffFolders; actions: Pick<MeetingsActions, "folders" | "chooseFolder">; onChoose: (folder: string) => void }): JSX.Element {
  const [dragged, setDragged] = useState<string>();
  const shown = folderSections(folders);
  const { pin, unpin, reorder, removeRecent, forgetFrequent } = actions.folders;
  const sections = [
    { list: shown.pinned, title: t("dock.recentFolders.pinned.title") },
    { list: shown.frequent, title: t("dock.recentFolders.frequent.title"), forget: { label: t("dock.recentFolders.forgetFrequent"), run: forgetFrequent } },
    { list: shown.recent, title: t("dock.recentFolders.recent.title"), forget: { label: t("dock.recentFolders.remove"), run: removeRecent } },
  ].filter(({ list }) => list.length > 0);
  const onHandleKey = (event: KeyboardEvent, folder: string): void => {
    const at = shown.pinned.indexOf(folder);
    const to = event.key === "ArrowUp" ? shown.pinned[at - 1] : event.key === "ArrowDown" ? shown.pinned[at + 1] : undefined;
    if (to === undefined) return;
    event.preventDefault();
    reorder(reordered(shown.pinned, folder, to));
  };
  return (
    <>
      {sections.length === 0 && <Note text={t("dock.recentFolders.empty")} tone="secondary" />}
      <div class="hm-folders">
        {sections.map(({ list, title, forget }) => (
          <section key={title}>
            <Label text={title} />
            {list.map((folder) => {
              const { name, parent } = folderNames(folder);
              return (
                <div
                  key={folder} class="hm-folder" title={folder} data-dragged={folder === dragged || undefined} draggable={!forget && list.length > 1} onDragStart={() => setDragged(folder)} onDragEnd={() => setDragged(undefined)}
                  onDragOver={(event) => { if (dragged && !forget) event.preventDefault(); }} onDrop={(event) => { event.preventDefault(); if (dragged && dragged !== folder) reorder(reordered(shown.pinned, dragged, folder)); }}
                >
                  <button type="button" class="hm-folder-choose hb-focus" onClick={() => onChoose(folder)}><Icon name="folder" size={14} /><span><span>{name}</span><span>{parent}</span></span></button>
                  {!forget && list.length > 1 && <button type="button" class="hm-folder-act hb-focus" aria-label={`${t("dock.recentFolders.reorder")}: ${name}`} title={t("dock.recentFolders.reorder.hint")} onKeyDown={(event) => onHandleKey(event, folder)}><Icon name="line.3.horizontal" size={10} /></button>}
                  <button type="button" class="hm-folder-act hb-focus" aria-label={t(forget ? "dock.recentFolders.pin" : "dock.recentFolders.unpin")} title={t(forget ? "dock.recentFolders.pin" : "dock.recentFolders.unpin")} onClick={() => (forget ? pin : unpin)(folder)}><Icon name={forget ? "pin" : "pin.slash"} size={11} /></button>
                  {forget && <button type="button" class="hm-folder-act hb-focus" aria-label={forget.label} title={forget.label} onClick={() => forget.run(folder)}><Icon name="xmark" size={9} /></button>}
                </div>
              );
            })}
          </section>
        ))}
      </div>
      <button type="button" class="hm-choose-folder hb-focus" onClick={() => void actions.chooseFolder().then((folder) => { if (folder !== undefined) onChoose(folder); })}><Icon name="folder.badge.plus" size={13} />{t("dock.recentFolders.chooseFolder")}</button>
    </>
  );
}

/** Everything checked goes to one Pickle. The folders are read while the sheet is open, so a pin shows at once. */
export function HandOffSheet({ items, only, folders: listed, exist: found, actions, onCancel, onConfirm }: { items: readonly MeetingAction[]; only: number | undefined; folders: HandOffFolders | undefined; /** Which of them were there when the sheet was asked for. */ exist: Readonly<Record<string, boolean>>; actions: MeetingsActions; onCancel: () => void; onConfirm: (numbers: number[], folder: string | undefined) => void }): JSX.Element {
  const [checked, setChecked] = useState<readonly number[]>(() => initiallyChecked(items, only));
  const [exist, setExist] = useState(found);
  const folders = listed && existingFolders(listed, exist);
  const [folder, setFolder] = useState(() => initialFolder(folders, exist));
  const [isChoosing, setChoosing] = useState(false);
  // Read again with each opening of the list, as the dock's is.
  const toggleList = (): void => {
    if (!listed) return;
    setChoosing(!isChoosing);
    if (!isChoosing) void actions.folders.exist(Object.values(listed).flat()).then(setExist);
  };
  const field = useRef<HTMLButtonElement>(null);
  const numbers = items.filter((item) => canHandOff(item) && checked.includes(item.number)).map(({ number }) => number).sort((one, other) => one - other);
  const folderText = folder === undefined ? t("meeting.handoff.folder.default") : shortFolder(folder);
  return (
    <div class="hm-dialog hm-hand-off">
      <h2>{t("meeting.handoff.title")}</h2>
      <div class="hm-hand-off-items">
        {items.filter(canHandOff).map((item) => {
          const isChecked = checked.includes(item.number);
          const owner = ownerTag(item);
          return (
            <button key={item.number} type="button" role="checkbox" class="hb-focus" aria-checked={isChecked} aria-label={t(isChecked ? "meeting.action.deselect" : "meeting.action.select", item.title)} onClick={() => setChecked(isChecked ? checked.filter((number) => number !== item.number) : [...checked, item.number])}>
              <Icon name={isChecked ? "checkmark.square.fill" : "square"} size={13} /><span>{item.title}</span>{owner && <span class="hm-tag"><Icon name="person" size={9} />{owner}</span>}
            </button>
          );
        })}
      </div>
      <div class="hm-hand-off-folder">
        <span>{t("meeting.handoff.folder")}</span>
        <button ref={field} type="button" class="hb-focus" aria-label={`${t("meeting.handoff.folder")}: ${folderText}`} aria-haspopup="dialog" aria-expanded={isChoosing} title={folder} onClick={toggleList}><Icon name="folder" size={11} /><span>{folderText}</span><Icon name="chevron.up.chevron.down" size={9} /></button>
        {isChoosing && folders && <HubPopover edge="below" anchor={field} label={t("meeting.handoff.folder")} width={286} class="hm-folder-popover" onClose={() => setChoosing(false)}><FolderList folders={folders} actions={actions} onChoose={(chosen) => { setFolder(chosen); setChoosing(false); }} /></HubPopover>}
      </div>
      <div><Note text={t("meeting.handoff.context")} /><Note text={t("meeting.handoff.draftNote")} /></div>
      <DialogButtons>
        <HubButton title={t("common.cancel")} role="secondary" onPress={onCancel} />
        <HubButton title={confirmTitle(numbers.length)} isEnabled={numbers.length > 0} onPress={() => onConfirm(numbers, folder)} />
      </DialogButtons>
    </div>
  );
}
