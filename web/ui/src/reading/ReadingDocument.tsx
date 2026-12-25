/**
 * A text to read, in one piece: an answer, an inbox item, a meeting's notes, a report, the fields of a Task (`PickyReadingText`). A drag
 * selects across every block. styles.ts has the four looks.
 */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { classifyLink } from "../room/policy/links";
import { inlineMarkdown, type DrawLink } from "../room/markdown/markdown-render";
import { MermaidBlock } from "../room/markdown/MermaidBlock";
import { keptBlocks, keptLine } from "./kept-markdown";
import { ReadingMenu, useTextMenu, type TextMenuProps } from "./text-menu";
import { columnWidths, gapAbove, READING_STYLES, type ReadingBlock, type ReadingPreset, type ReadingStyle } from "./styles";
import "./reading.css";

export type { ReadingBlock, ReadingPreset } from "./styles";
export const readingBlocks = (markdown: string): readonly ReadingBlock[] => keptBlocks(markdown);

export interface ReadingDocumentProps {
  /** Markdown, or blocks a page put together. Drawn again only when these, by value, change: a selection outlives other updates. */
  text: string | readonly ReadingBlock[];
  preset: ReadingPreset;
  /** A web address or one of Picky's own (`picky://`). Without it a web address opens as the shell opens any, and Picky's are only words. */
  onOpenLink?: (url: string) => void;
  /** A path as it is written. Without it a path is only words. */
  onOpenFile?: (path: string) => void;
  /** With it the text's menu offers a reply, to all of it or to what is selected. */
  onReply?: (selection?: string) => void;
  /** Draws the text's menu in the look of the window. */
  menu?: (props: TextMenuProps) => JSX.Element;
}

const scaled = (points: number): string => `calc(${points}px * var(--rd-scale))`;

export function ReadingDocument({ text, preset, menu: Menu = ReadingMenu, ...actions }: ReadingDocumentProps): JSX.Element {
  const style = READING_STYLES[preset];
  const current = useRef(actions);
  current.current = actions;
  const key = typeof text === "string" ? text : JSON.stringify(text);
  const opensFiles = actions.onOpenFile !== undefined;
  const opensLinks = actions.onOpenLink !== undefined;
  const content = useMemo(() => {
    const link: DrawLink = (href, label, index) => drawLink(href, label, index, { opensFiles, opensLinks }, (target) => {
      if (target.isFile) current.current.onOpenFile?.(target.address);
      else current.current.onOpenLink?.(target.address);
    });
    return drawBlocks(typeof text === "string" ? readingBlocks(text) : text, style, (words) => inlineMarkdown(keptLine(words), link));
  }, [key, preset, opensFiles, opensLinks]);
  const { open, menu } = useTextMenu(actions.onReply);
  return (
    <>
      <div class={`rd rd-${preset}`} style={variables(style)} onContextMenu={open}>{content}</div>
      {menu && <Menu {...menu} />}
    </>
  );
}

const variables = ({ body, weight, leading, indent, code, table, label, lineGap }: ReadingStyle): Record<string, string | number> => ({
  "--rd-body": `${body}px`, "--rd-weight": weight, "--rd-multiple": "multiple" in leading ? leading.multiple : 1, "--rd-extra": `${"extra" in leading ? leading.extra : 0}px`,
  "--rd-indent": `${indent}px`, "--rd-code": `${code[0]}px`, "--rd-code-padding": `${code[1]}px`, "--rd-table": `${table[0]}px`, "--rd-cell-x": `${table[1]}px`, "--rd-cell-y": `${table[2]}px`,
  "--rd-label": `${label[0]}px`, "--rd-line-gap": `${lineGap}px`,
});

type Inline = (text: string) => ComponentChildren;

function drawBlocks(blocks: readonly ReadingBlock[], style: ReadingStyle, inline: Inline): JSX.Element[] {
  const elements: JSX.Element[] = [];
  let bullets: JSX.Element[] | undefined;
  blocks.forEach((block, key) => {
    const above = { marginTop: scaled(gapAbove(block, blocks[key - 1], style)) };
    if (block.kind !== "bullet") {
      bullets = undefined;
      elements.push(drawBlock(block, style, inline, key, above));
      return;
    }
    if (bullets) bullets.push(<li key={key} style={above}>{inline(block.text)}</li>);
    else elements.push(<ul key={key} style={above}>{(bullets = [<li key={key}>{inline(block.text)}</li>])}</ul>);
  });
  return elements;
}

