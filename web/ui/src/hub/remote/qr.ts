/**
 * QR codes for the two links the page shows. Bytes only, correction level M as on the Mac (it stays readable from a phone in the
 * hand), versions 1 to 10: up to 213 bytes, and a pairing link has about 60.
 */

/** Level M, by version: data bytes per block, by block, and correction bytes in each. */
const BLOCKS: readonly { data: readonly number[]; correction: number }[] = [
  { data: [16], correction: 10 }, { data: [28], correction: 16 }, { data: [44], correction: 26 }, { data: [32, 32], correction: 18 }, { data: [43, 43], correction: 24 },
  { data: [27, 27, 27, 27], correction: 16 }, { data: [31, 31, 31, 31], correction: 18 }, { data: [38, 38, 39, 39], correction: 22 }, { data: [36, 36, 36, 37, 37], correction: 22 }, { data: [43, 43, 43, 43, 44], correction: 26 },
];
const ALIGNMENT: readonly (readonly number[])[] = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

const EXP: number[] = [];
const LOG: number[] = [];
for (let power = 0, value = 1; power < 255; power += 1) {
  EXP[power] = value;
  LOG[value] = power;
  value = value & 0x80 ? (value << 1) ^ 0x11d : value << 1;
}
const times = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : EXP[(LOG[a]! + LOG[b]!) % 255]!);

/** The remainder of `data` divided by the generator of that degree. */
function correctionBytes(data: readonly number[], degree: number): number[] {
  let generator = [1];
  for (let root = 0; root < degree; root += 1) {
    const next = [...generator, 0];
    generator.forEach((factor, index) => { next[index + 1]! ^= times(factor, EXP[root]!); });
    generator = next;
  }
  const rest = [...data, ...Array<number>(degree).fill(0)];
  for (let index = 0; index < data.length; index += 1) {
    const lead = rest[index]!;
    generator.forEach((factor, offset) => { rest[index + offset]! ^= times(factor, lead); });
  }
  return rest.slice(data.length);
}

function codewords(bytes: Uint8Array, version: number): number[] {
  const { data: sizes, correction } = BLOCKS[version - 1]!;
  const capacity = sizes.reduce((sum, size) => sum + size, 0);
  const lengthBits = version < 10 ? 8 : 16;
  let bits = "0100" + bytes.length.toString(2).padStart(lengthBits, "0") + [...bytes].map((byte) => byte.toString(2).padStart(8, "0")).join("");
  bits += "0".repeat(Math.min(4, capacity * 8 - bits.length));
  bits += "0".repeat((8 - (bits.length % 8)) % 8);
  const data = bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2));
  for (let pad = 0; data.length < capacity; pad += 1) data.push(pad % 2 === 0 ? 0xec : 0x11);
  let start = 0;
  const blocks = sizes.map((size) => data.slice(start, (start += size)));
  const corrections = blocks.map((block) => correctionBytes(block, correction));
  const woven = (parts: number[][]): number[] => Array.from({ length: Math.max(...parts.map((part) => part.length)) }, (_, index) => parts.flatMap((part) => (index < part.length ? [part[index]!] : []))).flat();
  return [...woven(blocks), ...woven(corrections)];
}

/** Bits followed by their check bits (BCH), as format and version are written. */
function checked(value: number, polynomial: number, bits: number): number {
  let rest = value << bits;
  for (let shift = 31 - Math.clz32(rest) - bits; rest >> bits !== 0; shift = 31 - Math.clz32(rest) - bits) rest ^= polynomial << shift;
  return (value << bits) | rest;
}

const MASKS: readonly ((row: number, column: number) => boolean)[] = [
  (y, x) => (y + x) % 2 === 0, (y) => y % 2 === 0, (_, x) => x % 3 === 0, (y, x) => (y + x) % 3 === 0,
  (y, x) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0, (y, x) => ((y * x) % 2) + ((y * x) % 3) === 0, (y, x) => (((y * x) % 2) + ((y * x) % 3)) % 2 === 0, (y, x) => (((y + x) % 2) + ((y * x) % 3)) % 2 === 0,
];

