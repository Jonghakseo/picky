/**
 * The conversation menu behind the header's ellipsis, and the rename sheet it opens.
 *
 * Source: Picky/HUD/Conversation/PickyConversationMenu.swift (items and when each is enabled) and
 * Picky/HUD/Conversation/PickyHUDArchivedSessionsListView.swift (delete asks twice). "Copy resume command" and "Sync from Pi"
 * are not here: both are about a Pi terminal on the Mac. "Rewind" opens the room's `RewindSheet`.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";

import type { RemoteError } from "@src/remote/protocol";
import { useDialog } from "@ui/use-dialog";
import { stopInsideMenu } from "./composer/sheet-anchor";
import { t } from "@ui/room/i18n";
import { checkRenameTitle, DELETE_ARM_MS, renameChangesTitle, type RoomMenuAvailability } from "@ui/room/policy/room-menu";

export type NotifyTarget = "main" | "macos" | "marksUnread";

export interface RoomMenuProps {
  /** An archived Pickle's menu offers restore and delete instead of the running-Pickle items. */
  archived: boolean;
  availability: RoomMenuAvailability;
  notifyMain: boolean;
  notifyMacOS: boolean;
  /** "Mark as unread when complete": the opposite of the daemon's `muteCompletionUnread`. */
  marksUnread: boolean;
  /** The Mac is not reachable, so no item would do anything. */
  disabled: boolean;
  /** This device's pushes for the room are off. Missing when the gateway cannot turn them off: no item then. */
  pushMuted?: boolean;
  /** The phone has no connection to the gateway, which keeps the muted rooms. */
  offline: boolean;
  onTogglePushMuted: () => void;
  onRename: () => void;
  onDuplicate: () => void;
  onRewind: () => void;
  onCompact: () => void;
  onStop: () => void;
  onArchive: () => void;
  onToggleNotify: (target: NotifyTarget, enabled: boolean) => void;
  /** Resolves true when the Pickle was deleted. */
  onDelete: () => Promise<boolean>;
  onDismiss: () => void;
}

export function RoomMenu(props: RoomMenuProps): JSX.Element {
  const dialog = useDialog<HTMLDivElement>({ onDismiss: props.onDismiss });
  const { availability, disabled } = props;
  return (
    <div class="sheet-backdrop is-top" onClick={props.onDismiss}>
      <div class="room-menu-anchor" onClick={stopInsideMenu}>
        <div class="room-menu" role="dialog" aria-modal="true" aria-label={t("hud.header.menu.accessibilityLabel")} ref={dialog}>
          {props.archived ? null : (
            <>
              <div class="settings-section">{t("hud.menu.section.settings")}</div>
              <ToggleRow title={t("hud.menu.notifyMainOnCompletion")} on={props.notifyMain} disabled={disabled} onToggle={() => props.onToggleNotify("main", !props.notifyMain)} />
              <ToggleRow title={t("hud.menu.notifyMacOSOnCompletion")} on={props.notifyMacOS} disabled={disabled} onToggle={() => props.onToggleNotify("macos", !props.notifyMacOS)} />
              <ToggleRow title={t("hud.menu.marksUnreadOnCompletion")} on={props.marksUnread} disabled={disabled} onToggle={() => props.onToggleNotify("marksUnread", !props.marksUnread)} />
              {props.pushMuted === undefined ? null : <PushMuteRow muted={props.pushMuted} disabled={props.offline} onPress={props.onTogglePushMuted} />}
              <div class="settings-divider" role="separator" />
            </>
          )}
          <div class="settings-section">{t("hud.menu.section.session")}</div>
          <ActionRow title={t("remote.room.menu.rename")} disabled={disabled} onPress={props.onRename} />
          <ActionRow title={t("hud.menu.duplicate")} disabled={disabled || !availability.duplicate} onPress={props.onDuplicate} />
          {props.archived ? null : (
            <>
              <ActionRow title={t("hud.menu.rewind")} disabled={disabled || !availability.rewind} onPress={props.onRewind} />
              <ActionRow title={t("hud.menu.compact")} disabled={disabled || !availability.compact} onPress={props.onCompact} />
              <ActionRow title={t("hud.menu.stopSession")} detail={t("hud.menu.stopSession.help")} disabled={disabled || !availability.stop} onPress={props.onStop} />
            </>
          )}
          <ActionRow title={t(props.archived ? "hud.archivedList.restore" : "hud.menu.archive")} disabled={disabled} onPress={props.onArchive} />
          {props.archived ? <DeleteRow disabled={disabled} onDelete={props.onDelete} /> : null}
        </div>
      </div>
    </div>
  );
}

export interface MainRoomMenuProps {
  /** Offer "New conversation" (the gateway takes `main.new`). */
  newConversation: boolean;
  /** See `RoomMenuProps.pushMuted`. */
  pushMuted?: boolean;
  /** The Mac is not reachable: a new conversation could not start. */
  disabled: boolean;
  offline: boolean;
  onNewConversation: () => void;
  onTogglePushMuted: () => void;
  onDismiss: () => void;
}

/**
 * The Picky room's menu: only what the phone can do for the main conversation, as Telegram's `/new` and this device's pushes.
 * The Mac's conversation menu (Picky/Hub/Pages/PickyHubConversationPage.swift) also renames Picky and copies a Pi command, which
 * are the Mac's.
 */
