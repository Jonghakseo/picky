/** Draws the Hub's Markdown documents (`PickyMarkdownDocumentView`). They are written in `HubMarkdownEditor.tsx`. */
import { Lexer, type Token, type Tokens } from "marked";
import type { ComponentChildren, JSX } from "preact";
import { useMemo } from "preact/hooks";
import { hubTokens } from "../../desktop/tokens/hub";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { LinkTokenizer } from "../../room/markdown/inline";
import { px } from "../components/environment";
import { parseDocument, type ListMarker, type MarkdownBlock } from "./document";

export * from "./HubMarkdownEditor";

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
  const tokens = useMemo(() => new Lexer({ gfm: true, tokenizer: new LinkTokenizer() }).inlineTokens(text), [text]);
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
