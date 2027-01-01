/**
 * The wide layout's keyboard sheets: the quick switcher (⌘K, Ctrl+K off Apple systems) and the shortcut list (`?`).
 * Loaded the first time one opens (App.tsx), so the first load does not carry them; their styles live in wide.css.
 *
 * The switcher searches with the room list's own rules (app/room-filter.ts `quickSwitchRooms`): nothing goes to the
 * Mac, archived matches come last and say so, and a Korean syllable still being built is left out until it is settled.
 */
import { roomPreviewText } from "../room/policy/presentation-copy";
import { useState } from "preact/hooks";
import type { JSX } from "preact";
import { t } from "../app/i18n";
import { navigate } from "../app/navigation";
import { quickSwitchRooms } from "../app/room-filter";
import { movedIndex, quickSwitchKeyLabel } from "../app/shortcuts";
import type { AppStore } from "../app/store";
import { ArchiveIcon, SearchIcon } from "../ui/icons";
import { useDialog } from "../ui/use-dialog";
import { RoomAvatar } from "./RoomListScreen";

export type KeyboardSheetKind = "quickSwitch" | "help";

export interface KeyboardSheetProps {
  kind: KeyboardSheetKind;
  store: AppStore;
  apple: boolean;
  /** `/` and `?` are on (app/keyboard-prefs.ts); the list marks them off otherwise. */
  singleKeys: boolean;
  onClose: () => void;
}

export function KeyboardSheet({ kind, store, apple, singleKeys, onClose }: KeyboardSheetProps): JSX.Element {
  return kind === "quickSwitch" ? (
    <QuickSwitcher store={store} onClose={onClose} />
  ) : (
    <ShortcutHelp apple={apple} singleKeys={singleKeys} onClose={onClose} />
  );
}

function QuickSwitcher({ store, onClose }: { store: AppStore; onClose: () => void }): JSX.Element {
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const [active, setActive] = useState(0);
  const dialog = useDialog<HTMLDivElement>({ onDismiss: onClose, initialFocus: ".list-search-input" });
  const rows = quickSwitchRooms(store.rooms.value, store.groups.value, query, composing);
  const current = Math.min(active, rows.length - 1);

  const open = (roomId: string): void => {
    onClose();
    navigate({ name: "room", roomId });
    document.querySelector(`.wide-list .room-row[data-room-id="${CSS.escape(roomId)}"]`)?.scrollIntoView({ block: "nearest" });
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    // Arrows and Return belong to the input method while it is building a syllable.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = movedIndex(current, rows.length, event.key === "ArrowDown" ? 1 : -1);
      setActive(next);
      document.getElementById(`qs-option-${next}`)?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      const row = rows[current];
      if (row) open(row.room.id);
    }
  };

  return (
    <div class="sheet-scrim is-top" onClick={onClose}>
      <div
        class="sheet quick-switch"
        role="dialog"
        aria-modal="true"
        aria-label={t("remote.shortcuts.quickSwitch")}
        ref={dialog}
        onClick={(event) => event.stopPropagation()}
      >
        <div class="list-search">
          <div class="list-search-field">
            <SearchIcon size={14} class="list-search-icon" />
            <input
              class="list-search-input"
              type="text"
              role="combobox"
              aria-expanded="true"
              aria-controls="qs-list"
              aria-activedescendant={rows.length > 0 ? `qs-option-${current}` : undefined}
              aria-label={t("remote.shortcuts.quickSwitch")}
              placeholder={t("remote.roomList.search.placeholder")}
              autoComplete="off"
              autoCorrect="off"
              spellcheck={false}
              value={query}
              onInput={(event) => {
                setQuery(event.currentTarget.value);
                setActive(0);
              }}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={(event) => {
                setComposing(false);
                setQuery(event.currentTarget.value);
              }}
              onKeyDown={onKeyDown}
            />
          </div>
        </div>
        <ul class="qs-list" id="qs-list" role="listbox" aria-label={t("remote.shortcuts.quickSwitch")}>
          {rows.map(({ room, archived }, index) => (
            <li
              key={room.id}
              id={`qs-option-${index}`}
              class="room-row qs-row"
              role="option"
              aria-selected={index === current}
              onMouseMove={() => index !== current && setActive(index)}
              onClick={() => open(room.id)}
            >
              <RoomAvatar room={room} scheduled={false} />
              <span class="row-main">
                <span class="row-top">
                  <span class="row-title">{room.title}</span>
                  {archived && (
                    <span class="row-archived">
                      <ArchiveIcon size={11} />
                      <span>{t("remote.roomList.archived")}</span>
                    </span>
                  )}
                </span>
                {roomPreviewText(room) ? (
                  <span class="row-bottom">
                    <span class="row-summary">{roomPreviewText(room)}</span>
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
        {rows.length === 0 && (
          <div class="list-empty" role="status">
            <span class="list-empty-title">{t("remote.roomList.search.empty")}</span>
          </div>
        )}
      </div>
    </div>
  );
}

/** Apple systems print modifier symbols; elsewhere their names, as the keys are labelled there. */
function keys(apple: boolean, ...parts: string[]): string {
  if (apple) return parts.join("");
  const names: Record<string, string> = { "⌥": "Alt+", "⇧": "Shift+", "↵": "Enter" };
  return parts.map((part) => names[part] ?? part).join("");
}

function ShortcutHelp({ apple, singleKeys, onClose }: { apple: boolean; singleKeys: boolean; onClose: () => void }): JSX.Element {
  const off = singleKeys ? "" : ` (${t("remote.shortcuts.off")})`;
  const dialog = useDialog<HTMLDivElement>({ onDismiss: onClose });
  const anywhere: [string, string][] = [
    [quickSwitchKeyLabel(apple), t("remote.shortcuts.quickSwitch")],
    [`${keys(apple, "⌥", "↑")} ${keys(apple, "⌥", "↓")}`, t("remote.shortcuts.neighbour")],
    ["/", t("remote.shortcuts.focusComposer") + off],
    ["?", t("remote.shortcuts.help") + off],
    ["Esc", t("remote.shortcuts.close")],
  ];
  const composer: [string, string][] = [
    [keys(apple, "↵"), t("hud.composer.submit.send")],
    [keys(apple, "⇧", "↵"), t("remote.shortcuts.newLine")],
    [keys(apple, "⌥", "↵"), t("remote.shortcuts.sendAfterReply")],
    ["↑ ↓", t("remote.shortcuts.history")],
    ["Tab", t("remote.shortcuts.complete")],
  ];
  return (
    <div class="sheet-scrim" onClick={onClose}>
      <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="shortcut-help-title" ref={dialog} onClick={(event) => event.stopPropagation()}>
        <div class="sheet-head">
          <span class="sheet-title" id="shortcut-help-title">
            {t("settings.section.shortcuts.title")}
          </span>
          <button class="sheet-cancel tap-target" type="button" onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
        <div class="sheet-body shortcut-help">
          <ShortcutGroup title={t("remote.shortcuts.anywhere")} rows={anywhere} />
          <ShortcutGroup title={t("remote.shortcuts.composer")} rows={composer} />
        </div>
      </div>
    </div>
  );
}

function ShortcutGroup({ title, rows }: { title: string; rows: [string, string][] }): JSX.Element {
  return (
    <section>
      <h3>{title}</h3>
      <dl>
        {rows.map(([key, label]) => (
          <div key={key}>
            <dt>
              <kbd>{key}</kbd>
            </dt>
            <dd>{label}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
