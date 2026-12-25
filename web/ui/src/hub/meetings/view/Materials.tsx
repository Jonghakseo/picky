/** Links Picky read and texts the user wrote, for the briefing and the notes (`PickyHubMeetingMaterialsSection`). */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, Spinner } from "../../components/buttons";
import { HubTextArea } from "../../components/fields";
import { HubMiddleCut } from "../../components/fit";
import { HubMarkdown } from "../../markdown/HubMarkdown";
import { useMeetings, useSelected } from "../context";
import { canReadAgain, canRemove, hasUserText, isTooLong, materialFailure, materialMeta, symbolOf } from "../model/materials";
import type { MeetingMaterial } from "../types";
import { Label, Note, SmallLink } from "./parts";

/** A box for a link or a text. It stays, with its words, until the Host took them. */
function TextForm({ initial, placeholder, note, confirm, onSave, onClose }: { initial: string; placeholder: string; note?: string; confirm: string; onSave: (text: string) => Promise<boolean>; onClose: () => void }): JSX.Element {
  const [text, setText] = useState(initial);
  const [isSaving, setSaving] = useState(false);
  const isOver = isTooLong(text);
  const save = (): void => {
    if (isSaving) return;
    setSaving(true);
    void onSave(text.trim()).then((went) => {
      setSaving(false);
      if (went) onClose();
    });
  };
  return (
    <div class="hm-material-form">
      <HubTextArea focusKey={0} label={placeholder} placeholder={placeholder} lines={[2, 10]} value={text} onInput={setText} onCancel={onClose} />
      {isOver ? <Note text={t("hub.meetings.materials.tooLong")} tone="warning" /> : note && <Note text={note} />}
      <div class="hm-editor-buttons">
        <HubButton title={confirm} isBusy={isSaving} isEnabled={text.trim() !== "" && !isOver} onPress={save} />
        <HubButton title={t("common.cancel")} role="secondary" onPress={onClose} />
      </div>
    </div>
  );
}

function Row({ material }: { material: MeetingMaterial }): JSX.Element {
  const { actions, attempt } = useMeetings();
  const { meeting } = useSelected();
  const [isOpen, setOpen] = useState(false);
  const [isWriting, setWriting] = useState(false);
  const { id, state, url, text = "" } = material;
  const [isRead, isOwn] = [state === "read", hasUserText(material)];
  const face = (
    <>
      <Icon name={symbolOf(material)} size={13} />
      <span class="hm-material-text">
        <HubMiddleCut lines={2} class="hm-material-title" text={material.title} />
        <span class="hm-material-meta">{materialMeta(material, Date.now())}</span>
        {state === "failed" && <span class="hm-material-failure"><Icon name="exclamationmark.triangle.fill" size={10} />{materialFailure(material)}</span>}
      </span>
      {state === "reading" && <span class="hm-material-reading"><Spinner size={10} />{t("hub.meetings.materials.reading")}</span>}
      {isRead && <Icon name={isOpen && !isWriting ? "chevron.down" : "chevron.right"} size={10} class="hm-material-fold" />}
    </>
  );
  const links = (
    <div class="hm-material-links">
      {state === "failed" && <SmallLink title={t("hub.meetings.materials.paste")} onPress={() => setWriting(true)} />}
      {isOwn && <SmallLink title={t("hub.meetings.document.edit")} onPress={() => setWriting(true)} />}
      {isRead && url !== undefined && <SmallLink title={t("hub.meetings.materials.open")} isQuiet={isOwn} onPress={() => actions.openLink(url)} />}
      {canReadAgain(material) && <SmallLink title={t("hub.meetings.materials.readAgain")} isQuiet onPress={() => void attempt(undefined, () => actions.rereadMaterial(meeting.id, id))} />}
      {canRemove(material) && <SmallLink title={t("hub.meetings.materials.remove")} isQuiet onPress={() => void attempt(undefined, () => actions.removeMaterial(meeting.id, id))} />}
    </div>
  );
  const save = async (next: string): Promise<boolean> => {
    const went = await attempt("materials", () => actions.setMaterialText(meeting.id, id, next));
    if (went) setOpen(true);
    return went;
  };
  return (
    <li class="hm-material">
      {isRead && !isWriting ? <button type="button" class="hm-material-face hb-focus" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>{face}</button> : <div class="hm-material-face">{face}</div>}
      {isWriting ? <TextForm initial={isOwn ? text : ""} placeholder={t("hub.meetings.materials.textPlaceholder")} {...(url === undefined ? {} : { note: t("hub.meetings.materials.pasteNote") })} confirm={t("common.save")} onSave={save} onClose={() => setWriting(false)} />
        : state === "failed" ? links
          : isRead && isOpen && <div class="hm-material-detail">{!isOwn && <Label text={t("hub.meetings.materials.summaryLabel")} />}<HubMarkdown markdown={text} onOpenLink={actions.openLink} />{links}</div>}
    </li>
  );
}

export function Materials({ materials }: { materials: readonly MeetingMaterial[] }): JSX.Element {
  const { actions, attempt } = useMeetings();
  const { meeting } = useSelected();
  const [isAdding, setAdding] = useState(false);
  const isEmpty = materials.length === 0;
  return (
    <section class="hm-document" data-kind="materials">
      <header><Label text={t("hub.meetings.materials.title")} />{!isEmpty && !isAdding && <SmallLink title={t("hub.meetings.materials.add")} onPress={() => setAdding(true)} />}</header>
      {isEmpty && !isAdding && <><Note text={t("hub.meetings.materials.hint")} /><HubButton title={t("hub.meetings.materials.addFirst")} role="secondary" icon="plus" onPress={() => setAdding(true)} /></>}
      {!isEmpty && <ul class="hm-panel hm-materials">{materials.map((material) => <Row key={material.id} material={material} />)}</ul>}
      {isAdding && <TextForm initial="" placeholder={t("hub.meetings.materials.placeholder")} note={t("hub.meetings.materials.addNote")} confirm={t("hub.meetings.materials.add")} onSave={(content) => attempt("materials", () => actions.addMaterial(meeting.id, content))} onClose={() => setAdding(false)} />}
    </section>
  );
}
