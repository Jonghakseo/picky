/** The dialogs of a conversation with a persona. They draw and report; `virtual-flow.tsx` runs them (`PickyHubVirtualMeetingSheets.swift`). */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { t } from "../../../i18n";
import { HubButton, HubTextLink } from "../../components/buttons";
import { HubTextArea, HubTextField } from "../../components/fields";
import { HubDialogBody, HubModalHeader } from "../../components/modal";
import { HubInlineStatus } from "../../components/states";
import { HubCheckbox } from "../../components/toggles";
import { choiceLine, isPersonaListFull, modeHint, modeName, NO_PERSONA_NAME, personaInput, personaLimitLine, personaLine, startArguments, tooLong, type LimitedField, type PersonaChoice, type StartDraft } from "../model/virtual";
import type { MeetingPersona, PersonaInput, StartArguments } from "../types";
import { Field, FocusedArea, Note, QuietIconButton, Segments } from "./parts";

/** Why a button is off: the box above holds too much. */
function Limit({ text, field }: { text: string; field: LimitedField }): JSX.Element | null {
  const reason = tooLong(text, field);
  return reason ? <Note text={reason} tone="danger" /> : null;
}

function Personas({ draft, personas, isStarting, onChoose, onManage }: { draft: StartDraft; personas: readonly MeetingPersona[]; isStarting: boolean; onChoose: (choice: PersonaChoice) => void; onManage: () => void }): JSX.Element {
  const line = choiceLine(draft.choice, personas);
  const { choice } = draft;
  const chip = (key: string, title: string, isOn: boolean, next: PersonaChoice, label?: string): JSX.Element => <button key={key} type="button" class="hm-persona hb-focus" aria-pressed={isOn} aria-label={label} onClick={() => onChoose(next)}>{title}</button>;
  return (
    <div class="hm-field">
      <header><h3>{t("hub.meetings.virtual.sheet.persona")}</h3><HubTextLink title={t("hub.meetings.virtual.sheet.managePersonas")} isEnabled={!isStarting} onPress={onManage} /></header>
      <div class="hm-personas">
        {chip("picky", NO_PERSONA_NAME, choice.kind === "picky", { kind: "picky" })}
        {personas.map(({ id, name }) => chip(`saved ${id}`, name, choice.kind === "saved" && choice.id === id, { kind: "saved", id }))}
        {chip("custom", t("hub.meetings.virtual.sheet.custom"), choice.kind === "custom", { kind: "custom" }, t("hub.meetings.virtual.sheet.custom.accessibility"))}
      </div>
      {line && <p class="hm-note hm-persona-line hb-tone-tertiary">{line}</p>}
    </div>
  );
}

/** A persona for this talk, kept for the next ones when it gets a name. */
function WrittenPersona({ draft, personas, focusKey, onChange }: { draft: StartDraft; personas: readonly MeetingPersona[]; focusKey: number; onChange: (part: Partial<StartDraft>) => void }): JSX.Element {
  const limit = personaLimitLine(personas);
  const saves = draft.savesCustom && !limit;
  const description = t("hub.meetings.virtual.persona.description");
  const area = { label: description, lines: [3, 6] as const, value: draft.customDescription, onInput: (customDescription: string) => onChange({ customDescription }) };
  return (
    <>
      <Field title={description} hint={t("hub.meetings.virtual.persona.description.hint")}>
        {focusKey > 0 ? <FocusedArea {...area} focusKey={focusKey} /> : <HubTextArea {...area} />}
        <Limit text={draft.customDescription} field="personaDescription" />
      </Field>
      <div class="hm-keep">
        <div><HubCheckbox label={t("hub.meetings.virtual.sheet.savePersona")} isOn={saves} isEnabled={!limit} onChange={(savesCustom) => onChange({ savesCustom })} /><HubTextField label={t("hub.meetings.virtual.persona.name")} placeholder={t("hub.meetings.virtual.persona.name")} isEnabled={saves} value={draft.customName} onInput={(customName) => onChange({ customName })} /></div>
        {limit ? <Note text={limit} tone="danger" /> : saves && <Limit text={draft.customName} field="personaName" />}
      </div>
    </>
  );
}

