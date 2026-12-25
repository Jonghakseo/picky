/**
 * Pi's composed autocomplete for the composer: `@` file mentions, path completion (Tab) and extension
 * triggers. The HUD asks the Pickle's daemon the same three questions (capabilities, query, apply);
 * the phone asks them through `session.autocomplete.*`.
 *
 * Source: Picky/HUD/Conversation/PickyConversationComposerView.swift (the autocomplete section).
 * Every answer is tied to the draft and caret it was asked for and is shown only while that is still
 * the current input, the HUD's revision and fingerprint check. The slash command word itself stays
 * with the local command list (`slashActive`); arguments after it come from here.
 */
import { useCallback, useEffect, useRef, useState } from "preact/hooks";

import type { RoomActions } from "../contract";
import type { AppliedCompletion, AutocompleteCapabilities, AutocompleteItem, AutocompleteSuggestions } from "../policy/autocomplete";
import {
  AUTOCOMPLETE_DEBOUNCE_MS,
  cursorPosition,
  parseAppliedCompletion,
  parseAutocompleteCapabilities,
  parseAutocompleteSuggestions,
  shouldQueryAutocomplete,
} from "../policy/autocomplete";

export interface AutocompleteInput {
  /** The Pickle to ask; `null` in the Picky room, which has no daemon autocomplete. */
  sessionId: string | null;
  draft: string;
  caret: number | undefined;
  /** An IME composition is open; the HUD neither asks nor shows a list then. */
  composing: boolean;
  /** The local slash command list owns this position, so the daemon is not asked. */
  slashActive: boolean;
  /** Sending is paused (offline, Mac away): nothing to ask. */
  disabled: boolean;
  query: RoomActions["query"];
  /** Another one: the Pickle's providers may have changed. */
  revision?: number | undefined;
}

export interface AutocompleteController {
  /** Rows to show for the current input; empty when none, dismissed, or the answer is for older input. */
  items: AutocompleteItem[];
  prefix: string | undefined;
  /** Tab may ask for completions (the daemon told us its generation). */
  canForce: boolean;
  /** Tab: ask at the caret without waiting for a trigger. */
  requestForced: () => void;
  /** Esc: hide the list until the input changes. */
  dismiss: () => void;
  /** The draft and caret after the daemon applied `item`, or `null` when the input moved on meanwhile. */
  accept: (item: AutocompleteItem) => Promise<AppliedCompletion | null>;
}

interface Held extends AutocompleteSuggestions {
  /** The input this answer was asked for. */
  key: string;
}

const NO_ITEMS: AutocompleteItem[] = [];

export function useAutocomplete(input: AutocompleteInput): AutocompleteController {
  const { sessionId, draft, caret, composing, slashActive, disabled } = input;
  const [capabilities, setCapabilities] = useState<AutocompleteCapabilities | null>(null);
  const [held, setHeld] = useState<Held | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const inputKey = `${draft}\u0000${caret ?? draft.length}\u0000${composing ? 1 : 0}`;
  // The latest input and transport, read after an await. `query` is rebuilt every render by the shell.
  const latest = useRef({ inputKey, query: input.query });
  latest.current = { inputKey, query: input.query };
  const applying = useRef(false);

  const loadCapabilities = useCallback((): void => {
    if (!sessionId) return;
    void latest.current.query({ type: "session.autocomplete.capabilities", sessionId }).then((response) => {
      setCapabilities(response.ok ? parseAutocompleteCapabilities(response.data) : null);
    });
  }, [sessionId]);

  // A Pickle's providers change when its resources reload; asking again for the generation on room
  // open and after a failed query keeps the phone on the daemon's current one.
  // While the Mac is unreachable the question could only time out, and nothing would ask again: wait for the connection.
  useEffect(() => {
    setCapabilities(null);
    setHeld(null);
    if (!disabled) loadCapabilities();
  }, [loadCapabilities, disabled, input.revision]);

  const ask = useCallback(
    (force: boolean): void => {
      if (!sessionId || !capabilities || capabilities.generation === 0) return;
      const position = cursorPosition(draft, caret);
      if (!position) return;
      const key = inputKey;
      void latest.current
        .query({
          type: "session.autocomplete.query",
          sessionId,
          generation: capabilities.generation,
          lines: position.lines,
          cursorLine: position.line,
          cursorCol: position.column,
          ...(force ? { force: true } : {}),
        })
        .then((response) => {
          if (latest.current.inputKey !== key) return;
          if (!response.ok) {
            // Most likely the generation moved on; learn the new one for the next keystroke.
            setHeld(null);
            loadCapabilities();
            return;
          }
          const answer = parseAutocompleteSuggestions(response.data);
          if (!answer || answer.generation !== capabilities.generation) return;
          setHeld({ ...answer, key });
        });
    },
    [sessionId, capabilities, draft, caret, inputKey, loadCapabilities],
  );

  useEffect(() => {
    if (!sessionId || disabled || composing || slashActive || !capabilities || capabilities.generation === 0) return;
    if (dismissedKey === inputKey) return;
    if (!shouldQueryAutocomplete(draft, caret, capabilities.triggerCharacters)) return;
    const timer = setTimeout(() => ask(false), AUTOCOMPLETE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // `ask` already depends on everything it reads; the key stands for draft, caret and composition.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputKey, capabilities, sessionId, disabled, slashActive, dismissedKey]);

  const shown = held !== null && held.key === inputKey && dismissedKey !== inputKey && !composing && !slashActive && !disabled ? held : null;
  const items = shown && shown.items.length > 0 ? shown.items : NO_ITEMS;

  const accept = useCallback(
    async (item: AutocompleteItem): Promise<AppliedCompletion | null> => {
      if (applying.current || !sessionId || !held || held.key !== inputKey || held.prefix === undefined) return null;
      const position = cursorPosition(draft, caret);
      if (!position) return null;
      applying.current = true;
      const key = inputKey;
      try {
        const response = await latest.current.query({
          type: "session.autocomplete.apply",
          sessionId,
          generation: held.generation,
          lines: position.lines,
          cursorLine: position.line,
          cursorCol: position.column,
          item,
          prefix: held.prefix,
        });
        if (latest.current.inputKey !== key) return null;
        if (!response.ok) {
          loadCapabilities();
          return null;
        }
        const applied = parseAppliedCompletion(response.data);
        if (applied) setHeld(null);
        return applied;
      } finally {
        applying.current = false;
      }
    },
    [sessionId, held, inputKey, draft, caret, loadCapabilities],
  );

  return {
    items,
    prefix: shown?.prefix,
    canForce: Boolean(sessionId) && !disabled && !composing && capabilities !== null && capabilities.generation > 0,
    requestForced: () => {
      setDismissedKey(null);
      ask(true);
    },
    dismiss: () => setDismissedKey(inputKey),
    accept,
  };
}
