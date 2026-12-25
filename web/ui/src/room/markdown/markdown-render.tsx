/**
 * The markdown renderer for conversation bubbles and file previews, in a chunk of its own: `Markdown.tsx` loads it the
 * first time a room or a preview needs it, so the first load does not carry `marked`.
 *
 * Only `marked`'s lexer runs; the tokens become VNodes here. Nothing ever
 * reaches `innerHTML`, so an agent reply cannot inject markup: a raw HTML token
 * renders as the text the model wrote.
 *
 * Block spacing and type follow the HUD bubble renderer
 * (`Picky/HUD/PickyMarkdownBlockSpacing.swift`, `PickyBubbleMarkdownContentView.swift`,
 * `Picky/HUD/Artifacts/PickyReportViewer.swift`); the values live in room.css.
 */
import type { Tokens, TokensList, Token } from "marked";
import type { ComponentChildren, CSSProperties, JSX } from "preact";

import { classifyLink } from "../policy/links";
import { CodeBlock } from "./CodeBlock";
import { isBareLink, isLineBreak, lexDocument, lexLine, shownText, withoutJoiners, withoutOuterBreaks } from "./inline";
import { macBlocks, quotedSource, type MacBlock } from "./mac-blocks";
import { MacTable } from "./MacTable";
import type { MarkdownForm, MarkdownParts, MarkdownProps } from "./Markdown";
import { MermaidBlock } from "./MermaidBlock";

/** The document as elements. A plain function: `Markdown` calls it inside its own render. */
export function renderMarkdown({ text, onOpenExternal, onOpenFile, class: className, form = "document", line, parts }: MarkdownProps): JSX.Element {
  if (line) {
    const link: DrawLink | undefined = line === "label" ? (_href, label, key) => <span key={key} class="md-link-words">{label}</span> : parts?.link;
    return <div class={className ?? "md"}><p>{renderInline(lexLine(text), { onOpenExternal, onOpenFile, breaks: true, ...(link ? { link } : {}) })}</p></div>;
  }
  if (form === "macMessage" || form === "macDocument") {
    return <div class={`${className ?? "md"} md--mac`}>{renderMacBlocks((parts?.blocks ?? macBlocks)(text), form, { onOpenExternal, onOpenFile, breaks: true, ...parts })}</div>;
  }
  const tokens = lexed(text);
  if (!tokens) {
    // A malformed document still has to show its text rather than disappear.
    return <div class={className ?? "md"}><p>{text}</p></div>;
  }
  const context: RenderContext = { onOpenExternal, onOpenFile, breaks: form === "message" };
  return <div class={className ?? "md"}>{renderBlocks(tokens, context)}</div>;
}

/**
 * Recently lexed texts. A bubble draws again when its row opens, folds, or comes back into the
 * history window, and the same text always lexes to the same tokens; the renderer only reads them.
 * Bounded in count, and a document as long as a file preview is not kept at all.
 */
const LEXED_CACHE_LIMIT = 300;
const LEXED_CACHE_MAX_CHARS = 64 * 1024;
const lexedCache = new Map<string, TokensList | Token[] | null>();

function lexed(text: string): TokensList | Token[] | null {
  if (text.length > LEXED_CACHE_MAX_CHARS) return lexOrNull(text);
  const held = lexedCache.get(text);
  if (held !== undefined) {
    // Map order is insertion order: re-inserting keeps recently used texts last.
    lexedCache.delete(text);
    lexedCache.set(text, held);
    return held;
  }
  const tokens = lexOrNull(text);
  lexedCache.set(text, tokens);
  if (lexedCache.size > LEXED_CACHE_LIMIT) {
    const oldest = lexedCache.keys().next().value;
    if (oldest !== undefined) lexedCache.delete(oldest);
  }
  return tokens;
}

function lexOrNull(text: string): TokensList | Token[] | null {
  try {
    return lexDocument(text);
  } catch {
    return null;
  }
}

/** Draws a link where the text is a document of its own (`src/reading/`). */
export type DrawLink = (href: string, label: ComponentChildren, key: number) => ComponentChildren;

/** A line `lexLine` read, for a reader that lays the blocks out by itself. */
export const inlineMarkdown = (line: Token[], link: DrawLink): ComponentChildren[] => renderInline(line, { breaks: true, link });

interface RenderContext {
  link?: DrawLink;
  code?: MarkdownParts["code"];
  line?: MarkdownParts["line"];
  onOpenExternal?: (url: string) => void;
  onOpenFile?: (path: string) => void;
  /** A line break inside a paragraph shows as one, instead of as the space CommonMark makes of it. */
  breaks: boolean;
}