export function MainRoomMenu(props: MainRoomMenuProps): JSX.Element {
  const dialog = useDialog<HTMLDivElement>({ onDismiss: props.onDismiss });
  return (
    <div class="sheet-backdrop is-top" onClick={props.onDismiss}>
      <div class="room-menu-anchor" onClick={stopInsideMenu}>
        <div class="room-menu" role="dialog" aria-modal="true" aria-label={t("hud.header.menu.accessibilityLabel")} ref={dialog}>
          {props.pushMuted === undefined ? null : (
            <>
              <div class="settings-section">{t("hud.menu.section.settings")}</div>
              <PushMuteRow muted={props.pushMuted} disabled={props.offline} onPress={props.onTogglePushMuted} />
            </>
          )}
          {props.newConversation ? (
            <>
              {props.pushMuted === undefined ? null : <div class="settings-divider" role="separator" />}
              <div class="settings-section">{t("hud.menu.section.session")}</div>
              <ActionRow title={t("messages.newSession")} disabled={props.disabled} onPress={props.onNewConversation} />
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** This device's pushes for the room: says what a press does, and that it is this device only. */
function PushMuteRow({ muted, disabled, onPress }: { muted: boolean; disabled: boolean; onPress: () => void }): JSX.Element {
  return (
    <ActionRow
      title={t(muted ? "remote.room.menu.pushUnmute" : "remote.room.menu.pushMute")}
      detail={t("remote.room.menu.pushMute.detail")}
      disabled={disabled}
      onPress={onPress}
    />
  );
}

function ActionRow({ title, detail, disabled, onPress }: { title: string; detail?: string; disabled: boolean; onPress: () => void }): JSX.Element {
  return (
    <button class="settings-row menu-action" type="button" disabled={disabled} onClick={onPress}>
      <span class="settings-row-text">
        <span class="settings-row-title">{title}</span>
        {detail ? <span class="settings-row-detail">{detail}</span> : null}
      </span>
    </button>
  );
}

function ToggleRow({ title, on, disabled, onToggle }: { title: string; on: boolean; disabled: boolean; onToggle: () => void }): JSX.Element {
  return (
    <button class="settings-row is-toggle menu-action" type="button" role="switch" aria-checked={on} disabled={disabled} onClick={onToggle}>
      <span class="settings-row-text">
        <span class="settings-row-title">{title}</span>
      </span>
      <span class={`switch${on ? " is-on" : ""}`} aria-hidden="true">
        <span class="switch-knob" />
      </span>
    </button>
  );
}

/** The first press arms the row for a few seconds, the second deletes for good. */
function DeleteRow({ disabled, onDelete }: { disabled: boolean; onDelete: () => Promise<boolean> }): JSX.Element {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function press(): Promise<void> {
    if (busy) return;
    if (!armed) {
      setArmed(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setArmed(false), DELETE_ARM_MS);
      return;
    }
    window.clearTimeout(timer.current);
    setBusy(true);
    const deleted = await onDelete();
    // A deleted room is gone; a refused deletion leaves the row ready for another try.
    if (!deleted) {
      setBusy(false);
      setArmed(false);
    }
  }

  return (
    <button
      class={`settings-row menu-action is-destructive${armed ? " is-armed" : ""}`}
      type="button"
      disabled={disabled}
      aria-busy={busy}
      aria-label={armed ? t("hud.archive.confirmDelete.accessibility") : undefined}
      onClick={() => void press()}
    >
      <span class="settings-row-text">
        <span class="settings-row-title">{t(armed ? "remote.room.menu.confirmDelete" : "hud.archivedList.delete")}</span>
      </span>
    </button>
  );
}

export interface RenameSheetProps {
  title: string;
  /** Resolves null when the name was saved, else why not. */
  onSave: (title: string) => Promise<RemoteError | null>;
  onDismiss: () => void;
}

export function RenameSheet({ title, onSave, onDismiss }: RenameSheetProps): JSX.Element {
  const dialog = useDialog<HTMLDivElement>({ onDismiss, initialFocus: ".rename-input" });
  const [value, setValue] = useState(title);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const check = checkRenameTitle(value);
  const canSave = renameChangesTitle(title, check) && !busy;

  async function save(event: Event): Promise<void> {
    event.preventDefault();
    if (!check.ok || !canSave) return;
    setBusy(true);
    setError(null);
    const failure = await onSave(check.title);
    setBusy(false);
    if (failure) setError(failure.code === "macOffline" ? t("remote.room.composer.macOffline") : t("hud.actionFailure.rename"));
  }

  return (
    <div class="sheet-backdrop is-centered" onClick={onDismiss}>
      {/* The dialog role sits on a wrapper: ARIA in HTML allows a form only search, none or presentation. */}
      <div
        class="rename-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rename-title"
        ref={dialog}
        onClick={(event: MouseEvent) => event.stopPropagation()}
      >
        <form class="rename-form" onSubmit={(event) => void save(event)}>
          <p class="rename-title" id="rename-title">{t("remote.room.menu.rename")}</p>
          <input
            class="rename-input"
            type="text"
            value={value}
            aria-label={t("hud.header.title.accessibilityLabel")}
            aria-invalid={value.length > 0 && !check.ok}
            autocomplete="off"
            enterkeyhint="done"
            onInput={(event) => {
              setValue(event.currentTarget.value);
              setError(null);
            }}
          />
          {value.length > 0 && !check.ok ? (
            <p class="rename-note is-error" role="alert">{t("hud.rename.error.invalidName")}</p>
          ) : error ? (
            <p class="rename-note is-error" role="alert">{error}</p>
          ) : null}
          <div class="rename-actions">
            <button class="q-btn is-secondary" type="button" onClick={onDismiss}>
              {t("common.cancel")}
            </button>
            <button class="q-btn is-primary" type="submit" disabled={!canSave} aria-busy={busy}>
              {t("common.save")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
