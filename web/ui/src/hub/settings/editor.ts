/**
 * Saving on the Settings page (`CompanionPanelSettingsView`). Switches and menus save at once; text waits for Return or for its
 * card's Save button. A save of a card carries everything typed in it, so changing a menu never loses a half-written field.
 */
import { createContext } from "preact";
import { useContext, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { SAVED_NOTE_MS } from "../constants";
import { draftChanges, failureWithPath, withChanges, type Changes, type Section } from "./model/changes";
import { NO_DRAFT, reduceDraft, type DraftEvent, type DraftState, type Edits } from "./model/draft";
import { failureText } from "./model/failure";
import type { SaveResult, SettingsActions, SettingsData, SettingsFailure } from "./model/types";

type Drafts = Partial<Record<Section, DraftState>>;

export interface SettingsEditor {
  /** With the changes that are on their way already in it. */
  data: SettingsData;
  actions: SettingsActions;
  /** The last refusal; every card with a status line shows it, until a save succeeds. */
  error?: string;
  draft(section: Section): DraftState;
  edit(section: Section, field: string, value: string, saved: string | undefined): void;
  /** Saves `changes`, and with a section what is typed there, and reports beside that section. True when all of it was stored. */
  save(changes: Changes, section?: Section): Promise<boolean>;
  refuse(failure: SettingsFailure): void;
}

const EditorContext = createContext<SettingsEditor | undefined>(undefined);
export const SettingsEditorProvider = EditorContext.Provider;
export function useEditor(): SettingsEditor {
  const editor = useContext(EditorContext);
  if (!editor) throw new Error("A settings card is drawn outside the Settings page");
  return editor;
}

export function useSettingsEditor(data: SettingsData, actions: SettingsActions): SettingsEditor {
  const [pending, setPending] = useState<readonly Changes[]>([]);
  const [drafts, setDrafts] = useState<Drafts>({});
  const [error, setError] = useState<string>();
  const latest = useRef({ drafts, actions });
  latest.current = { drafts, actions };

  const send = (section: Section, event: DraftEvent): void => {
    const next = { ...latest.current.drafts, [section]: reduceDraft(latest.current.drafts[section] ?? NO_DRAFT, event) };
    latest.current.drafts = next;
    setDrafts(next);
  };

  useNoteTimers(drafts, (section) => send(section, { type: "noteEnded" }));

  const save = async (changes: Changes, section?: Section): Promise<boolean> => {
    const { actions: run } = latest.current;
    const sent: Edits = section ? (latest.current.drafts[section]?.edits ?? {}) : {};
    const typed = draftChanges(sent);
    // The new choice wins over older text of the same setting.
    const all: Changes = { app: [...(typed.app ?? []), ...(changes.app ?? [])], core: { ...typed.core, ...changes.core } };
    setPending((known) => [...known, changes]);
    const finish = (): void => setPending((known) => known.filter((item) => item !== changes));
    try {
      // Keys first: the save's notice rebuilds the voices, which then start with the new key.
      const refused: string[] = [];
      for (const { field, account, key } of typed.secrets) if (!(await run.saveSecret(account, key))) refused.push(field);
      const results: SaveResult[] = await Promise.all([
        ...(all.app!.length > 0 ? [run.changeApp(all.app!)] : []),
        ...(Object.keys(all.core!).length > 0 ? [run.changeCore(all.core!)] : []),
      ]);
      const failed = results.find((result) => !result.ok);
      if (failed && !failed.ok) {
        setError(failureText(failureWithPath(failed.failure, sent)));
        if (section) send(section, { type: "failed" });
        return false;
      }
      setError(undefined);
      if (section) send(section, { type: "saved", sent, refused });
      return refused.length === 0;
    } catch (cause) {
      setError(failureText({ code: "unavailable", detail: cause instanceof Error ? cause.message : String(cause) }));
      if (section) send(section, { type: "failed" });
      return false;
    } finally {
      finish();
    }
  };

  const shown = useMemo(() => pending.reduce<SettingsData>((settings, { app = [], core = {} }) => ({ ...settings, app: withChanges(settings.app, app), core: { ...settings.core, ...core } }), data), [data, pending]);
  return {
    data: shown, actions, ...(error === undefined ? {} : { error }), save,
    draft: (section) => drafts[section] ?? NO_DRAFT,
    edit: (section, field, value, saved) => send(section, { type: "edit", field, value, saved }),
    refuse: (failure) => setError(failureText(failure)),
  };
}

/** "Saved" stays for 1.6 seconds, counted from the newest save. */
function useNoteTimers(drafts: Drafts, end: (section: Section) => void): void {
  const timers = useRef(new Map<Section, { saves: number; timer: ReturnType<typeof setTimeout> }>());
  useEffect(() => {
    for (const [section, { status, saves }] of Object.entries(drafts) as [Section, DraftState][]) {
      const running = timers.current.get(section);
      if (status === "saved" && running?.saves === saves) continue;
      clearTimeout(running?.timer);
      if (status === "saved") timers.current.set(section, { saves, timer: setTimeout(() => end(section), SAVED_NOTE_MS) });
      else timers.current.delete(section);
    }
  }, [drafts]);
  useEffect(() => () => { for (const { timer } of timers.current.values()) clearTimeout(timer); }, []);
}
