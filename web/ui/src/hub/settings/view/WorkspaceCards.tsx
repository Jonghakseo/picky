/** Settings > Pickles and workspace: folders and the archive. */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { t } from "../../../i18n";
import { HubGlyphButton } from "../../components/buttons";
import { HubCaption, HubDisclosureRow, HubSettingsCard, HubSettingsRow, HubStatusText } from "../../components/cards";
import { DELETE_ARMED_MS } from "../../constants";
import { useEditor } from "../editor";
import { PICKLE_FOLDER_FIELD } from "../model/changes";
import { cutMiddle } from "../model/paths";
import { PathRow, SavedSection, SwitchRow } from "./parts";

function FolderRow({ title, detail, folders, actionTitle, onRemove }: { title: string; detail: string; folders: readonly string[]; actionTitle: string; onRemove: (path: string) => void }): JSX.Element {
  return (
    <HubSettingsRow title={title} detail={detail}>
      {folders.length === 0 ? <HubStatusText text={t("hub.settings.folders.empty")} /> : (
        <ul class="hs-folders">
          {folders.map((path) => {
            const [head, tail] = cutMiddle(path);
            return <li key={path}><span class="hs-path hb-selectable" title={path}><span>{head}</span><span>{tail}</span></span><HubGlyphButton icon="xmark" label={`${actionTitle}: ${path}`} onPress={() => onRemove(path)} /></li>;
          })}
        </ul>
      )}
    </HubSettingsRow>
  );
}

/** Deleting takes two presses; the second one within 4 seconds, and any other press takes it back. */
function ArchivedList(): JSX.Element {
  const { data: { archived, archiveError }, actions } = useEditor();
  const [armed, setArmed] = useState<string>();
  useEffect(() => {
    if (armed === undefined) return;
    const timer = setTimeout(() => setArmed(undefined), DELETE_ARMED_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <div class="hs-archive">
      {archiveError !== undefined && <HubCaption text={archiveError} tone="danger" />}
      <ul>
        {archived.map(({ id, title, folder }) => (
          <li key={id} onClick={() => armed !== id && setArmed(undefined)}>
            <span class="hs-archive-title hb-cut">{title ?? id}</span>
            {folder && <span class="hs-archive-folder hb-cut">{folder}</span>}
            <span class="hs-archive-actions">
              <button type="button" class="hs-archive-restore hb-focus" aria-label={t("hud.archive.restore.accessibility")} onClick={() => { setArmed(undefined); actions.restorePickle(id); }}>{t("hud.archivedList.restore")}</button>
              <button type="button" class="hs-archive-delete hb-focus" data-armed={armed === id || undefined} aria-label={armed === id ? t("hud.archive.confirmDelete.accessibility") : t("hud.archive.delete.accessibility")} title={t("hud.archive.delete.accessibility")} onClick={(event) => {
                event.stopPropagation();
                if (armed === id) {
                  setArmed(undefined);
                  actions.deletePickle(id);
                } else setArmed(id);
              }}>{armed === id ? t("hud.archivedList.confirmDelete") : t("hud.archivedList.delete")}</button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function WorkspaceCards(): JSX.Element {
  const { data: { app, core, folders, archived }, actions, save } = useEditor();
  // Folded again each time the page is built.
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <SavedSection section="pickle">
        <HubSettingsCard title={t("hub.settings.folders.title")}>
          <PathRow section="pickle" field={PICKLE_FOLDER_FIELD} kind="pickleFolder" title={t("settings.field.defaultCwd")} detail={t("settings.field.defaultCwd.detail")} placeholder="~/" saved={core["pickleAgent.defaultCwd"]} />
          <FolderRow title={t("hub.settings.pinnedFolders")} detail={t("hub.settings.pinnedFolders.detail")} folders={folders.pinned} actionTitle={t("hub.settings.pinnedFolders.unpin")} onRemove={actions.unpinFolder} />
          <FolderRow title={t("hub.settings.recentFolders")} detail={t("hub.settings.recentFolders.detail")} folders={folders.recent} actionTitle={t("hub.settings.recentFolders.remove")} onRemove={actions.removeRecentFolder} />
        </HubSettingsCard>
      </SavedSection>
      <HubSettingsCard title={t("hub.settings.archive.title")}>
        <SwitchRow title={t("settings.pickle.archiveAutoDelete.toggle")} detail={t("settings.pickle.archiveAutoDelete.note")} isOn={app.archivedPickleAutoDeleteEnabled} onChange={(isOn) => void save({ app: [{ path: ["archivedPickleAutoDeleteEnabled"], value: isOn }] })} />
        {archived.length > 0 && <HubDisclosureRow title={t("hub.settings.archive.list", archived.length)} isExpanded={isOpen} onToggle={setOpen}><ArchivedList /></HubDisclosureRow>}
      </HubSettingsCard>
    </>
  );
}