function drawBlock(block: Exclude<ReadingBlock, { kind: "bullet" }>, style: ReadingStyle, inline: Inline, key: number, above: { marginTop: string }): JSX.Element {
  switch (block.kind) {
    case "heading": {
      const Heading = `h${block.level}` as "h1";
      const at = Math.min(block.level, style.headings.length) - 1;
      const [first, others = first] = style.headingWeights;
      return <Heading key={key} class={style.isRounded ? "rd-rounded" : undefined} style={{ ...above, "--rd-size": `${style.headings[at]}px`, fontWeight: block.level === 1 ? first : others }}>{inline(block.text)}</Heading>;
    }
    case "mermaid":
      if (style.isReport) return <div key={key} class="rd-diagram" data-source={block.text} style={above}><MermaidBlock source={block.text} fallback={<Code text={block.text} />} /></div>;
      return <Code key={key} text={block.text} above={above} />;
    case "code": return <Code key={key} text={block.text} above={above} />;
    case "table": return <Table key={key} rows={[block.headers, ...block.rows]} style={style} inline={inline} above={above} />;
    case "quote": return style.hasQuoteBar ? <blockquote key={key} style={above}><p>{inline(block.text)}</p></blockquote> : <p key={key} style={above}>{inline(block.text)}</p>;
    case "label": return <h4 key={key} class="rd-label" style={above}>{block.text}</h4>;
    case "lines": return <div key={key} class={block.isMonospaced ? "rd-lines rd-mono" : "rd-lines"} style={above}>{block.lines.map((line, index) => <p key={index}>{line}</p>)}</div>;
    default: return <p key={key} style={above}>{inline(block.text)}</p>;
  }
}

/** Long lines wrap. There is no copy button: the text is selected like any other. */
const Code = ({ text, above }: { text: string; above?: { marginTop: string } }): JSX.Element => <pre style={above}>{text === "" ? " " : text}</pre>;

let ruler: { context: CanvasRenderingContext2D; family: string } | undefined;
function widthOf(text: string, size: number, weight: number): number {
  ruler ??= { context: document.createElement("canvas").getContext("2d")!, family: getComputedStyle(document.documentElement).getPropertyValue("--hud-font-family") };
  ruler.context.font = `${weight} ${size}px ${ruler.family}`;
  return ruler.context.measureText(text).width;
}

function Table({ rows, style, inline, above }: { rows: readonly (readonly string[])[]; style: ReadingStyle; inline: Inline; above: { marginTop: string } }): JSX.Element {
  // Until the bundled font is here, another one is measured.
  const [hasFonts, setHasFonts] = useState(() => document.fonts.status === "loaded");
  useEffect(() => {
    if (hasFonts) return;
    let isThere = true;
    void document.fonts.ready.then(() => { if (isThere) setHasFonts(true); });
    return () => { isThere = false; };
  }, []);
  // The lines between the cells come on top: a cell's widest line then fits without wrapping.
  const widths = useMemo(() => columnWidths(rows, style.table[1], (text, isHeader) => widthOf(text, style.table[0], isHeader ? 600 : 400)), [rows, hasFonts]);
  const total = widths.reduce((sum, width) => sum + width, 0);
  const [header = [], ...body] = rows;
  // An empty cell keeps the height of a line.
  const cell = (text: string): ComponentChildren => (text === "" ? "\u00A0" : inline(text));
  return (
    <table style={{ ...above, width: `min(${scaled(total)} + ${widths.length + 1}px, var(--rd-column, 100%))` }}>
      <colgroup>{widths.map((width, column) => <col key={column} style={{ width: `${(width / total) * 100}%` }} />)}</colgroup>
      <thead><tr>{header.map((text, column) => <th key={column} scope="col">{cell(text)}</th>)}</tr></thead>
      <tbody>{body.map((row, index) => <tr key={index}>{row.map((text, column) => <td key={column}>{cell(text)}</td>)}</tr>)}</tbody>
    </table>
  );
}

interface LinkTarget {
  address: string;
  isFile: boolean;
}

function targetOf(href: string): LinkTarget | undefined {
  if (/^(?:https?|picky):/i.test(href)) return { address: href, isFile: false };
  const target = classifyLink(href);
  return target.kind === "file" ? { address: target.path, isFile: true } : undefined;
}

/** An `<a>` also for a file: the words of a button take no part in a selection. */
function drawLink(href: string, label: ComponentChildren, key: number, { opensFiles, opensLinks }: { opensFiles: boolean; opensLinks: boolean }, open: (target: LinkTarget) => void): JSX.Element {
  const target = targetOf(href.trim());
  if (!target || (target.isFile ? !opensFiles : !opensLinks && !/^http/i.test(target.address))) return <span key={key}>{label}</span>;
  if (!target.isFile && !opensLinks) return <a key={key} href={target.address} target="_blank" rel="noreferrer noopener">{label}</a>;
  return <a key={key} href={target.address} onClick={(event) => { event.preventDefault(); open(target); }} onAuxClick={(event) => event.preventDefault()}>{label}</a>;
}
