/** Which row of an open menu the keyboard goes to. */

export interface KeyRow {
  title: string;
  disabled?: boolean;
}

/** Undefined for a key that moves nothing. `active` is -1 while no row is marked. */
export function movedRow(rows: readonly KeyRow[], active: number, key: string): number | undefined {
  const usable = rows.flatMap((row, index) => (row.disabled ? [] : [index]));
  if (usable.length === 0) return undefined;
  switch (key) {
    case "ArrowDown": return usable.find((index) => index > active) ?? usable.at(-1);
    case "ArrowUp": return active < 0 ? usable.at(-1) : (usable.filter((index) => index < active).at(-1) ?? usable[0]);
    case "Home": return usable[0];
    case "End": return usable.at(-1);
    default: return undefined;
  }
}

/** Typing goes to the next row that starts with it. One letter again moves on to the row after. */
export function typedRow(rows: readonly KeyRow[], active: number, typed: string): number | undefined {
  const text = typed.toLocaleLowerCase();
  if (text === "") return undefined;
  const start = [...text].length === 1 ? active + 1 : Math.max(active, 0);
  const order = rows.map((_, index) => (index + start) % rows.length);
  return order.find((index) => !rows[index]!.disabled && rows[index]!.title.toLocaleLowerCase().startsWith(text));
}
