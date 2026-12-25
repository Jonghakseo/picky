/**
 * The undo history of one box (`editorUndoManager`). A browser keeps one for the whole page, so Ctrl+Z in a box would undo what was typed
 * in another, and a draft that was replaced from outside could come back.
 */
export interface TextState {
  text: string;
  start: number;
  end: number;
}

/** Typing goes on as one step until the caret moves, a line ends, or the user rests this long. */
const REST_MS = 1_500;
const STEPS = 200;

const isAt = (one: TextState, other: TextState): boolean => one.text === other.text && one.start === other.start && one.end === other.end;

export class TextHistory {
  private past: TextState[] = [];
  private future: TextState[] = [];
  private last: { kind: string; after: TextState; at: number } | undefined;

  /** `kind` is the browser's `inputType`; steps of a kind run together. While an input method composes, all of it is one step. */
  record(before: TextState, after: TextState, kind: string, at: number, isComposing = false): void {
    if (before.text === after.text) return;
    const { last } = this;
    const joins = last !== undefined && this.past.length > 0 && last.kind === kind && at - last.at < REST_MS && (isComposing || (isAt(last.after, before) && !after.text.slice(before.start, after.end).includes("\n")));
    if (!joins) this.past = [...this.past, before].slice(-STEPS);
    this.future = [];
    this.last = { kind, after, at };
  }

  /** The state to go to from `now`, or undefined when there is none. */
  step(action: "undo" | "redo", now: TextState): TextState | undefined {
    const [from, to] = action === "undo" ? [this.past, this.future] : [this.future, this.past];
    const state = from.pop();
    if (!state) return undefined;
    to.push(now);
    this.last = undefined;
    return state;
  }

  clear(): void {
    [this.past, this.future, this.last] = [[], [], undefined];
  }
}
