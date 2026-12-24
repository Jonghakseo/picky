/**
 * The hand-drawn look of the agent's drawings: `PickyAnnotationRoughGeometry`. The same drawing always gets the same strokes, on the
 * Mac and here: the seed is FNV-1a over `id:shape:pass` and the numbers come from the same 64-bit generator.
 */
import type { AnnotationPathCommand } from "@picky/client-core/interaction/interaction-state";
import type { Point, Rect } from "./rect";
import { bottom, right } from "./rect";

/** The deviation of the largest shapes, in px. Short lines get less, so the sketch never hides what it marks. */
export const ROUGHNESS = 1.6;
const PASSES = 2;
const WORD = (1n << 64n) - 1n;

export type RoughStroke = readonly AnnotationPathCommand[];

class SeededRandom {
  private state: bigint;

  constructor(name: string) {
    let hash = 1_469_598_103_934_665_603n;
    for (const byte of new TextEncoder().encode(name)) hash = ((hash ^ BigInt(byte)) * 1_099_511_628_211n) & WORD;
    this.state = hash === 0n ? 1n : hash;
  }

  unit(): number {
    this.state = (this.state * 6_364_136_223_846_793_005n + 1_442_695_040_888_963_407n) & WORD;
    return Number(this.state >> 11n) / 9_007_199_254_740_992;
  }

  within(maximum: number): number {
    return (this.unit() * 2 - 1) * maximum;
  }

  signed(minimum: number, maximum: number): number {
    const magnitude = minimum + this.unit() * Math.max(0, maximum - minimum);
    return this.unit() < 0.5 ? -magnitude : magnitude;
  }
}

const along = (point: Point, direction: Point, distance: number): Point => ({ x: point.x + direction.x * distance, y: point.y + direction.y * distance });
const between = (from: Point, to: Point, part: number): Point => ({ x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part });

function roughLine(name: string, start: Point, end: Point, overshoot: number): RoughStroke {
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  if (!(length > 0)) return [{ type: "move", to: start }, { type: "line", to: end }];
  const tangent = { x: (end.x - start.x) / length, y: (end.y - start.y) / length };
  const normal = { x: -tangent.y, y: tangent.x };
  const amplitude = Math.min(ROUGHNESS, Math.max(0.35, length * 0.02));
  const past = Math.min(overshoot, length * 0.05);
  const random = new SeededRandom(name);
  // The order of the draws is part of the drawing.
  const endpoint = (point: Point): Point => along(along(point, tangent, random.within(amplitude * 0.18)), normal, random.within(amplitude * 0.55));
  const from = endpoint(along(start, tangent, -past));
  const to = endpoint(along(end, tangent, past));
  const middle = along(along(between(from, to, 0.5), tangent, random.within(amplitude * 0.12)), normal, random.signed(amplitude * 0.35, amplitude * 0.9));
  const control = (a: Point, b: Point, part: number): Point => along(between(a, b, part), normal, random.within(amplitude * 0.2));
  const first = [control(from, middle, 0.34), control(from, middle, 0.72)];
  const second = [control(middle, to, 0.28), control(middle, to, 0.66)];
  return [
    { type: "move", to: from },
    { type: "cubic", to: middle, control1: first[0], control2: first[1] },
    { type: "cubic", to, control1: second[0], control2: second[1] },
  ];
}

const passes = <Item>(make: (pass: number) => Item): Item[] => Array.from({ length: PASSES }, (_, pass) => make(pass));

export function roughLineStrokes(id: string, start: Point, end: Point): RoughStroke[] {
  return passes((pass) => roughLine(`${id}:line:${pass}`, start, end, 0));
}

/** Each pass goes around the box edge by edge, clockwise from the upper left corner. */
export function roughRectStrokes(id: string, rect: Rect): RoughStroke[] {
  const corners = [{ x: rect.x, y: rect.y }, { x: right(rect), y: rect.y }, { x: right(rect), y: bottom(rect) }, { x: rect.x, y: bottom(rect) }];
  return passes((pass) => corners.map((corner, edge) => roughLine(`${id}:rect:${pass * corners.length + edge}`, corner, corners[(edge + 1) % corners.length], ROUGHNESS * 0.55))).flat();
}

export function roughPathStrokes(id: string, commands: readonly AnnotationPathCommand[]): RoughStroke[] {
  return passes((pass) => {
    const random = new SeededRandom(`${id}:path:${pass}`);
    const jitter = ({ x, y }: Point): Point => {
      const dx = random.within(ROUGHNESS * 0.45);
      return { x: x + dx, y: y + random.within(ROUGHNESS * 0.45) };
    };
    return commands.map((command): AnnotationPathCommand => {
      const to = jitter(command.to);
      if (command.type !== "cubic") return { type: command.type, to };
      const control1 = jitter(command.control1);
      return { type: "cubic", to, control1, control2: jitter(command.control2) };
    });
  });
}

const spot = ({ x, y }: Point): string => `${Number(x.toFixed(3))} ${Number(y.toFixed(3))}`;

export function svgPath(commands: readonly AnnotationPathCommand[]): string {
  return commands.map((command) => (command.type === "cubic" ? `C${spot(command.control1)} ${spot(command.control2)} ${spot(command.to)}` : `${command.type === "move" ? "M" : "L"}${spot(command.to)}`)).join("");
}

/** How much of stroke `index` of `count` is drawn: the strokes follow each other, as a hand would. */
export function strokeProgress(progress: number, index: number, count: number): number {
  return Math.min(Math.max(progress * count - index, 0), 1);
}