export interface StartSheetProps {
  draft: StartDraft;
  personas: readonly MeetingPersona[];
  hasHandsFree: boolean;
  isStarting: boolean;
  failure: string | undefined;
  onChange: (part: Partial<StartDraft>) => void;
  onManage: () => void;
  onCancel: () => void;
  onStart: (options: StartArguments) => void;
}

export function StartSheet({ draft, personas, hasHandsFree, isStarting, failure, onChange, onManage, onCancel, onStart }: StartSheetProps): JSX.Element {
  /** Grows when "Write your own" is pressed: its box takes the cursor. */
  const [written, setWritten] = useState(0);
  const options = startArguments(draft, personas, hasHandsFree);
  const { agenda, context, mode, choice } = draft;
  return (
    <HubDialogBody>
      <HubModalHeader title={t("hub.meetings.virtual.title")} onClose={onCancel} />
      <Field title={t("hub.meetings.virtual.sheet.agenda")}>
        <FocusedArea label={t("hub.meetings.virtual.sheet.agenda")} placeholder={t("hub.meetings.virtual.sheet.agenda.placeholder")} lines={[1, 3]} value={agenda} onInput={(next) => onChange({ agenda: next })} />
        <Limit text={agenda} field="agenda" />
      </Field>
      <Personas draft={draft} personas={personas} isStarting={isStarting} onManage={onManage} onChoose={(next) => { onChange({ choice: next }); if (next.kind === "custom") setWritten(written + 1); }} />
      {choice.kind === "custom" && <WrittenPersona draft={draft} personas={personas} focusKey={written} onChange={onChange} />}
      <Field title={t("hub.meetings.virtual.sheet.context")} hint={t("hub.meetings.virtual.sheet.context.hint")}>
        <HubTextArea label={t("hub.meetings.virtual.sheet.context")} placeholder={t("hub.meetings.virtual.sheet.context.placeholder")} lines={[2, 6]} value={context} onInput={(next) => onChange({ context: next })} />
        <Limit text={context} field="context" />
      </Field>
      <Field title={t("hub.meetings.virtual.sheet.mode")} hint={modeHint(mode, hasHandsFree)}>
        <Segments label={t("hub.meetings.virtual.sheet.mode")} value={mode} options={[{ value: "pushToTalk", title: modeName("pushToTalk") }, { value: "handsFree", title: modeName("handsFree"), isEnabled: hasHandsFree }]} onChange={(next) => onChange({ mode: next })} />
      </Field>
      {failure && <HubInlineStatus tone="error" message={failure} />}
      <footer class="hm-start-footer">
        <Note text={t("hub.meetings.virtual.sheet.footnote")} />
        <HubButton title={t("common.cancel")} role="secondary" onPress={onCancel} />
        <HubButton title={t("hub.meetings.virtual.sheet.start")} isDefault isBusy={isStarting} isEnabled={options !== undefined} onPress={() => { if (options) onStart(options); }} />
      </footer>
    </HubDialogBody>
  );
}

export function PersonaList({ personas, failure, onEdit, onDelete, onAdd, onClose }: { personas: readonly MeetingPersona[]; failure: string | undefined; onEdit: (persona: MeetingPersona) => void; onDelete: (persona: MeetingPersona) => void; onAdd: () => void; onClose: () => void }): JSX.Element {
  const limit = personaLimitLine(personas);
  return (
    <HubDialogBody>
      <HubModalHeader title={t("hub.meetings.virtual.personas.title")} onClose={onClose} />
      {personas.length === 0 ? <p class="hm-empty-note">{t("hub.meetings.virtual.personas.empty")}</p> : (
        <ul class="hb-card hm-persona-list">
          {personas.map((persona) => (
            <li key={persona.id}>
              <div><strong>{persona.name}</strong>{personaLine(persona.description) && <span>{personaLine(persona.description)}</span>}</div>
              <HubButton title={t("hub.meetings.virtual.personas.edit")} label={t("hub.meetings.virtual.personas.edit.named", persona.name)} role="secondary" onPress={() => onEdit(persona)} />
              <QuietIconButton icon="trash" label={t("hub.meetings.virtual.personas.delete.named", persona.name)} onPress={() => onDelete(persona)} />
            </li>
          ))}
        </ul>
      )}
      {failure && <HubInlineStatus tone="error" message={failure} />}
      {limit && <Note text={limit} tone="danger" />}
      <footer class="hm-split-footer"><HubButton title={t("hub.meetings.virtual.personas.add")} role="secondary" icon="plus" isEnabled={!isPersonaListFull(personas)} onPress={onAdd} /><HubButton title={t("common.close")} isDefault onPress={onClose} /></footer>
    </HubDialogBody>
  );
}

