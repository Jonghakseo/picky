import type { AutocompleteItem, AutocompleteSuggestions } from "@earendil-works/pi-tui";

interface Completion {
  lines: string[];
  cursorLine: number;
  cursorCol: number;
}

/**
 * Keeps the `@` that opened a file search out of the composer's text, as Pi's own Editor does.
 *
 * Since Pi 1.11 a file item marks that `@` as its `trigger` (`@src/a.ts`), the Editor drops it on apply, and file tools
 * take a path as given: a model that copies `@src/a.ts` into `read` no longer reads `src/a.ts` (pi #12758). Picky's
 * composers apply completions through the daemon, and `trigger` does not cross the protocol, so the trigger of each
 * offered item is remembered here and removed when it is applied.
 *
 * A folder keeps its `@`: the composers ask again only for a token that starts with `@`, so the search continues
 * inside the folder, and the file picked there drops it.
 */
export class AutocompleteTriggers {
  private triggers = new Map<string, string>();

  /** The items the composer may apply next are the ones offered last. */
  remember(suggestions: AutocompleteSuggestions | null): void {
    this.triggers = new Map();
    for (const item of suggestions?.items ?? []) {
      if (item.trigger) this.triggers.set(item.value, item.trigger);
    }
  }

  /** `result` is the provider's completion of `item` over `prefix`, before the cursor in `lines`. */
  strip(lines: readonly string[], cursorLine: number, cursorCol: number, item: AutocompleteItem, prefix: string, result: Completion): Completion {
    const trigger = item.trigger ?? this.triggers.get(item.value);
    if (!trigger || !item.value.startsWith(trigger) || isFolder(item.value)) return result;
    const start = cursorCol - prefix.length;
    const line = result.lines[cursorLine] ?? "";
    // The provider replaced `prefix` and kept the rest; a provider that rewrote more leaves nothing to map back.
    if (result.cursorLine !== cursorLine || start < 0 || !line.startsWith((lines[cursorLine] ?? "").slice(0, start))) return result;
    if (!line.startsWith(trigger, start) || result.cursorCol < start + trigger.length) return result;
    const nextLines = [...result.lines];
    nextLines[result.cursorLine] = line.slice(0, start) + line.slice(start + trigger.length);
    return { lines: nextLines, cursorLine: result.cursorLine, cursorCol: result.cursorCol - trigger.length };
  }
}

/** `@src/` or `@"my folder/"`: Pi ends a folder's value with `/`, inside the quote when it has one. */
function isFolder(value: string): boolean {
  return value.replace(/"$/, "").endsWith("/");
}
