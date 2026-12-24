/**
 * What the user has typed in one card and not saved, and the note beside its Save button (`CompanionPanelSettingsSaveStatuses`,
 * `CompanionVoiceDraftSyncPolicy`). Each card owns its fields, so a save in one never touches an open field of another.
 */

export type SaveStatus = "idle" | "saved" | "dirty";
export type Edits = Readonly<Record<string, string>>;

export interface DraftState {
  /** Only fields that differ from what is saved. */
  edits: Edits;
  status: SaveStatus;
  /** Grows with every successful save, so the note's time starts over. */
  saves: number;
}
export const NO_DRAFT: DraftState = { edits: {}, status: "idle", saves: 0 };

export type DraftEvent =
  /** `saved` is undefined for a key: what is stored is not known here, so any typing is a change. */
  | { type: "edit"; field: string; value: string; saved: string | undefined }
  /** `sent` is what the save carried. `refused` names what of it was not stored, such as a key the key store did not take. */
  | { type: "saved"; sent: Edits; refused?: readonly string[] }
  | { type: "failed" }
  | { type: "noteEnded" };

const statusOf = (edits: Edits, otherwise: SaveStatus): SaveStatus => (Object.keys(edits).length > 0 ? "dirty" : otherwise);

export function reduceDraft(state: DraftState, event: DraftEvent): DraftState {
  switch (event.type) {
    case "edit": {
      const { [event.field]: _, ...others } = state.edits;
      const edits = event.value === event.saved ? others : { ...others, [event.field]: event.value };
      return { ...state, edits, status: statusOf(edits, state.status === "dirty" ? "idle" : state.status) };
    }
    case "saved": {
      // What was typed while the save ran is newer than what it carried, and stays.
      const edits = Object.fromEntries(Object.entries(state.edits).filter(([field, value]) => value !== event.sent[field] || event.refused?.includes(field)));
      const status = statusOf(edits, "saved");
      return { edits, status, saves: status === "saved" ? state.saves + 1 : state.saves };
    }
    case "failed": return { ...state, status: statusOf(state.edits, "idle") };
    case "noteEnded": return state.status === "saved" ? { ...state, status: "idle" } : state;
  }
}

export const draftValue = (state: DraftState, field: string, saved: string): string => state.edits[field] ?? saved;
