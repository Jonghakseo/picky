/**
 * Composer autocomplete beyond the slash command list: `@` file mentions, path completion and
 * extension triggers, all answered by Pi's own provider in the Pickle's daemon.
 *
 * Source: Picky/HUD/Conversation/PickyComposerAutocompletePolicy.swift (when to ask, where the caret
 * is) and PickySlashCommandAutocompletePolicy.swift (selection movement). The phone asks the same
 * three daemon questions the HUD does (capabilities, query, apply) through `session.autocomplete.*`.
 * JavaScript string offsets are UTF-16, the unit the HUD policy counts in, so offsets carry over as is.
 */

export interface AutocompleteItem {
  value: string;
  label: string;
  description?: string;
}

export interface AutocompleteSuggestions {
  generation: number;
  /** The text the items replace; the daemon needs it back to apply an item. */
  prefix?: string;
  items: AutocompleteItem[];
}

export interface AutocompleteCapabilities {
  generation: number;
  triggerCharacters: string[];
}

export interface CursorPosition {
  lines: string[];
  line: number;
  column: number;
}

/** The HUD debounces natural-trigger queries by 80 ms; a forced query (Tab) goes out at once. */
export const AUTOCOMPLETE_DEBOUNCE_MS = 80;

/** The draft as lines plus the caret's line and column; `null` for an offset outside the text. */
export function cursorPosition(text: string, offset: number | undefined): CursorPosition | null {
  const lines = text.split("\n");
  const at = offset ?? text.length;
  if (at < 0 || at > text.length) return null;
  let consumed = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const length = (lines[index] as string).length;
    if (at <= consumed + length) return { lines, line: index, column: at - consumed };
    consumed += length + 1;
  }
  const last = lines[lines.length - 1] as string;
  return { lines, line: Math.max(0, lines.length - 1), column: last.length };
}

/** The text offset of a line and column, as the daemon reports the caret after applying an item. */
export function textOffset(lines: readonly string[], line: number, column: number): number | null {
  const target = lines[line];
  if (target === undefined) return null;
  const clamped = Math.min(Math.max(column, 0), target.length);
  let offset = clamped;
  for (let index = 0; index < line; index += 1) offset += (lines[index] as string).length + 1;
  return offset;
}

/**
 * Whether a draft at this caret is worth asking the daemon about: after a leading "/", at an `@`
 * token, or at a token that starts with one of the provider's trigger characters. Bare path words
 * never trigger by themselves; Tab asks for those with a forced query.
 */
export function shouldQueryAutocomplete(text: string, caret: number | undefined, triggerCharacters: readonly string[]): boolean {
  const position = cursorPosition(text, caret);
  if (!position) return false;
  const lineText = position.lines[position.line] as string;
  const beforeCaret = lineText.slice(0, position.column);
  if (beforeCaret.startsWith("/")) return true;
  const token = activeToken(beforeCaret);
  if (token.startsWith("@")) return true;
  return triggerCharacters.some((trigger) => trigger.length > 0 && token.startsWith(trigger));
}

/**
 * Whether Tab should ask for a forced (path) completion rather than move focus. The HUD takes every
 * Tab; a phone with a hardware keyboard must keep Tab as the way out of the field, so it is taken
 * only when there is a word before the caret to complete.
 */
export function shouldForceOnTab(text: string, caret: number | undefined): boolean {
  const position = cursorPosition(text, caret);
  if (!position) return false;
  const beforeCaret = (position.lines[position.line] as string).slice(0, position.column);
  return beforeCaret.length > 0 && !/\s$/.test(beforeCaret);
}

/** The word under the caret, delimited by space, tab, quotes and "=" like the HUD's `activeToken`. */
function activeToken(text: string): string {
  const delimiter = Math.max(
    text.lastIndexOf(" "),
    text.lastIndexOf("\t"),
    text.lastIndexOf('"'),
    text.lastIndexOf("'"),
    text.lastIndexOf("="),
    text.lastIndexOf("\n"),
  );
  return delimiter < 0 ? text : text.slice(delimiter + 1);
}

/** `PickySlashCommandAutocompletePolicy.movedSelectionIndex`: wraps at both ends. */
export function movedSelectionIndex(current: number, count: number, direction: "up" | "down"): number {
  if (count <= 0) return 0;
  const clamped = Math.min(Math.max(current, 0), count - 1);
  if (direction === "up") return clamped === 0 ? count - 1 : clamped - 1;
  return clamped === count - 1 ? 0 : clamped + 1;
}

/** Whether a row is a path in a file mention (`@src/`); the HUD draws those with a file or folder icon. */
export function mentionKind(prefix: string | undefined, item: AutocompleteItem): "file" | "folder" | null {
  if (prefix?.startsWith("@") !== true) return null;
  return item.label.endsWith("/") ? "folder" : "file";
}

/** Parses the gateway's capabilities answer; an unreadable one means "no autocomplete" (generation 0). */
export function parseAutocompleteCapabilities(data: unknown): AutocompleteCapabilities {
  const record = (data ?? {}) as { generation?: unknown; triggerCharacters?: unknown };
  const generation = typeof record.generation === "number" && Number.isInteger(record.generation) && record.generation > 0 ? record.generation : 0;
  const triggers = Array.isArray(record.triggerCharacters)
    ? record.triggerCharacters.filter((entry): entry is string => typeof entry === "string")
    : [];
  return { generation, triggerCharacters: triggers };
}

export function parseAutocompleteSuggestions(data: unknown): AutocompleteSuggestions | null {
  const record = data as { generation?: unknown; prefix?: unknown; items?: unknown } | null;
  if (!record || typeof record.generation !== "number" || !Array.isArray(record.items)) return null;
  const items = record.items.flatMap((entry): AutocompleteItem[] => {
    const item = entry as Partial<AutocompleteItem> | null;
    if (!item || typeof item.value !== "string" || typeof item.label !== "string") return [];
    return [{ value: item.value, label: item.label, ...(typeof item.description === "string" && item.description.length > 0 ? { description: item.description } : {}) }];
  });
  return { generation: record.generation, ...(typeof record.prefix === "string" ? { prefix: record.prefix } : {}), items };
}

export interface AppliedCompletion {
  text: string;
  caret: number;
}

export function parseAppliedCompletion(data: unknown): AppliedCompletion | null {
  const record = data as { lines?: unknown; cursorLine?: unknown; cursorCol?: unknown } | null;
  if (!record || !Array.isArray(record.lines) || record.lines.some((line) => typeof line !== "string")) return null;
  if (typeof record.cursorLine !== "number" || typeof record.cursorCol !== "number") return null;
  const lines = record.lines as string[];
  const caret = textOffset(lines, record.cursorLine, record.cursorCol);
  return caret === null ? null : { text: lines.join("\n"), caret };
}
