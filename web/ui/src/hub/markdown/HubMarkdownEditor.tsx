/**
 * Writes the Hub's Markdown documents (`PickyMarkdownEditor`). The text is the source, which is what gets saved; it is only colored while
 * it is typed. CodeMirror holds it, because a text area cannot style a part of its text, and because it leaves the text an input method is
 * composing alone.
 */
import { history, historyKeymap, insertNewline, isolateHistory, standardKeymap } from "@codemirror/commands";
import { EditorState, Text, Transaction, type Range } from "@codemirror/state";
import { Decoration, EditorView, keymap, placeholder as emptyText, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { JSX, RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { px } from "../components/environment";
import { isComposingKey } from "../components/fields";
import { indented, insertTime, newline, toggleBold, toggleStyle, type LineStyle, type MarkdownEdit, type Selection } from "./editing";
import { sourcePieces } from "./source-style";

export type MarkdownCommand = { kind: "bold" } | { kind: "style"; style: LineStyle } | { kind: "insertTime"; time: string };

export interface MarkdownEditorHandle {
  perform(command: MarkdownCommand): void;
}

export interface HubMarkdownEditorProps {
  label: string;
  value: string;
  /** What an empty document shows. */
  placeholder?: string;
  /** Buttons above the editor work it through this. */
  handle?: RefObject<MarkdownEditorHandle | null>;
  minHeight: number;
  maxHeight: number;
  onInput: (value: string) => void;
  /** Ctrl or Command with Return. */
  onSubmit?: () => void;
  onCancel?: () => void;
}

function styled(state: EditorState): DecorationSet {
  const marks = sourcePieces(state.doc.toString()).map(({ from, to, roles }): Range<Decoration> => Decoration.mark({ class: roles.map((role) => `hb-src-${role}`).join(" ") }).range(from, to));
  return Decoration.set(marks);
}

/**
 * Colors the source. What an input method is composing keeps its element, and with it its look, until the composition ends: CodeMirror
 * leaves that text alone, and draws it like the rest afterwards. The Hub's harness holds it to that.
 */
const sourceStyle = ViewPlugin.define<{ decorations: DecorationSet; update(update: ViewUpdate): void }>((view) => ({
  decorations: styled(view.state),
  update({ docChanged, state }) {
    if (docChanged) this.decorations = styled(state);
  },
}), { decorations: (plugin) => plugin.decorations });

const selected = ({ state }: EditorView): Selection => ({ start: state.selection.main.from, end: state.selection.main.to });

const textOf = (value: string): Text => Text.of(value.split(/\r\n?|\n/));

/** One step of undo. */
function apply(view: EditorView, { range, replacement, selection }: MarkdownEdit): void {
  view.dispatch({
    changes: { from: range.start, to: range.end, insert: replacement }, selection: { anchor: selection.start, head: selection.end },
    annotations: isolateHistory.of("full"), userEvent: "input", scrollIntoView: true,
  });
}

function perform(view: EditorView, command: MarkdownCommand): void {
  if (view.composing || view.compositionStarted) return;
  const [text, selection] = [view.state.doc.toString(), selected(view)];
  if (command.kind === "bold") apply(view, toggleBold(text, selection));
  else if (command.kind === "style") apply(view, toggleStyle(command.style, text, selection));
  else apply(view, insertTime(command.time, text, selection));
  view.focus();
}

/** Opens with the caret at the end. Return continues a list, Tab and Shift-Tab move its items, Ctrl+B makes bold. */
export function HubMarkdownEditor({ label, value, placeholder, handle, minHeight, maxHeight, onInput, onSubmit, onCancel }: HubMarkdownEditorProps): JSX.Element {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  /** The page's functions as they are now; the editor is made once. */
  const page = useRef({ onInput, onSubmit, onCancel });
  page.current = { onInput, onSubmit, onCancel };

  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent, view: EditorView): boolean => {
      if (isComposingKey(event)) return false;
      const isCommand = event.ctrlKey || event.metaKey;
      const [text, selection] = [view.state.doc.toString(), selected(view)];
      if (event.key === "Enter" && isCommand) page.current.onSubmit?.();
      else if (event.key === "Escape" && page.current.onCancel) page.current.onCancel();
      else if (event.key.toLowerCase() === "b" && isCommand) apply(view, toggleBold(text, selection));
      else if (event.key === "Enter") {
        const edit = event.shiftKey || event.altKey ? undefined : newline(text, selection);
        if (edit) apply(view, edit);
        else insertNewline(view);
      } else if (event.key === "Tab" && !isCommand) {
        const edit = indented(text, selection, event.shiftKey);
        // In plain text Tab moves the focus, as elsewhere.
        if (!edit) return false;
        apply(view, edit);
      } else return false;
      // Not the dialog's Return or Escape.
      event.preventDefault();
      event.stopPropagation();
      return true;
    };
    const doc = textOf(value);
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [
          EditorView.domEventHandlers({ keydown: onKeyDown }), history(), keymap.of([...historyKeymap, ...standardKeymap]), EditorView.lineWrapping, sourceStyle,
          ...(placeholder ? [emptyText(placeholder)] : []),
          EditorView.contentAttributes.of({ "aria-label": label, spellcheck: "false" }),
          EditorView.updateListener.of((update) => { if (update.docChanged) page.current.onInput(update.state.doc.toString()); }),
        ],
      }),
    });
    editor.current = view;
    view.focus();
    return () => {
      editor.current = null;
      view.destroy();
    };
  }, []);

  // A text from outside, such as a newer memo that was loaded. Never while a syllable is being composed, which it would drop.
  useLayoutEffect(() => {
    const view = editor.current;
    const doc = textOf(value);
    if (!view || view.composing || view.compositionStarted || view.state.doc.eq(doc)) return;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc }, selection: { anchor: doc.length }, annotations: Transaction.addToHistory.of(false) });
  }, [value]);

  useLayoutEffect(() => {
    if (handle) handle.current = { perform: (command) => { if (editor.current) perform(editor.current, command); } };
    return () => { if (handle) handle.current = null; };
  }, [handle]);

  return <div ref={host} class="hb-field hb-area hb-md-editor" style={{ minHeight: px(minHeight), maxHeight: px(maxHeight) }} />;
}
