/** The rows of one tab (`PickyHubInboxList`, `PickyHubInboxRow`). The list has the keyboard, the open row is marked in it. */
import type { JSX } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import type { InboxItemSummary } from "@src/domain/inbox";
import { Icon, type SymbolName } from "../../icon/Icon";
import { t } from "../../i18n";
import { HubMenu, menuPoint, type HubMenuItem } from "../components/menu";
import type { PopoverPoint } from "../components/popover";
import { counted } from "../dashboard/counted";
import { adjacentId, REMINDERS, reminderAt, rowTime, stateAction } from "./presentation";

export interface RowActions {
  setDone(item: InboxItemSummary, done: boolean): void;
  remove(item: InboxItemSummary): void;
  copyLink(item: InboxItemSummary): void;
  remind(item: InboxItemSummary, at: number): void;
}
export interface ItemListProps {
  items: readonly InboxItemSummary[];
  selectedId: string | undefined;
  label: string;
  now: number;
  sourceOf: (item: InboxItemSummary) => string;
  /** A handled item and a briefing have no reminder. */
  canRemind: (item: InboxItemSummary) => boolean;
  onSelect: (id: string) => void;
  actions: RowActions;
}

const QuickButton = ({ title, icon, onPress }: { title: string; icon: SymbolName; onPress: () => void }): JSX.Element => <button type="button" tabIndex={-1} aria-label={title} title={title} onClick={(event) => { event.stopPropagation(); onPress(); }}><Icon name={icon} size={12} /></button>;

function rowMenu(item: InboxItemSummary, canRemind: boolean, actions: RowActions): HubMenuItem[] {
  const { done, title } = stateAction(item.state);
  return [
    { title, onSelect: () => actions.setDone(item, done) },
    ...(canRemind ? [{ title: t(item.state === "scheduled" ? "hub.inbox.action.changeTime" : "hub.inbox.action.remind"), items: REMINDERS.map(({ days, titleKey }) => ({ title: t(titleKey), onSelect: () => actions.remind(item, reminderAt(days, Date.now())) })) }] : []),
    { title: t("hub.inbox.action.copyLink"), onSelect: () => actions.copyLink(item) },
    "divider",
    { title: t("hub.inbox.action.delete"), isDestructive: true, onSelect: () => actions.remove(item) },
  ];
}

export function ItemList({ items, selectedId, label, now, sourceOf, canRemind, onSelect, actions }: ItemListProps): JSX.Element {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ item: InboxItemSummary; place: PopoverPoint }>();
  const selected = items.find((item) => item.id === selectedId);
  useEffect(() => { box.current!.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" }); }, [selectedId]);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const next = adjacentId(items.map((item) => item.id), selectedId, event.key === "ArrowDown");
      if (next === undefined) return;
      onSelect(next);
      // By its place on the keyboard: with the Korean layout, or while its input method composes, the key has another name.
    } else if (selected && event.code === "KeyE") actions.setDone(selected, stateAction(selected.state).done);
    else if (selected && (event.key === "Delete" || event.key === "Backspace")) actions.remove(selected);
    else return;
    event.preventDefault();
  };
  const openMenu = (item: InboxItemSummary) => (event: MouseEvent): void => {
    event.stopPropagation();
    setMenu({ item, place: menuPoint(event) });
  };
  return (
    <div
      ref={box} class="hin-list hb-focus" role="listbox" aria-keyshortcuts="E Delete" aria-label={label} tabIndex={0} {...(selected ? { "aria-activedescendant": `${id}-${selected.id}` } : {})} onKeyDown={onKeyDown}
      onContextMenu={(event) => {
        const row = box.current!.querySelector("[aria-selected=true]")?.getBoundingClientRect();
        event.preventDefault();
        if (selected && row) setMenu({ item: selected, place: { x: row.x + 24, y: row.y + row.height / 2 } });
      }}
    >
      {items.map((item) => {
        const { done, icon, title } = stateAction(item.state);
        const [source, time, isNew] = [sourceOf(item), rowTime(item, now), item.state === "new"];
        const attachments = item.attachmentCount > 0 ? counted("hub.inbox.attachments.count.one", "hub.inbox.attachments.count.other", item.attachmentCount) : undefined;
        return (
          <div
            key={item.id} id={`${id}-${item.id}`} class="hin-row" role="option" aria-selected={item.id === selectedId} aria-label={[isNew && t("hub.inbox.row.new"), item.title, source, attachments, time].filter(Boolean).join(", ")} data-state={item.state}
            onClick={() => { onSelect(item.id); box.current!.focus({ preventScroll: true }); }} onContextMenu={openMenu(item)}
          >
            <i />
            <strong>{item.title}</strong>
            <span class="hin-row-meta">
              <span>{source}</span>
              {item.attachmentCount > 0 && <span class="hin-row-files"><Icon name="paperclip" size={11} />{item.attachmentCount}</span>}
              <time>{item.state === "scheduled" && item.deliverAt !== undefined && <Icon name="clock" size={11} />}{time}</time>
              <span class="hin-row-actions"><QuickButton title={title} icon={icon} onPress={() => actions.setDone(item, done)} /><QuickButton title={t("hub.inbox.action.delete")} icon="trash" onPress={() => actions.remove(item)} /></span>
            </span>
          </div>
        );
      })}
      {menu && <HubMenu key={menu.item.id} anchor={menu.place} label={menu.item.title} items={rowMenu(menu.item, canRemind(menu.item), actions)} onClose={() => setMenu(undefined)} />}
    </div>
  );
}
