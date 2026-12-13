/**
 * New Pickle: pick a folder the Mac already knows (pinned, frequent, or recent). The phone
 * never browses the Mac's file system (docs/remote-pwa-plan.md "방 목록").
 *
 * Like the Mac's New popover (`PickyRecentPickleFolderPicker.swift`): choosing a folder creates the
 * Pickle; a folder that is the top of a git checkout has a "Start in a New Worktree" button, and every
 * row pins or unpins its folder. The group a Pickle starts in is the Mac's group `+` (which opens the
 * same popover for that group); the phone chooses it above the folders, so the flow stays one tap.
 */
import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import type { JSX } from "preact";
import type { RemoteDockGroup } from "../../../src/remote/protocol";
import { t } from "../app/i18n";
import { navigate } from "../app/navigation";
import { newPickleFailureKey } from "../app/new-pickle-failure";
import type { AppStore } from "../app/store";
import { BranchIcon, FolderIcon, PinIcon, PinSlashIcon, Spinner } from "../ui/icons";
import { fileName } from "../app/format";
import { onRadioGroupKeyDown, useDialog } from "../ui/use-dialog";
import { groupClass } from "../ui/group-color";
import { folderSections, pinFocusTarget, type PendingPin } from "../app/folder-sections";

export function NewPickleSheet({ store, onClose }: { store: AppStore; onClose: () => void }): JSX.Element {
  const busyPath = useSignal<string | undefined>(undefined);
  const pinBusyPath = useSignal<string | undefined>(undefined);
  const error = useSignal<string | undefined>(undefined);
  const chosenGroupId = useSignal<string | undefined>(undefined);
  const folders = store.folders.value;
  const { pinned, frequent, recent } = folderSections(folders);
  const repositories = new Set(folders.repositories ?? []);
  // Only the Host's own lists take a pin; before the app handed them over, the Host refuses every one.
  const pinnable = folders.pinnable === true;
  const groups = store.groups.value;
  // A group deleted on the Mac while the sheet is open is no longer offered, and nothing is created in it.
  const groupId = groups.some((group) => group.id === chosenGroupId.value) ? chosenGroupId.value : undefined;
  const dialog = useDialog<HTMLDivElement>({ onDismiss: onClose });
  const hasFolders = pinned.length + frequent.length + recent.length > 0;
  // A pinned or unpinned folder moves to another section, where its row is drawn anew: the pin button that had focus is gone.
  // Once the lists show the folder in its new section (before or after the command's answer), focus goes to its pin button there.
  const pendingPin = useRef<PendingPin | undefined>(undefined);
  useEffect(() => {
    const path = pinFocusTarget(pendingPin.current, folders);
    if (!path) return;
    pendingPin.current = undefined;
    [...(dialog.current?.querySelectorAll<HTMLButtonElement>("[data-pin-path]") ?? [])].find((item) => item.dataset.pinPath === path)?.focus();
  }, [folders]);

  async function create(cwd: string, newWorktree = false): Promise<void> {
    if (busyPath.value) return;
    busyPath.value = cwd;
    error.value = undefined;
    const result = await store.command({
      type: "pickle.create",
      cwd,
      ...(newWorktree ? { newWorktree: true } : {}),
      ...(groupId ? { dockGroupId: groupId } : {}),
    });
    busyPath.value = undefined;
    if (!result.ok) {
      error.value = t(newPickleFailureKey(result.error));
      return;
    }
    const sessionId = (result.data as { sessionId?: string } | undefined)?.sessionId;
    onClose();
    if (sessionId) navigate({ name: "room", roomId: sessionId });
  }

  async function setPinned(cwd: string, pin: boolean): Promise<void> {
    if (pinBusyPath.value) return;
    pinBusyPath.value = cwd;
    error.value = undefined;
    pendingPin.current = { path: cwd, pinned: pin };
    // The Host answers with its new lists, which come back as the room list's folders.
    const result = await store.command({ type: "pickle.folder.pin", cwd, pinned: pin });
    pinBusyPath.value = undefined;
    if (!result.ok) {
      pendingPin.current = undefined;
      error.value = result.error.code === "macOffline" ? t("remote.mac.offline.title") : t("remote.newPickle.pinFailed");
    }
  }

  const row = (path: string, isPinned: boolean): JSX.Element => (
    <FolderRow
      key={path}
      path={path}
      pinned={isPinned}
      busy={busyPath.value === path}
      pinBusy={pinBusyPath.value === path}
      onSelect={() => void create(path)}
      onWorktree={repositories.has(path) ? () => void create(path, true) : undefined}
      onTogglePin={pinnable ? () => void setPinned(path, !isPinned) : undefined}
    />
  );

  return (
    <div class="sheet-scrim" onClick={onClose}>
      <div
        class="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-pickle-title"
        ref={dialog}
        onClick={(event) => event.stopPropagation()}
      >
        <div class="sheet-head">
          <span class="sheet-title" id="new-pickle-title">{t("remote.roomList.newPickle")}</span>
          <button class="sheet-cancel tap-target" type="button" onClick={onClose}>
            {t("common.cancel")}
          </button>
        </div>
        <div class="sheet-body">
          {error.value && <div class="notice error" role="alert">{error.value}</div>}
          {/* Without a folder there is nothing to create in a group yet. */}
          {groups.length > 0 && hasFolders && (
            <GroupChoice groups={groups} chosen={groupId} onChoose={(id) => (chosenGroupId.value = id)} />
          )}
          {!hasFolders && (
            <div class="app-empty">
              <span class="app-empty-title">{t("remote.newPickle.empty")}</span>
            </div>
          )}
          {pinned.length > 0 && (
            <>
              <div class="folder-section-title">{t("remote.newPickle.pinned")}</div>
              {pinned.map((path) => row(path, true))}
            </>
          )}
          {frequent.length > 0 && (
            <>
              <div class="folder-section-title">{t("remote.newPickle.frequent")}</div>
              {frequent.map((path) => row(path, false))}
            </>
          )}
          {recent.length > 0 && (
            <>
              <div class="folder-section-title">{t("remote.newPickle.recent")}</div>
              {recent.map((path) => row(path, false))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Which dock group the new Pickle joins: none by default, as from the Mac dock's own `+`. */
function GroupChoice({ groups, chosen, onChoose }: { groups: RemoteDockGroup[]; chosen: string | undefined; onChoose: (id: string | undefined) => void }): JSX.Element {
  return (
    <>
      <div class="folder-section-title" id="new-pickle-group">{t("remote.newPickle.group")}</div>
      <div class="new-pickle-groups" role="radiogroup" aria-labelledby="new-pickle-group" onKeyDown={onRadioGroupKeyDown}>
        <button class="group-choice" type="button" role="radio" aria-checked={chosen === undefined} tabIndex={chosen === undefined ? 0 : -1} onClick={() => onChoose(undefined)}>
          {t("remote.newPickle.group.none")}
        </button>
        {groups.map((group) => (
          <button
            key={group.id}
            class={`group-choice ${groupClass(group.color)}`}
            type="button"
            role="radio"
            aria-checked={chosen === group.id}
            tabIndex={chosen === group.id ? 0 : -1}
            onClick={() => onChoose(group.id)}
          >
            <span class="group-swatch" aria-hidden="true" />
            <span class="group-choice-name">{group.name}</span>
          </button>
        ))}
      </div>
    </>
  );
}

function FolderRow({
  path,
  pinned,
  busy,
  pinBusy,
  onSelect,
  onWorktree,
  onTogglePin,
}: {
  path: string;
  pinned: boolean;
  busy: boolean;
  pinBusy: boolean;
  onSelect: () => void;
  /** Absent for a folder that is not the top of a git checkout: the row then has no worktree button, as on the Mac. */
  onWorktree: (() => void) | undefined;
  /** Absent while the Mac's folder lists cannot be changed from the phone: the row then has no pin button. */
  onTogglePin: (() => void) | undefined;
}): JSX.Element {
  const name = fileName(path);
  const pinLabel = t(pinned ? "dock.recentFolders.unpin" : "dock.recentFolders.pin");
  return (
    <div class="folder-row" aria-busy={busy}>
      <button class="folder-create" type="button" aria-label={t("dock.startPickleIn", name)} onClick={onSelect}>
        <span class="folder-icon">
          <FolderIcon size={18} />
        </span>
        <span class="folder-main">
          <span class="folder-name">{name}</span>
          {/* Cut from its start like the Mac's `truncationMode(.head)`; the path itself reads left to right, its leading `/` first. */}
          <span class="folder-path">
            <bdi dir="ltr">{path}</bdi>
          </span>
        </span>
        {busy && <Spinner />}
      </button>
      {onWorktree && (
        <button class="folder-action" type="button" aria-label={`${t("dock.recentFolders.startInWorktree")}: ${name}`} title={t("dock.recentFolders.startInWorktree.hint")} onClick={onWorktree}>
          <BranchIcon size={16} />
        </button>
      )}
      {/* aria-disabled, not disabled: a disabled button drops the keyboard focus it holds. The sheet ignores a second tap. */}
      {onTogglePin && (
        <button class="folder-action" type="button" data-pin-path={path} aria-label={`${pinLabel}: ${name}`} aria-busy={pinBusy} aria-disabled={pinBusy} onClick={onTogglePin}>
          {pinned ? <PinSlashIcon size={16} /> : <PinIcon size={16} />}
        </button>
      )}
    </div>
  );
}
