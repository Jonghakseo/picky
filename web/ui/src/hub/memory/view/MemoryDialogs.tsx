/** One memory: reading it, and writing it (`PickyHubMemoryDetailDialog`, `PickyHubMemoryEditorDialog`). */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { hubTokens } from "../../../desktop/tokens/hub";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { px, useHub } from "../../components/environment";
import { HubTextArea, HubTextField, TEXT_INSETS } from "../../components/fields";
import { HubMiddleCut } from "../../components/fit";
import { HubMenuPicker } from "../../components/menus";
import { HubModalHeader, initialFocus } from "../../components/modal";
import { HubInlineStatus } from "../../components/states";
import { HubSwitch } from "../../components/toggles";
import { LabeledField } from "../../plugins/shared/parts";
import { DOT } from "../../plugins/shared/text";
import { canSaveDraft, draftScopes, LOCK_KINDS, lockDetail, lockTitle, MEMORY_TIERS, memoryPath, memoryTierTitle, NO_LOCKS, projectName, usageLine, type LockKind, type MemoryDraft, type MemoryEntry } from "../model/presentation";
import type { MemoryModel } from "../model/store";
import { TierBadge } from "./parts";

export function DetailDialog({ model, entry, onClose, onEdit, onDelete }: { model: MemoryModel; entry: MemoryEntry; onClose: () => void; onEdit: () => void; onDelete: () => void }): JSX.Element {
  const [isSaving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const { snapshot } = model.state.value;
  // Its locks change while this is open.
  const locks = snapshot?.entries.find(({ memoryId }) => memoryId === entry.memoryId)?.locks ?? NO_LOCKS;
  const usage = usageLine(entry);
  const path = snapshot && memoryPath(entry, snapshot.baseDir, model.home);
  const setLock = async (kind: LockKind, isOn: boolean): Promise<void> => {
    setSaving(true);
    setError(await model.setLock(entry, kind, isOn));
    setSaving(false);
  };
  return (
    <div class="hp-form hp-form-spaced">
      <HubModalHeader title={entry.title} meta={projectName(snapshot?.projects ?? [], entry.scope === "project" ? entry.projectId : null) + DOT + entry.topic} onClose={onClose} />
      <div class="hmem-tier"><TierBadge tier={entry.tier} /><span>{t("hub.memory.tier.hint.short")}</span></div>
      <div class="hb-card hmem-content hb-selectable" tabIndex={0}>{entry.content}</div>
      {usage && <p class="hp-small">{usage}</p>}
      <section class="hmem-locks">
        <h3>{t("hub.memory.locks.title")}</h3>
        <div class="hb-card">{LOCK_KINDS.map((kind) => <div key={kind} class="hmem-lock"><div><strong>{lockTitle(kind)}</strong><p>{lockDetail(kind)}</p></div><HubSwitch label={lockTitle(kind)} hint={lockDetail(kind)} isOn={locks[kind]} isEnabled={!isSaving} onChange={(isOn) => void setLock(kind, isOn)} /></div>)}</div>
        <p class="hp-small hb-tone-tertiary">{t("hub.memory.locks.note")}</p>
      </section>
      {error !== undefined && <HubInlineStatus tone="error" message={t("hub.memory.locks.error", error)} />}
      {path && <div class="hmem-path"><HubMiddleCut text={path} /></div>}
      <div class="hp-dialog-buttons"><HubButton title={t("hub.memory.delete.action")} icon="trash" role="danger" onPress={onDelete} /><span class="hp-space" /><HubButton title={t("hub.memory.edit")} icon="pencil" role="secondary" onPress={onEdit} /></div>
    </div>
  );
}

const CONTENT_HEIGHT = { least: 110, most: 220 } as const;

export function EditorDialog({ model, original, start, onClose }: { model: MemoryModel; original?: MemoryEntry; start: MemoryDraft; onClose: () => void }): JSX.Element {
  const { mainAgentName } = useHub();
  const [draft, setDraft] = useState(start);
  const [error, setError] = useState<string>();
  const [isSaving, setSaving] = useState(false);
  const [projects] = useState(() => model.state.peek().snapshot?.projects ?? []);
  const edit = (part: Partial<MemoryDraft>): void => setDraft({ ...draft, ...part });
  const canSave = canSaveDraft(draft) && !isSaving;
  const save = async (): Promise<void> => {
    if (!canSave) return;
    setError(undefined);
    setSaving(true);
    const failure = await model.save(draft, original);
    setSaving(false);
    if (failure === undefined) onClose();
    else setError(failure);
  };
  return (
    <div class="hp-form hp-form-spaced">
      <HubModalHeader title={original ? t("hub.memory.editor.editTitle") : t("hub.memory.editor.addTitle")} onClose={onClose} />
      <LabeledField title={t("hub.memory.editor.title")}><HubTextField label={t("hub.memory.editor.title")} value={draft.title} {...(original ? {} : { inputRef: initialFocus })} onInput={(title) => edit({ title })} /></LabeledField>
      <LabeledField title={t("hub.memory.editor.content")}><HubTextArea label={t("hub.memory.editor.content")} value={draft.content} placeholder={t("hub.memory.editor.content.placeholder", mainAgentName)} heights={[CONTENT_HEIGHT.least - TEXT_INSETS, CONTENT_HEIGHT.most - TEXT_INSETS]} {...(original ? { inputRef: initialFocus } : {})} onInput={(content) => edit({ content })} /></LabeledField>
      <div class="hmem-editor-menus">
        <LabeledField title={t("hub.memory.editor.scope")}><HubMenuPicker label={t("hub.memory.editor.scope")} options={draftScopes(projects, start)} value={draft.scope === "project" ? (draft.projectId ?? "") : ""} onChange={(id) => edit(id === "" ? { scope: "user", projectId: null } : { scope: "project", projectId: id })} /></LabeledField>
        <LabeledField title={t("hub.memory.editor.tier")}><HubMenuPicker label={t("hub.memory.editor.tier")} options={MEMORY_TIERS.map((tier) => ({ value: tier, title: memoryTierTitle(tier) }))} value={draft.tier} onChange={(tier) => edit({ tier })} /></LabeledField>
      </div>
      <p class="hp-small hb-tone-tertiary">{t("hub.memory.tier.hint")}</p>
      <LabeledField title={t("hub.memory.editor.topic")} hint={t("hub.memory.editor.topic.hint")}><div style={{ maxWidth: px(hubTokens.control.maximumFieldWidth) }}><HubTextField label={t("hub.memory.editor.topic")} value={draft.topic} placeholder="general" onInput={(topic) => edit({ topic })} /></div></LabeledField>
      {error !== undefined && <HubInlineStatus tone="error" message={error} />}
      <div class="hp-buttons hp-end"><HubButton title={t("common.cancel")} role="secondary" isEnabled={!isSaving} onPress={onClose} /><HubButton title={t("hub.memory.editor.save")} isBusy={isSaving} isEnabled={canSave} onPress={() => void save()} /></div>
    </div>
  );
}