/** A new persona starts in its name, one being changed in its description. `onSave` answers whether it was taken. */
export function PersonaEditor({ persona, onCancel, onSave, onDelete }: { persona: MeetingPersona | undefined; onCancel: () => void; onSave: (input: Required<PersonaInput>) => Promise<boolean>; onDelete?: () => void }): JSX.Element {
  const [draft, setDraft] = useState<Required<PersonaInput>>({ name: persona?.name ?? "", description: persona?.description ?? "", opens: persona?.opens ?? "persona", feedback: persona?.feedback ?? "" });
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");
  // An answer can come after Esc has closed the editor.
  const [life] = useState({ isOver: false });
  useEffect(() => () => { life.isOver = true; }, []);
  const change = (part: Partial<PersonaInput>): void => setDraft({ ...draft, ...part });
  const input = personaInput(draft);
  const isSaving = state === "saving";
  const save = (): void => {
    if (!input || isSaving) return;
    setState("saving");
    void onSave(input).then((went) => { if (!life.isOver) setState(went ? "idle" : "failed"); });
  };
  const [nameLabel, descriptionLabel] = [t("hub.meetings.virtual.persona.name"), t("hub.meetings.virtual.persona.description")];
  const name = { label: nameLabel, lines: [1, 1] as const, value: draft.name, onInput: (next: string) => change({ name: next }) };
  const description = { label: descriptionLabel, lines: [3, 8] as const, value: draft.description, onInput: (next: string) => change({ description: next }) };
  return (
    <HubDialogBody>
      <HubModalHeader title={t(persona ? "hub.meetings.virtual.persona.edit.title" : "hub.meetings.virtual.persona.new.title")} onClose={onCancel} />
      <Field title={nameLabel}>{persona ? <HubTextArea {...name} /> : <FocusedArea {...name} />}<Limit text={draft.name} field="personaName" /></Field>
      <Field title={descriptionLabel} hint={t("hub.meetings.virtual.persona.description.hint")}>{persona ? <FocusedArea {...description} /> : <HubTextArea {...description} />}<Limit text={draft.description} field="personaDescription" /></Field>
      <Field title={t("hub.meetings.virtual.persona.opens")} hint={t("hub.meetings.virtual.persona.opens.hint")}><Segments label={t("hub.meetings.virtual.persona.opens")} value={draft.opens} options={[{ value: "persona", title: t("hub.meetings.virtual.persona.opens.persona") }, { value: "me", title: t("hub.meetings.virtual.persona.opens.me") }]} onChange={(opens) => change({ opens })} /></Field>
      <Field title={t("hub.meetings.virtual.persona.feedback")} hint={t("hub.meetings.virtual.persona.feedback.hint")}><HubTextArea label={t("hub.meetings.virtual.persona.feedback")} lines={[2, 6]} value={draft.feedback} onInput={(feedback) => change({ feedback })} /><Limit text={draft.feedback} field="personaFeedback" /></Field>
      {state === "failed" && <HubInlineStatus tone="error" message={t("hub.meetings.virtual.persona.saveFailed")} />}
      <footer class="hm-split-footer">
        <span>{onDelete && <HubButton title={t("hub.meetings.virtual.persona.delete")} role="danger" isEnabled={!isSaving} onPress={onDelete} />}</span>
        <HubButton title={t("common.cancel")} role="secondary" onPress={onCancel} />
        <HubButton title={t("hub.meetings.virtual.persona.save")} isDefault isBusy={isSaving} isEnabled={input !== undefined} onPress={save} />
      </footer>
    </HubDialogBody>
  );
}