/** The Mac's blocks: neighboring bullets are one list, and a bubble shows a quote as the text the agent wrote. */
function renderMacBlocks(blocks: readonly MacBlock[], form: MarkdownForm, context: RenderContext): ComponentChildren[] {
  const inline = (text: string): ComponentChildren[] => renderInline((context.line ?? lexLine)(text), context);
  const elements: ComponentChildren[] = [];
  let bullets: JSX.Element[] | undefined;
  blocks.forEach((block, key) => {
    if (block.kind === "bullet") {
      if (!bullets) elements.push(<ul key={key}>{(bullets = [])}</ul>);
      bullets!.push(<li key={key}><p>{inline(block.text)}</p></li>);
      return;
    }
    bullets = undefined;
    elements.push(renderMacBlock(block, form, inline, key, context.code));
  });
  return elements;
}

function renderMacBlock(block: Exclude<MacBlock, { kind: "bullet" }>, form: MarkdownForm, inline: (text: string) => ComponentChildren[], key: number, code?: MarkdownParts["code"]): JSX.Element {
  switch (block.kind) {
    case "heading": {
      const Heading = block.level === 1 ? "h1" : block.level === 2 ? "h2" : "h3";
      return <Heading key={key}>{inline(block.text)}</Heading>;
    }
    case "code": return code?.(block.text, key) ?? <CodeBlock key={key} text={block.text} />;
    case "mermaid": return <MermaidBlock key={key} source={block.text} fallback={code?.(block.text, key)} />;
    case "table": return <MacTable key={key} {...block} inline={inline} turnsIntoCards={form === "macMessage"} />;
    case "quote": return form === "macMessage" ? <p key={key}>{inline(quotedSource(block.text))}</p> : <blockquote key={key}><p>{inline(block.text)}</p></blockquote>;
    default: return <p key={key}>{inline(block.text)}</p>;
  }
}

function renderBlocks(tokens: Token[], context: RenderContext): ComponentChildren[] {
  return tokens.map((token, index) => renderBlock(token, context, index));
}

function renderBlock(token: Token, context: RenderContext, key: number): ComponentChildren {
  switch (token.type) {
    case "space":
      return null;
    case "heading": {
      const heading = token as Tokens.Heading;
      const level = Math.min(Math.max(heading.depth, 1), 3);
      const children = renderInline(heading.tokens ?? [], context);
      if (level === 1) return <h1 key={key}>{children}</h1>;
      if (level === 2) return <h2 key={key}>{children}</h2>;
      return <h3 key={key}>{children}</h3>;
    }
    case "paragraph": {
      const paragraph = token as Tokens.Paragraph;
      return <p key={key}>{renderInline(paragraph.tokens ?? [], context)}</p>;
    }
    case "text": {
      const text = token as Tokens.Text;
      return <p key={key}>{text.tokens ? renderInline(text.tokens, context) : renderText(text.text, context)}</p>;
    }
    case "code": {
      const code = token as Tokens.Code;
      if (isMermaidFence(code.lang)) return <MermaidBlock key={key} source={code.text} />;
      return <CodeBlock key={key} text={code.text} lang={code.lang} />;
    }
    case "blockquote": {
      const quote = token as Tokens.Blockquote;
      return <blockquote key={key}>{renderBlocks(quote.tokens ?? [], { ...context, breaks: true })}</blockquote>;
    }
    case "list": {
      const list = token as Tokens.List;
      const items = list.items.map((item, itemIndex) => renderListItem(item, context, itemIndex));
      if (list.ordered) {
        const start = typeof list.start === "number" ? list.start : 1;
        return (
          <ol key={key} start={start}>
            {items}
          </ol>
        );
      }
      return <ul key={key}>{items}</ul>;
    }
    case "table":
      return renderTable(token as Tokens.Table, context, key);
    case "hr":
      return <hr key={key} />;
    case "html": {
      // Raw HTML is shown as the text it is; the renderer never parses it.
      const html = token as Tokens.HTML;
      return <p key={key} class="md-raw">{html.text}</p>;
    }
    case "def":
      return null;
    default: {
      const raw = (token as { raw?: string }).raw ?? "";
      return raw.trim().length > 0 ? <p key={key}>{raw}</p> : null;
    }
  }
}

/** A fence whose info string starts with `mermaid`, as the Mac parser reads it. */
export function isMermaidFence(lang: string | undefined): boolean {
  return (lang ?? "").trim().split(/\s+/)[0]?.toLowerCase() === "mermaid";
}

