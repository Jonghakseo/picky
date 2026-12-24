/** Draws and edits the Hub's Markdown documents (`PickyMarkdownDocumentView`, `PickyMarkdownEditor`). */
import { Lexer, type Token, type Tokens } from "marked";
import type { ComponentChildren, JSX, RefObject } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { hubTokens } from "../../desktop/tokens/hub";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { isComposingKey } from "../components/fields";
import { px, useHub } from "../components/environment";
import { parseDocument, type ListMarker, type MarkdownBlock } from "./document";
import { applyEdit, indented, insertTime, newline, toggleBold, toggleStyle, type LineStyle, type MarkdownEdit } from "./editing";

type OpenLink = (url: string) => void;

function inlineToken(token: Token, open: OpenLink | undefined, key: number): ComponentChildren {
  const inside = (): ComponentChildren => ("tokens" in token && token.tokens ? inlineTokens(token.tokens, open) : (token as Tokens.Text).text);
  switch (token.type) {
    case "strong": return <strong key={key}>{inside()}</strong>;
    case "em": return <em key={key}>{inside()}</em>;
    case "del": return <del key={key}>{inside()}</del>;
    case "codespan": return <code key={key}>{(token as Tokens.Codespan).text}</code>;
    case "br": return "\n";
    case "escape": return (token as Tokens.Escape).text;
    case "link": {
      const { href } = token as Tokens.Link;
      // Only addresses a browser or Picky itself opens; anything else stays words.
      if (!/^(https?|mailto|picky):/i.test(href)) return <span key={key}>{inside()}</span>;
      return <a key={key} href={href} onClick={(event) => { event.preventDefault(); open?.(href); }}>{inside()}</a>;
    }
    // HTML and images are shown as they were written.
    default: return token.raw;
  }
}
const inlineTokens = (tokens: readonly Token[], open: OpenLink | undefined): ComponentChildren[] => tokens.map((token, index) => inlineToken(token, open, index));

function Inline({ text, onOpenLink }: { text: string; onOpenLink?: OpenLink }): JSX.Element {
  const tokens = useMemo(() => Lexer.lexInline(text, { gfm: true }), [text]);
  return <>{inlineTokens(tokens, onOpenLink)}</>;
}

function Marker({ marker, onToggle }: { marker: ListMarker; onToggle?: () => void }): JSX.Element {
  if (marker.kind === "bullet") return <span class="hb-md-marker">{"\u2022"}</span>;
  if (marker.kind === "ordered") return <span class="hb-md-marker">{marker.number}.</span>;
  const box = <Icon name={marker.isDone ? "checkmark.square.fill" : "square"} size={16} {...(onToggle ? {} : { label: t(marker.isDone ? "markdown.task.done" : "markdown.task.open") })} />;
  const look = marker.isDone ? "hb-md-task hb-md-task-done" : "hb-md-task";
  return onToggle ? <button type="button" class={`${look} hb-focus`} aria-label={t(marker.isDone ? "markdown.task.uncheck" : "markdown.task.check")} onClick={onToggle}>{box}</button> : <span class={look}>{box}</span>;
}

export interface HubMarkdownProps {
  markdown: string;
  /** With it, the check boxes of a task list can be ticked; `toggledTask` makes the new text. */
  onToggleTask?: (line: number) => void;
  onOpenLink?: OpenLink;
}

export function HubMarkdown({ markdown, onToggleTask, onOpenLink }: HubMarkdownProps): JSX.Element {
  const blocks = useMemo(() => parseDocument(markdown), [markdown]);
  const link = onOpenLink ? { onOpenLink } : {};
  const draw = (block: MarkdownBlock, key: number): JSX.Element => {
    switch (block.kind) {
      case "heading": return <div key={key} class={`hb-md-heading hb-md-heading-${block.level <= 2 ? "large" : "small"}`} role="heading" aria-level={block.level}><Inline text={block.text} {...link} /></div>;
      case "paragraph": return <p key={key}><Inline text={block.text} {...link} /></p>;
      case "quote": return <blockquote key={key}><Inline text={block.text} {...link} /></blockquote>;
      case "code": return <pre key={key}>{block.text}</pre>;
      case "item": {
        const isDone = block.marker.kind === "task" && block.marker.isDone;
        return (
          <div key={key} class="hb-md-item" data-done={isDone || undefined} style={{ paddingLeft: px(block.indent * hubTokens.markdownDocument.indentStep) }}>
            <Marker marker={block.marker} {...(onToggleTask ? { onToggle: () => onToggleTask(block.line) } : {})} />
            <span>{block.time && <span class="hb-md-time">{block.time}{"  "}</span>}<Inline text={block.text} {...link} /></span>
          </div>
        );
      }
    }
  };
  return <div class="hb-md hb-selectable">{blocks.map(draw)}</div>;
}