/** The standard's four penalties; the mask with the least is used. */
function penalty(grid: readonly (readonly boolean[])[]): number {
  const size = grid.length;
  let points = 0;
  let dark = 0;
  const lines = [...grid, ...grid.map((_, column) => grid.map((row) => row[column]!))];
  for (const line of lines) {
    const text = line.map((cell) => (cell ? "1" : "0")).join("");
    for (const [run] of text.matchAll(/0{5,}|1{5,}/g)) points += run.length - 2;
    for (let at = 0; at + 11 <= size; at += 1) if (["10111010000", "00001011101"].includes(text.slice(at, at + 11))) points += 40;
  }
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    if (grid[y]![x]) dark += 1;
    if (y > 0 && x > 0 && grid[y]![x] === grid[y - 1]![x] && grid[y]![x] === grid[y]![x - 1] && grid[y]![x] === grid[y - 1]![x - 1]) points += 3;
  }
  return points + Math.floor(Math.abs((dark * 100) / size ** 2 - 50) / 5) * 10;
}

/** Rows of dark (true) and light cells, without the quiet border; undefined for a text that does not fit. */
export function qrCode(text: string): boolean[][] | undefined {
  const bytes = new TextEncoder().encode(text);
  const version = BLOCKS.findIndex(({ data }, index) => bytes.length + (index < 9 ? 2 : 3) <= data.reduce((sum, size) => sum + size, 0)) + 1;
  if (bytes.length === 0 || version === 0) return undefined;
  const size = version * 4 + 17;
  const fixed: (boolean | undefined)[][] = Array.from({ length: size }, () => Array<boolean | undefined>(size).fill(undefined));
  const put = (y: number, x: number, isDark: boolean): void => { if (y >= 0 && x >= 0 && y < size && x < size) fixed[y]![x] = isDark; };
  for (const [top, left] of [[0, 0], [0, size - 7], [size - 7, 0]] as const) {
    for (let y = -1; y <= 7; y += 1) for (let x = -1; x <= 7; x += 1) {
      const ring = Math.max(Math.abs(y - 3), Math.abs(x - 3));
      put(top + y, left + x, ring !== 2 && ring !== 4);
    }
  }
  const centers = ALIGNMENT[version - 1]!;
  for (const y of centers) for (const x of centers) {
    if (fixed[y]![x] !== undefined) continue;
    for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) put(y + dy, x + dx, Math.max(Math.abs(dy), Math.abs(dx)) !== 1);
  }
  for (let at = 8; at < size - 8; at += 1) {
    fixed[6]![at] ??= at % 2 === 0;
    fixed[at]![6] ??= at % 2 === 0;
  }
  if (version >= 7) {
    const bits = checked(version, 0x1f25, 12);
    for (let bit = 0; bit < 18; bit += 1) {
      const [long, short] = [Math.floor(bit / 3), size - 11 + (bit % 3)];
      put(long, short, ((bits >> bit) & 1) === 1);
      put(short, long, ((bits >> bit) & 1) === 1);
    }
  }
  /** Level M is 00. */
  const format = (mask: number, write: (y: number, x: number, isDark: boolean) => void): void => {
    const bits = checked(mask, 0x537, 10) ^ 0x5412;
    for (let bit = 0; bit < 15; bit += 1) {
      const isDark = ((bits >> bit) & 1) === 1;
      write(bit < 6 ? bit : bit < 8 ? bit + 1 : size - 15 + bit, 8, isDark);
      write(8, bit < 8 ? size - 1 - bit : bit === 8 ? 7 : 14 - bit, isDark);
    }
    write(size - 8, 8, true);
  };
  format(0, put);

  const stream = codewords(bytes, version).map((byte) => byte.toString(2).padStart(8, "0")).join("");
  const cells: [y: number, x: number][] = [];
  for (let right = size - 1, isUp = true; right > 0; right -= 2, isUp = !isUp) {
    if (right === 6) right -= 1;
    for (let step = 0; step < size; step += 1) for (const x of [right, right - 1]) {
      const y = isUp ? size - 1 - step : step;
      if (fixed[y]![x] === undefined) cells.push([y, x]);
    }
  }
  const masked = MASKS.map((mask, index) => {
    const grid = fixed.map((row) => row.map((cell) => cell ?? false));
    cells.forEach(([y, x], at) => { grid[y]![x] = (stream[at] === "1") !== mask(y, x); });
    format(index, (y, x, isDark) => { grid[y]![x] = isDark; });
    return grid;
  });
  return masked.reduce((best, grid) => (penalty(grid) < penalty(best) ? grid : best));
}

/** One path over all dark cells, a point each. */
export const qrPath = (code: readonly (readonly boolean[])[]): string => code.map((row, y) => row.map((isDark, x) => (isDark ? `M${x} ${y}h1v1h-1z` : "")).join("")).join("");