function renderListItem(item: Tokens.ListItem, context: RenderContext, key: number): ComponentChildren {
  const children = item.tokens ? renderBlocks(item.tokens, context) : item.text;
  if (item.task) {
    return (
      <li key={key} class="md-task">
        <span class={item.checked ? "md-checkbox is-checked" : "md-checkbox"} aria-hidden="true" />
        <span class="md-task-body">{children}</span>
      </li>
    );
  }
  return <li key={key}>{children}</li>;
}

function renderTable(table: Tokens.Table, context: RenderContext, key: number): ComponentChildren {
  return (
    <div key={key} class="md-table-scroll">
      <table>
        <thead>
          <tr>
            {table.header.map((cell, index) => (
              <th key={index} style={alignStyle(table.align[index])}>
                {renderInline(cell.tokens ?? [], context)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, index) => (
                <td key={index} style={alignStyle(table.align[index])}>
                  {renderInline(cell.tokens ?? [], context)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function alignStyle(align: "center" | "left" | "right" | null | undefined): CSSProperties | undefined {
  return align ? { textAlign: align } : undefined;
}

/** Running text, with its line breaks where the document keeps them. */
function renderText(text: string, context: RenderContext): ComponentChildren {
  const shown = shownText(text);
  if (!context.breaks || !shown.includes("\n")) return shown;
  return shown.split("\n").flatMap((line, index) => (index === 0 ? [line] : [<br key={index} />, line]));
}

function renderInline(tokens: Token[], context: RenderContext): ComponentChildren[] {
  return withoutOuterBreaks(tokens).map((token, index) => renderInlineToken(token, context, index));
}

function renderInlineToken(token: Token, context: RenderContext, key: number): ComponentChildren {
  if (isLineBreak(token)) return <br key={key} />;
  switch (token.type) {
    case "text": {
      const text = token as Tokens.Text;
      return text.tokens ? renderInline(text.tokens, context) : renderText(text.text, context);
    }
    case "escape":
      return (token as Tokens.Escape).text;
    case "strong": {
      const strong = token as Tokens.Strong;
      return <strong key={key}>{renderInline(strong.tokens ?? [], context)}</strong>;
    }
    case "em": {
      const em = token as Tokens.Em;
      return <em key={key}>{renderInline(em.tokens ?? [], context)}</em>;
    }
    case "del": {
      const del = token as Tokens.Del;
      return <del key={key}>{renderInline(del.tokens ?? [], context)}</del>;
    }
    case "codespan":
      return <code key={key}>{(token as Tokens.Codespan).text}</code>;
    case "link":
      return renderLink(token as Tokens.Link, context, key);
    case "image": {
      // Remote images would reach outside the app; the alt text is what the
      // model meant to convey anyway.
      const image = token as Tokens.Image;
      return <span key={key} class="md-image">{image.text || image.href}</span>;
    }
    case "html":
      return withoutJoiners((token as Tokens.HTML).text);
    default:
      return withoutJoiners((token as { raw?: string }).raw ?? "");
  }
}

/** `[words](C:\Users\me\.pi)`: Markdown would take the backslash before a dot for an escape. */
const DRIVE_TARGET = /\]\(\s*(?:<([a-z]:\\[^<>]*)>|([a-z]:\\[^\s()]*))/i;

function renderLink(link: Tokens.Link, context: RenderContext, key: number): ComponentChildren {
  const label = isBareLink(link) ? withoutJoiners(link.text) : link.tokens && link.tokens.length > 0 ? renderInline(link.tokens, context) : link.text || link.href;
  if (context.link) return context.link(withoutJoiners(DRIVE_TARGET.exec(link.raw)?.slice(1).find(Boolean) ?? link.href), label, key);
  const target = classifyLink(withoutJoiners(link.href));
  if (target.kind === "external") {
    return (
      <a
        key={key}
        href={target.url}
        rel="noreferrer noopener"
        target="_blank"
        onClick={(event: MouseEvent) => {
          if (!context.onOpenExternal) return;
          event.preventDefault();
          context.onOpenExternal(target.url);
        }}
      >
        {label}
      </a>
    );
  }
  if (target.kind === "file" && context.onOpenFile) {
    const path = target.path;
    return (
      <button
        key={key}
        type="button"
        class="md-file-link"
        onClick={() => context.onOpenFile?.(path)}
      >
        {label}
      </button>
    );
  }
  return <span key={key}>{label}</span>;
}