export type MarkdownCommand = { kind: "bold" } | { kind: "style"; style: LineStyle } | { kind: "insertTime"; time: string };

export interface MarkdownEditorHandle {
  perform(command: MarkdownCommand): void;
}

export interface HubMarkdownEditorProps {
  label: string;
  value: string;
  /** Buttons above the editor work it through this. */
  handle?: RefObject<MarkdownEditorHandle | null>;
  minHeight: number;
  maxHeight: number;
  onInput: (value: string) => void;
  /** Ctrl or Command with Return. */
  onSubmit?: () => void;
  onCancel?: () => void;
}

/** Puts an edit in through the browser, so Ctrl+Z takes it back. */
function perform(box: HTMLTextAreaElement, edit: MarkdownEdit): void {
  box.focus();
  box.setSelectionRange(edit.range.start, edit.range.end);
  const done = edit.replacement === "" ? document.execCommand("delete") : document.execCommand("insertText", false, edit.replacement);
  if (!done && edit.range.start !== edit.range.end + edit.replacement.length) {
    box.value = applyEdit(box.value, edit);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  }
  box.setSelectionRange(edit.selection.start, edit.selection.end);
}

/** Opens with the caret at the end. Return continues a list, Tab and Shift-Tab move its items, Ctrl+B makes bold. */
export function HubMarkdownEditor({ label, value, handle, minHeight, maxHeight, onInput, onSubmit, onCancel }: HubMarkdownEditorProps): JSX.Element {
  const box = useRef<HTMLTextAreaElement>(null);
  const isComposing = useRef(false);
  const { fontScale, contentWidth } = useHub();
  const selected = (): { start: number; end: number } => ({ start: box.current!.selectionStart, end: box.current!.selectionEnd });
  useEffect(() => {
    const node = box.current!;
    node.focus({ preventScroll: true });
    node.setSelectionRange(node.value.length, node.value.length);
  }, []);
  useLayoutEffect(() => {
    const node = box.current!;
    node.style.height = "0";
    node.style.height = `${Math.min(Math.max(node.scrollHeight + 2, minHeight), maxHeight)}px`;
  }, [value, fontScale, contentWidth, minHeight, maxHeight]);
  if (handle) {
    handle.current = {
      perform(command) {
        const node = box.current;
        if (!node || isComposing.current) return;
        const [text, selection] = [node.value, selected()];
        if (command.kind === "bold") perform(node, toggleBold(text, selection));
        else if (command.kind === "style") perform(node, toggleStyle(command.style, text, selection));
        else perform(node, insertTime(command.time, text, selection));
      },
    };
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (isComposingKey(event)) return;
    const node = box.current!;
    const isCommand = event.ctrlKey || event.metaKey;
    let edit: MarkdownEdit | undefined;
    if (event.key === "Enter" && isCommand) onSubmit?.();
    else if (event.key === "Escape" && onCancel) onCancel();
    else if (event.key.toLowerCase() === "b" && isCommand) edit = toggleBold(node.value, selected());
    else if (event.key === "Enter" && !event.shiftKey && !event.altKey) edit = newline(node.value, selected());
    else if (event.key === "Tab" && !isCommand) edit = indented(node.value, selected(), event.shiftKey);
    else return;
    if (edit) perform(node, edit);
    // A Return that only breaks the line is the browser's, and not the dialog's main button.
    else if (event.key === "Tab") return;
    else if (event.key === "Enter" && !isCommand) return event.stopPropagation();
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <textarea
      ref={box} class="hb-field hb-area hb-md-editor hb-focus-always" aria-label={label} value={value} spellcheck={false} onInput={(event) => onInput(event.currentTarget.value)} onKeyDown={onKeyDown}
      onCompositionStart={() => { isComposing.current = true; }} onCompositionEnd={() => { isComposing.current = false; }}
    />
  );
}
