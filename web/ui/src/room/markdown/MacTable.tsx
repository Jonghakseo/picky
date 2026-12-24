/**
 * A table as the Mac's bubble draws it (PickyBubbleMarkdownTableView.swift). Columns share the bubble's width and wrap between words; a
 * table of four or more columns that is squeezed turns into one card per row, so that no column scrolls out of sight.
 */
import type { ComponentChildren, JSX } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { TableAlignment } from "./mac-blocks";

/** `PickyMarkdownTableLayoutPolicy`. The width is before the font scale. */
const CARD_COLUMNS = 4;
const CARD_WIDTH = 440;

export const usesCards = (columns: number, narrowest: number, available: number, scale: number): boolean =>
  columns >= CARD_COLUMNS && (available < CARD_WIDTH * scale || narrowest > available);

/** A first column of short values reads as a row number, which a card's title takes in front of the second column. */
export const firstColumnIsIndex = (rows: readonly string[][]): boolean =>
  rows.length > 0 && rows.every(([first = ""]) => first.trim() !== "" && [...first.trim()].length <= 3);

export interface MacTableProps {
  headers: string[];
  rows: string[][];
  alignments: TableAlignment[];
  inline: (text: string) => ComponentChildren;
  turnsIntoCards: boolean;
}

export function MacTable({ headers, rows, alignments, inline, turnsIntoCards }: MacTableProps): JSX.Element {
  const host = useRef<HTMLDivElement>(null);
  const [isCards, setCards] = useState(false);
  const columns = headers.length;
  useLayoutEffect(() => {
    const node = host.current;
    if (!node || !turnsIntoCards || columns < CARD_COLUMNS) return;
    const measure = (): void => setCards(usesCards(columns, ...measured(node)));
    measure();
    // The column the bubble may fill, and the table itself, which the font scale changes.
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    const column = node.closest(".msgs");
    if (column) observer.observe(column);
    return () => observer.disconnect();
  }, [columns, rows, turnsIntoCards]);

  // An empty cell keeps the height of a line.
  const cell = (text: string): ComponentChildren => (text === "" ? "\u00A0" : inline(text));
  return (
    <div class="md-table" ref={host}>
      <div class="md-table-scroll" hidden={isCards}>
        <table>
          <thead><tr>{headers.map((text, column) => <th key={column} style={{ textAlign: alignments[column] }}>{cell(text)}</th>)}</tr></thead>
          <tbody>{rows.map((row, index) => <tr key={index}>{row.map((text, column) => <td key={column} style={{ textAlign: alignments[column] }}>{cell(text)}</td>)}</tr>)}</tbody>
        </table>
      </div>
      {isCards ? <Cards headers={headers} rows={rows} cell={cell} /> : null}
    </div>
  );
}

function Cards({ headers, rows, cell }: { headers: string[]; rows: string[][]; cell: (text: string) => ComponentChildren }): JSX.Element {
  const details = firstColumnIsIndex(rows) ? 2 : 1;
  return (
    <div class="md-cards">
      {rows.map((row, index) => (
        <div class="md-card" key={index}>
          <div class="md-card-title">{cell(details === 2 ? `${row[0]}. ${row[1]}` : row[0]!)}</div>
          {headers.slice(details).map((header, column) => [
            <div class="md-card-label" key={`label-${column}`}>{cell(header)}</div>,
            <div class="md-card-value" key={`value-${column}`}>{cell(row[column + details]!)}</div>,
          ])}
        </div>
      ))}
    </div>
  );
}

/**
 * The narrowest the grid can get without breaking a word, the width a bubble full of text would give it, and the font scale. The bubble
 * hugs what is in it, so its full width shows only while something wide is; nothing of this is painted.
 */
function measured(host: HTMLElement): [narrowest: number, available: number, scale: number] {
  const grid = host.querySelector<HTMLElement>(".md-table-scroll")!;
  const table = grid.querySelector("table")!;
  const wasHidden = grid.hidden;
  grid.hidden = false;
  host.style.width = "100vw";
  const available = host.parentElement!.clientWidth;
  host.style.width = "";
  table.style.width = "min-content";
  const narrowest = table.offsetWidth;
  table.style.width = "";
  grid.hidden = wasHidden;
  return [narrowest, available, Number.parseFloat(getComputedStyle(host).getPropertyValue("--hud-font-scale")) || 1];
}
