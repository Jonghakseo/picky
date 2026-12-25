/** A table of fixed columns under a heading that stays, scrolling both ways inside at most 480 points. */
import type { JSX } from "preact";
import { classes, px } from "../components/environment";
import { HubVirtualRows } from "../components/virtual-rows";

export interface Column<Row> {
  title: string;
  width: number;
  isNumber?: boolean;
  value: (row: Row) => string;
  /** Medium weight in the text color. */
  isStrong?: (row: Row) => boolean;
}

/** The first column wraps and can be selected; the others are one line, with their whole value as a tooltip. */
export function StatisticsTable<Row>({ label, columns, rows, rowHeight, keyOf }: { label: string; columns: readonly Column<Row>[]; rows: readonly Row[]; rowHeight: number; keyOf: (row: Row) => string }): JSX.Element {
  const cell = (column: Column<Row>): object => ({ style: { width: px(column.width) }, ...(column.isNumber ? { "data-number": "" } : {}) });
  const width = columns.reduce((sum, column) => sum + column.width, 16 * (columns.length - 1));
  return (
    <div class="hb-card st-table" role="table" aria-label={label} aria-rowcount={rows.length + 1} tabIndex={0}>
      <div class="st-table-body" style={{ width: px(width) }}>
        <div class="st-table-head" role="row" aria-rowindex={1}>{columns.map((column) => <span key={column.title} role="columnheader" class="hb-selectable" {...cell(column)}>{column.title}</span>)}</div>
        <HubVirtualRows keys={rows.map(keyOf)} estimate={rowHeight} scroller=".st-table">
          {(index) => {
            const row = rows[index]!;
            return (
              <div class="st-table-row" role="row" aria-rowindex={index + 2} style={{ minHeight: px(rowHeight) }}>
                {columns.map((column, at) => <span key={column.title} role="cell" title={column.value(row)} class={classes(at === 0 ? "st-table-title hb-selectable" : "hb-cut", (at === 0 || column.isStrong?.(row)) && "st-strong")} {...cell(column)}>{column.value(row)}</span>)}
              </div>
            );
          }}
        </HubVirtualRows>
      </div>
    </div>
  );
}
