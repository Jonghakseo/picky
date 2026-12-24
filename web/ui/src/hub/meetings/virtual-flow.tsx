/**
 * The dialogs of a conversation, one in another's place (`PickyHubVirtualMeetingFlow`): the start sheet, the persona list opened from
 * it, and the editor and the delete question opened from that. Each goes back one step, and the sheet comes back with what was
 * written in it. An answer that arrives after its dialog is gone is said where the user can see it.
 */
import { signal, type ReadonlySignal, type Signal } from "@preact/signals";
import type { JSX } from "preact";
import { t } from "../../i18n";
import { HubConfirmDialog } from "../components/modal";
import type { ModalHost } from "../model/modal-host";
import { MEETING_DIALOG_WIDTH } from "./constants";
import { errorMessage } from "./model/failure";
import { openedDraft, reconciled, rememberedTalk, type StartDraft } from "./model/virtual";
import type { MeetingPersona, MeetingsActions, MeetingsData, PersonaInput, StartArguments } from "./types";
import { PersonaEditor, PersonaList, StartSheet } from "./view/VirtualSheets";

/** What the start sheet holds, also while another dialog is in its place. */
export interface Draft {
  value: Signal<StartDraft>;
  isStarting: Signal<boolean>;
  /** Why the last start was refused. */
  failure: Signal<string | undefined>;
  /** Why the last change of the persona list failed. */
  personaFailure: Signal<string | undefined>;
  sheetId?: number;
  listId?: number;
}

export interface FlowOptions {
  modals: ModalHost;
  data: ReadonlySignal<MeetingsData>;
  actions: Pick<MeetingsActions, "startVirtual" | "savePersona" | "deletePersona" | "remember">;
  /** The page shows the conversation that began. */
  onStarted: (meetingId: string) => void;
  /** A failure that no dialog is left to show. */
  onNotice: (message: string) => void;
}

export interface VirtualFlow {
  open: (draft?: Draft) => Draft;
  start: (options: StartArguments, draft: Draft) => Promise<void>;
  manage: (draft: Draft) => void;
  edit: (persona: MeetingPersona | undefined, draft: Draft) => (input: PersonaInput) => Promise<boolean>;
  /** Answers what the question's button runs. */
  askDelete: (persona: MeetingPersona, draft: Draft) => () => Promise<void>;
}

export function createVirtualFlow({ modals, data, actions, onStarted, onNotice }: FlowOptions): VirtualFlow {
  const isShown = (id: number | undefined): boolean => id !== undefined && modals.presentation.peek()?.id === id;
  const width = MEETING_DIALOG_WIDTH.virtual;

  const Sheet = ({ draft }: { draft: Draft }): JSX.Element => {
    const { personas, hasHandsFree } = data.value;
    return (
      <StartSheet
        draft={reconciled(draft.value.value, personas)} personas={personas} hasHandsFree={hasHandsFree} isStarting={draft.isStarting.value} failure={draft.failure.value} onChange={(part) => { draft.value.value = { ...draft.value.peek(), ...part }; }}
        onManage={() => { if (!draft.isStarting.peek()) flow.manage(draft); }} onCancel={() => modals.dismiss()} onStart={(options) => void flow.start(options, draft)}
      />
    );
  };
  const List = ({ draft }: { draft: Draft }): JSX.Element => <PersonaList personas={data.value.personas} failure={draft.personaFailure.value} onEdit={(persona) => flow.edit(persona, draft)} onDelete={(persona) => flow.askDelete(persona, draft)} onAdd={() => flow.edit(undefined, draft)} onClose={() => flow.open(draft)} />;

  const flow: VirtualFlow = {
    open(existing) {
      const { personas, remembered, hasHandsFree } = data.peek();
      const draft = existing ?? { value: signal(openedDraft(remembered, personas, hasHandsFree)), isStarting: signal(false), failure: signal(undefined), personaFailure: signal(undefined) };
      // Its persona may have been deleted while the sheet was not on screen.
      draft.value.value = reconciled(draft.value.peek(), personas);
      draft.sheetId = modals.present({ width, label: t("hub.meetings.virtual.title"), content: () => <Sheet draft={draft} /> });
      return draft;
    },

    async start(options, draft) {
      if (draft.isStarting.peek()) return;
      draft.isStarting.value = true;
      draft.failure.value = undefined;
      try {
        const { meetingId } = await actions.startVirtual(options);
        const [next, { remembered }] = [rememberedTalk(options), data.peek()];
        if (next.personaId !== remembered.personaId || next.mode !== remembered.mode) actions.remember(next);
        // Not a dialog the user opened since.
        modals.dismiss(draft.sheetId);
        onStarted(meetingId);
      } catch (error) {
        const message = errorMessage(error);
        draft.failure.value = message;
        if (!isShown(draft.sheetId)) onNotice(message);
      } finally {
        draft.isStarting.value = false;
      }
    },

    // Not while a start is on its way: the sheet has to be there to close when it went through.
    manage(draft) {
      if (draft.isStarting.peek()) return;
      draft.listId = modals.present({ width, label: t("hub.meetings.virtual.personas.title"), onRequestDismiss: () => flow.open(draft), content: () => <List draft={draft} /> });
    },

    edit(persona, draft) {
      draft.personaFailure.value = undefined;
      const back = (): void => flow.manage(draft);
      let id: number | undefined;
      const save = async (input: PersonaInput): Promise<boolean> => {
        try {
          await actions.savePersona(input, persona?.id);
          if (isShown(id)) back();
          return true;
        } catch {
          if (isShown(id)) return false;
          const failure = t("hub.meetings.virtual.persona.saveFailed");
          draft.personaFailure.value = failure;
          if (!isShown(draft.listId)) onNotice(failure);
          return false;
        }
      };
      id = modals.present({
        width, label: t(persona ? "hub.meetings.virtual.persona.edit.title" : "hub.meetings.virtual.persona.new.title"), onRequestDismiss: back,
        content: () => <PersonaEditor persona={persona} onCancel={back} onSave={save} {...(persona ? { onDelete: () => void flow.askDelete(persona, draft) } : {})} />,
      });
      return save;
    },

    askDelete(persona, draft) {
      draft.personaFailure.value = undefined;
      const isDeleting = signal(false);
      const back = (): void => flow.manage(draft);
      const title = t("hub.meetings.virtual.persona.delete.confirm.title", persona.name);
      let id: number | undefined;
      const run = async (): Promise<void> => {
        if (isDeleting.peek()) return;
        isDeleting.value = true;
        const failure = await actions.deletePersona(persona.id).then(() => undefined, errorMessage);
        isDeleting.value = false;
        draft.personaFailure.value = failure;
        if (isShown(id)) back();
        else if (failure && !isShown(draft.listId)) onNotice(failure);
      };
      const Question = (): JSX.Element => <HubConfirmDialog title={title} message={t("hub.meetings.virtual.persona.delete.confirm.message")} confirmTitle={t("hub.meetings.virtual.persona.delete")} isBusy={isDeleting.value} onCancel={back} onConfirm={() => void run()} />;
      id = modals.present({ width: MEETING_DIALOG_WIDTH.deletePersona, label: title, onRequestDismiss: () => { if (!isDeleting.peek()) back(); }, content: () => <Question /> });
      return run;
    },
  };
  return flow;
}
