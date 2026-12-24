/** The main agent's name and its editor (`PickyMainAgentNamePolicy`, `PickyMainAgentNameEditorModel`). */
import { t } from "../../../i18n";
import type { StatusTone } from "../../components/states";

export const DEFAULT_NAME = "Picky";
const MOST_GRAPHEMES = 24;
const MOST_BYTES = 256;

export type NameError = "empty" | "tooLong" | "invalidCharacters" | "tooLarge";

/** Unicode's White_Space, which `trim()` does not follow. */
const SPACE = "\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000";
const EDGES = new RegExp(`^[${SPACE}]+|[${SPACE}]+$`, "gu");
/** Controls, line separators, and marks that turn the reading direction. Joiners stay, so emoji survive. */
const FORBIDDEN = /[\u0000-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]/u;

export function normalizeName(raw: string): { name: string } | { error: NameError } {
  const name = raw.normalize("NFC").replace(EDGES, "");
  if (name === "") return { error: "empty" };
  if (FORBIDDEN.test(name)) return { error: "invalidCharacters" };
  if ([...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(name)].length > MOST_GRAPHEMES) return { error: "tooLong" };
  return new TextEncoder().encode(name).length > MOST_BYTES ? { error: "tooLarge" } : { name };
}

export interface IdentityState {
  /** The saved name. */
  name: string;
  canEdit: boolean;
  /** First run: also the unchanged name can be confirmed. */
  needsSetup: boolean;
  /** The settings could not be read, so the file is left alone. */
  loadFailed: boolean;
  /** Whether the running agent has the name. */
  sync: "synchronized" | "pending" | "failed";
}

export interface NameDraft {
  text: string;
  /** The saved name the field was last set to. */
  adopted: string;
  revision: number;
  isSaving: boolean;
  didSave: boolean;
  /** Set after a failed save; the cause when it says more than "could not save". */
  failure?: { detail?: string };
}
export const openName = (name: string, text = name): NameDraft => ({ text, adopted: name, revision: 0, isSaving: false, didSave: false });

export type NameEvent =
  | { type: "typed"; text: string }
  | { type: "cancelled"; name: string }
  | { type: "saving" }
  | { type: "saveEnded"; revision: number; name: string; result: { ok: true } | { ok: false; detail?: string } }
  /** The saved name changed, here or elsewhere. */
  | { type: "nameChanged"; name: string };

export function reduceName(draft: NameDraft, event: NameEvent): NameDraft {
  const { failure: _, ...quiet } = draft;
  switch (event.type) {
    case "typed": return event.text === draft.text ? draft : { ...quiet, text: event.text, revision: draft.revision + 1, didSave: false };
    case "cancelled": return { ...quiet, text: event.name, revision: draft.revision + 1, didSave: false };
    case "saving": return { ...quiet, isSaving: true, didSave: false };
    case "saveEnded": {
      // The user went on typing or cancelled meanwhile: that newer text owns the field, and nothing is claimed for it.
      if (event.revision !== draft.revision) return { ...draft, isSaving: false };
      if (event.result.ok) return { ...quiet, text: event.name, adopted: event.name, isSaving: false, didSave: true };
      return { ...quiet, isSaving: false, failure: event.result.detail ? { detail: event.result.detail } : {} };
    }
    case "nameChanged": return { ...draft, adopted: event.name, text: draft.text === draft.adopted ? event.name : draft.text };
  }
}

export interface NameView {
  isDirty: boolean;
  canSave: boolean;
  canReset: boolean;
  status?: { tone: StatusTone; text: string; action?: "retrySync" };
  isInvalid: boolean;
}

export const nameErrorText = (error: NameError): string => ({
  empty: t("mainAgent.name.validation.empty"), tooLong: t("mainAgent.name.validation.tooLong"),
  invalidCharacters: t("mainAgent.name.validation.invalidCharacters"), tooLarge: t("mainAgent.name.validation.tooLarge"),
})[error];

/** One line under the field: an input problem, a failed save, a name the agent did not take, then what this save did. */
function nameStatus(draft: NameDraft, identity: IdentityState, error: NameError | undefined): NameView["status"] {
  if (error) return { tone: "error", text: nameErrorText(error) };
  if (draft.failure) return { tone: "error", text: [t("mainAgent.name.saveFailed"), draft.failure.detail].filter(Boolean).join(" ") };
  if (identity.sync === "failed") return { tone: "warning", text: t("mainAgent.name.syncFailed"), action: "retrySync" };
  if (!draft.didSave) return undefined;
  return identity.sync === "synchronized" ? { tone: "success", text: t("mainAgent.name.saved") } : { tone: "neutral", text: t("mainAgent.name.syncPending") };
}

export function nameView(draft: NameDraft, identity: IdentityState): NameView {
  const isDirty = draft.text !== identity.name;
  const normalized = normalizeName(draft.text);
  // A field nobody has touched never shows an error.
  const error = isDirty && "error" in normalized ? normalized.error : undefined;
  const status = nameStatus(draft, identity, error);
  return {
    isDirty, isInvalid: error !== undefined,
    canSave: identity.canEdit && !draft.isSaving && "name" in normalized && (normalized.name !== identity.name || identity.needsSetup),
    canReset: identity.canEdit && !draft.isSaving && identity.name !== DEFAULT_NAME,
    ...(status ? { status } : {}),
  };
}
