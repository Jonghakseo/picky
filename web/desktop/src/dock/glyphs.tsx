/**
 * The dock's drawings. The Pickle faces are the vectors of Picky/Assets.xcassets (`PickleDockWait`, `PickleDockBlocked`,
 * `PickleDockHelp`; the plain one is `PickleLogoGlyph`), and badges are cut out of them with a mask as on the Mac. Each
 * component draws in points of its own box and may draw outside it.
 */
import { useId } from "preact/hooks";
import type { ComponentChildren, JSX } from "preact";
import type { SessionStatus } from "../../../client-core/src/page/protocol";

const ROSETTE = "M481,195.71l-45.69-43.24-14.6-61.18-61.18-14.6-43.24-45.68-60.29,17.94-60.29-17.94-43.24,45.68-61.18,14.6-14.6,61.18-45.69,43.24,17.94,60.29-17.94,60.29,45.69,43.24,14.6,61.18,61.18,14.6,43.24,45.69,60.29-17.94,60.29,17.94,43.24-45.69,61.18-14.6,14.6-61.18,45.69-43.24-17.94-60.29,17.94-60.29Z";
const OPEN_EYES = "M179.1 291.39C158.16 291.39 141.19 270.17 141.19 244C141.19 217.83 158.16 196.61 179.1 196.61C200.04 196.61 217.01 217.83 217.01 244C217.01 270.17 200.04 291.39 179.1 291.39ZM332.9 291.39C311.96 291.39 294.99 270.17 294.99 244C294.99 217.83 311.96 196.61 332.9 196.61C353.84 196.61 370.81 217.83 370.81 244C370.81 270.17 353.84 291.39 332.9 291.39Z";
const SLEEPY_EYES = "M207.97,326.99c-11.57,11.99-26.31,18.57-41.57,18.57-.23,0-.47,0-.7,0-15.62-.21-30.58-7.27-42.13-19.9-3.54-3.87-3.28-9.88.6-13.42,3.87-3.54,9.88-3.27,13.42.6,7.97,8.72,18.05,13.59,28.36,13.73,10.21.16,20.28-4.4,28.35-12.76,3.64-3.78,9.66-3.88,13.43-.24,3.78,3.64,3.88,9.66.24,13.43ZM367.28,326.99c-11.57,11.99-26.31,18.57-41.57,18.57-.23,0-.47,0-.7,0-15.62-.21-30.58-7.27-42.13-19.9-3.54-3.87-3.28-9.88.6-13.42,3.87-3.54,9.88-3.27,13.42.6,7.97,8.72,18.05,13.59,28.36,13.73.15,0,.3,0,.44,0,10.06,0,19.96-4.52,27.91-12.76,3.64-3.78,9.66-3.88,13.43-.24,3.78,3.64,3.88,9.66.24,13.43Z";
const PAUSE_EYES = "M150,261a26,26,0,0,1,52,0v78a26,26,0,0,1,-52,0ZM310,261a26,26,0,0,1,52,0v78a26,26,0,0,1,-52,0Z";
const TILTED_ROSETTE = "M488.87,250.21l-34.26-52.75.17-62.9-56.05-28.56-31.31-54.56-62.82,3.29-54.39-31.59-52.75,34.26-62.9-.17-28.56,56.05-54.56,31.31,3.29,62.82-31.59,54.39,34.26,52.75-.17,62.9,56.05,28.56,31.31,54.56,62.82-3.29,54.39,31.59,52.75-34.26,62.9.17,28.56-56.05,54.56-31.31-3.29-62.82,31.59-54.39Z";
const CROSS_EYES = "M233.67,207.11l-36.54,22.33,22.33,36.54c2.74,4.48,1.32,10.32-3.15,13.06-1.55.94-3.26,1.39-4.94,1.39-3.2,0-6.32-1.62-8.12-4.55l-22.33-36.54-36.54,22.33c-1.55.95-3.26,1.39-4.94,1.39-3.2,0-6.32-1.62-8.12-4.55-2.74-4.48-1.32-10.32,3.15-13.06l36.54-22.33-22.33-36.54c-2.74-4.48-1.32-10.32,3.15-13.06,4.48-2.73,10.32-1.32,13.06,3.15l22.33,36.54,36.54-22.33c4.48-2.74,10.32-1.32,13.06,3.15,2.74,4.48,1.32,10.32-3.15,13.06ZM383.17,243.21l-36.54,22.33,22.33,36.54c2.74,4.48,1.32,10.32-3.15,13.06-1.55.95-3.26,1.39-4.94,1.39-3.2,0-6.32-1.62-8.12-4.55l-22.33-36.54-36.54,22.33c-1.55.95-3.26,1.39-4.94,1.39-3.2,0-6.32-1.62-8.12-4.55-2.74-4.48-1.32-10.32,3.15-13.06l36.54-22.33-22.33-36.54c-2.74-4.48-1.32-10.32,3.15-13.06,4.48-2.73,10.32-1.32,13.06,3.15l22.33,36.54,36.54-22.33c4.48-2.73,10.32-1.32,13.06,3.15s1.32,10.32-3.15,13.06Z";

/** Waiting sleeps, blocked has pause bars, failed has crosses, so the states differ without color. */
const FACES: Record<SessionStatus, string> = {
  queued: ROSETTE + OPEN_EYES,
  running: ROSETTE + OPEN_EYES,
  completed: ROSETTE + OPEN_EYES,
  cancelled: ROSETTE + OPEN_EYES,
  waiting_for_input: ROSETTE + SLEEPY_EYES,
  blocked: ROSETTE + PAUSE_EYES,
  failed: TILTED_ROSETTE + CROSS_EYES,
};

type Corner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

function Box({ side, children, class: className }: { side: number; children: ComponentChildren; class?: string }): JSX.Element {
  return <svg class={className} width={side} height={side} viewBox={`0 0 ${side} ${side}`} overflow="visible" aria-hidden="true">{children}</svg>;
}

/** Centre of a badge whose box sits on a corner of the glyph's box, pushed out by `outset`. */
function badgeCentre(corner: Corner, box: number, badge: number, outset: number): { x: number; y: number } {
  const near = badge / 2 - outset;
  return { x: corner.endsWith("left") ? near : box - near, y: corner.startsWith("top") ? near : box - near };
}

function Knockout({ id, box, centre, radius }: { id: string; box: number; centre: { x: number; y: number }; radius: number }): JSX.Element {
  return (
    <mask id={id} maskUnits="userSpaceOnUse" x={-box} y={-box} width={box * 3} height={box * 3}>
      <rect x={-box} y={-box} width={box * 3} height={box * 3} fill="#fff" />
      <circle cx={centre.x} cy={centre.y} r={radius} fill="#000" />
    </mask>
  );
}

function Face({ status, side, box }: { status: SessionStatus; side: number; box: number }): JSX.Element {
  const at = (box - side) / 2;
  return <path d={FACES[status]} fill="currentColor" fill-rule="evenodd" transform={`translate(${at} ${at}) scale(${side / 512})`} data-face={status} />;
}

/** Picky's own mark (`PickyCursorNormal`), for the Pickle the next input goes to. */
function PickyFace({ side, box }: { side: number; box: number }): JSX.Element {
  const at = (box - side) / 2;
  return (
    <g transform={`translate(${at} ${at}) scale(${side / 512})`} data-face="picky" style={{ color: "var(--ds-color-accent-text)" }}>
      <polyline points="102.5 245.67 193.23 367.37 425.04 214.01" fill="none" stroke="currentColor" stroke-width={80} stroke-linecap="round" stroke-miterlimit={10} />
      <ellipse cx="187.47" cy="158.58" rx="40" ry="50" fill="currentColor" />
      <ellipse cx="295.91" cy="158.58" rx="40" ry="50" fill="currentColor" />
    </g>
  );
}

const CLOCK = { side: 9, gap: 1.5, outset: 1.5 } as const;

function ClockMark({ x, y, side = CLOCK.side }: { x: number; y: number; side?: number }): JSX.Element {
  return (
    <g fill="none" stroke="var(--ds-color-text-secondary)" stroke-width={1} stroke-linecap="round" data-mark="clock">
      <circle cx={x} cy={y} r={side / 2} />
      <path d={`M${x} ${y}V${y - side * 0.28}M${x} ${y}H${x + side * 0.2}`} />
    </g>
  );
}

export function ScheduleClock(): JSX.Element {
  return <Box side={8.5}><ClockMark x={4.25} y={4.25} side={8.5} /></Box>;
}

/** `PickyHUDDockRowGlyph`: a ring around running work, a progress ring for a plan, the Picky mark while armed. */
export function RowGlyph({ status, side, todo, armed = false, clock }: { status: SessionStatus; side: number; todo?: { done: number; total: number }; armed?: boolean; clock?: Corner }): JSX.Element {
  const id = useId();
  const box = side * 1.25;
  const ring = side * 0.6;
  const centre = clock && badgeCentre(clock, box, CLOCK.side, CLOCK.outset);
  const plan = todo && todo.total > 0 ? todo : undefined;
  const circumference = 2 * Math.PI * ring;
  const faceSide = plan ? side * 0.72 : status === "running" ? side * 0.82 : side;
  return (
    <Box side={box} class={`dock-glyph status-${status}`}>
      {centre ? <Knockout id={id} box={box} centre={centre} radius={CLOCK.side / 2 + CLOCK.gap} /> : null}
      <g mask={centre ? `url(#${id})` : undefined}>
        {plan ? (
          <g fill="none" stroke-width={1.3} data-ring="todo">
            <circle cx={box / 2} cy={box / 2} r={ring} stroke="var(--ds-color-border-subtle)" opacity={0.7} />
            {plan.done > 0 ? (
              <circle
                class="dock-todo-ring"
                cx={box / 2} cy={box / 2} r={ring} stroke-linecap="round" transform={`rotate(-90 ${box / 2} ${box / 2})`}
                stroke={plan.done >= plan.total ? "var(--ds-color-success)" : "var(--ds-color-info)"}
                stroke-dasharray={`${circumference * Math.min(1, plan.done / plan.total)} ${circumference}`}
              />
            ) : null}
          </g>
        ) : status === "running" && !armed ? (
          <circle cx={box / 2} cy={box / 2} r={ring} fill="none" stroke="currentColor" stroke-width={1.1} opacity={0.72} data-ring="running" />
        ) : null}
        {armed ? <PickyFace side={side * 0.86} box={box} /> : <Face status={status} side={faceSide} box={box} />}
      </g>
      {centre ? <ClockMark x={centre.x} y={centre.y} /> : null}
    </Box>
  );
}

const RUNNING = { side: 11, gap: 1.5 } as const;

/** Digits as strokes, centred on their ink: a font's digits are not, and differ by platform. */
const DIGITS: Record<string, string> = {
  "2": "M-1.7-1.3C-1.6-3.3 1.8-3.3 1.7-1.2C1.6.3-1.2 1.2-1.8 2.7H1.9",
  "3": "M-1.7-2.7H1.5L-.2-.6C2.4-.8 2.4 2.7-.1 2.7C-1.1 2.7-1.7 2.2-1.9 1.5",
  "4": "M.8 2.8V-2.8L-2.1 1.3H2.1",
  "5": "M1.5-2.7H-1.3L-1.6-.2C.6-1.2 2.1.1 1.8 1.4C1.5 3-1.2 3.1-1.8 1.6",
  "6": "M1.3-2.6C-1-2.4-1.9-.6-1.8 1C-1.6 3.2 1.8 3.2 1.8 1C1.8-1-1.2-1-1.7.7",
  "7": "M-1.8-2.7H1.8L-.6 2.8",
  "8": "M0-.3C-2-.5-1.9-2.8 0-2.8C1.9-2.8 2-.5 0-.3C-2.5-.1-2.4 2.8 0 2.8C2.4 2.8 2.5-.1 0-.3Z",
  "9": "M-1.3 2.6C1 2.4 1.9.6 1.8-1C1.6-3.2-1.8-3.2-1.8-1C-1.8 1 1.2 1 1.7-.7",
};

export function runningLabel(count: number): string | undefined {
  return count < 2 ? undefined : count > 9 ? "9+" : String(count);
}

function RunningBadge({ count, x, y }: { count: number; x: number; y: number }): JSX.Element {
  const label = runningLabel(count);
  return (
    <g transform={`translate(${x} ${y})`} style={{ color: "var(--ds-color-pickle-status-running)" }} data-running={label ?? "1"}>
      <circle r={RUNNING.side / 2} fill="none" stroke="currentColor" stroke-width={1.1} opacity={0.72} />
      {label === undefined ? (
        <path d={FACES.running} fill="currentColor" fill-rule="evenodd" transform={`scale(${(RUNNING.side * 0.68) / 512}) translate(-256 -256)`} />
      ) : (
        <g fill="none" stroke="currentColor" stroke-width={1.2} stroke-linecap="round" stroke-linejoin="round" transform={label === "9+" ? "translate(-1.5 0) scale(.78)" : undefined}>
          <path d={DIGITS[label[0]!]} />
          {label === "9+" ? <path d="M3 .1H5.8M4.4-1.3V1.5" /> : null}
        </g>
      )}
    </g>
  );
}

const FOLDER_OUTLINE = "M1.9 6V5.4C1.9 4.4 2.4 3.9 3.3 3.9H5.3C5.8 3.9 6.1 4 6.4 4.2L6.8 4.5C7.1 4.7 7.4 4.8 7.9 4.8H12.6C13.6 4.8 14.1 5.3 14.1 6.3V11.6C14.1 12.6 13.6 13.1 12.6 13.1H3.4C2.4 13.1 1.9 12.6 1.9 11.6ZM3.9 6.9H12.4";
const FOLDER_FILLED = "M1.6 4.5C1.6 3.3 2.2 2.7 3.4 2.7H5.5C6.1 2.7 6.5 2.8 6.9 3.1L7.3 3.4C7.6 3.7 7.8 3.8 8.3 3.8H12.8C14.1 3.8 14.8 4.4 14.8 5.6H3C2.8 5.6 2.7 5.7 2.7 5.9C2.7 6.1 2.8 6.3 3 6.3H14.8V11.5C14.8 12.8 14.1 13.4 12.8 13.4H3.6C2.3 13.4 1.6 12.8 1.6 11.5Z";

/** `PickyHUDDockGroupFolderGlyph`: filled while collapsed, when it also counts the running members it hides. */
export function FolderGlyph({ collapsed, running, corner, outset }: { collapsed: boolean; running: number; corner: Corner; outset: number }): JSX.Element {
  const id = useId();
  const box = 18;
  const centre = collapsed && running > 0 ? badgeCentre(corner, box, RUNNING.side, outset) : undefined;
  return (
    <Box side={box} class="dock-folder">
      {centre ? <Knockout id={id} box={box} centre={centre} radius={RUNNING.side / 2 + RUNNING.gap} /> : null}
      <g mask={centre ? `url(#${id})` : undefined}>
        <g transform="translate(1 1.4)" data-folder={collapsed ? "filled" : "outline"}>
          {collapsed ? <path d={FOLDER_FILLED} fill="currentColor" /> : <path d={FOLDER_OUTLINE} fill="none" stroke="currentColor" stroke-width={1} stroke-linejoin="round" stroke-linecap="round" />}
        </g>
      </g>
      {centre ? <RunningBadge count={running} x={centre.x} y={centre.y} /> : null}
    </Box>
  );
}

/** An empty group's place for its first Pickle: dashed at rest, solid while it would take one. */
export function EmptySlotGlyph({ side, solid }: { side: number; solid: boolean }): JSX.Element {
  const width = 1.2;
  let plus = Math.round(side * 0.46);
  if ((side - plus) % 2 !== 0) plus += 1;
  const dash = (Math.PI * (side - width)) / 24;
  const middle = side / 2;
  return (
    <Box side={side}>
      <g fill="none" stroke="currentColor" stroke-width={width}>
        <circle cx={middle} cy={middle} r={(side - width) / 2} stroke-dasharray={solid ? undefined : `${dash} ${dash}`} />
        <path d={`M${middle} ${middle - plus / 2}V${middle + plus / 2}M${middle - plus / 2} ${middle}H${middle + plus / 2}`} stroke-linecap="round" />
      </g>
    </Box>
  );
}

/** `PickyHUDDockNotchShape`, opening at y 0. */
export function NotchShape({ length, depth, shoulder }: { length: number; depth: number; shoulder: number }): JSX.Element {
  const s = Math.min(shoulder, length / 3);
  const k = s / 8;
  return (
    <svg width={length} height={depth} viewBox={`0 0 ${length} ${depth}`} aria-hidden="true">
      <path fill="currentColor" d={`M0 0C${5 * k} 0 ${2 * k} ${depth} ${s} ${depth}H${length - s}C${length - 2 * k} ${depth} ${length - 5 * k} 0 ${length} 0Z`} />
    </svg>
  );
}

/* SF Symbols web/ui has no drawing of yet. ----------------------------------------------------------------------------------- */

function symbol(name: string, size: number, viewBox: string, children: ComponentChildren): JSX.Element {
  return <svg width={size} height={size} viewBox={viewBox} aria-hidden="true" data-symbol={name}>{children}</svg>;
}

/** `alarm.waves.left.and.right.fill`. */
export const AlarmRinging = ({ size }: { size: number }): JSX.Element => symbol("alarm.waves.left.and.right.fill", size, "0 0 28 28", (
  <g>
    <path d="M9.9 6.7A2.4 2.4 0 1 0 6.9 10.1ZM18.1 6.7A2.4 2.4 0 1 1 21.1 10.1Z" fill="currentColor" />
    <circle cx="14" cy="15" r="6.9" fill="currentColor" />
    <path d="M9.9 19.9L8.4 21.8M18.1 19.9L19.6 21.8" stroke="currentColor" stroke-width={1.9} stroke-linecap="round" />
    <path d="M14 10.9V15.2H11" fill="none" stroke="var(--dock-surface)" stroke-width={1.4} stroke-linecap="round" stroke-linejoin="round" />
    <path d="M4.6 11.6A9.8 9.8 0 0 0 4.6 18.4M23.4 11.6A9.8 9.8 0 0 1 23.4 18.4M2 10A13 13 0 0 0 2 20M26 10A13 13 0 0 1 26 20" fill="none" stroke="currentColor" stroke-width={1.4} stroke-linecap="round" />
  </g>
));

/** `alarm`: a missed alarm rests. */
export const AlarmMissed = ({ size }: { size: number }): JSX.Element => symbol("alarm", size, "0 0 28 28", (
  <g fill="none" stroke="currentColor" stroke-width={1.9} stroke-linecap="round" stroke-linejoin="round">
    <circle cx="14" cy="14.8" r="7.4" />
    <path d="M14 10.6V15H11M8.6 20.4L7 22.6M19.4 20.4L21 22.6M9.4 5.6A2.2 2.2 0 1 0 6.6 8.4M18.6 5.6A2.2 2.2 0 1 1 21.4 8.4" />
  </g>
));

/** `envelope.fill`. */
export const EnvelopeFill = ({ size }: { size: number }): JSX.Element => symbol("envelope.fill", size, "0 0 16 16", (
  <path fill="currentColor" d="M.9 3.4 8 9.1l7.1-5.7a1.9 1.9 0 0 0-1.4-.6H2.3a1.9 1.9 0 0 0-1.4.6ZM.4 4.6v6.9l4.2-3.5ZM15.6 4.6v6.9L11.4 8ZM5.6 8.8.9 12.6c.3.4.8.6 1.4.6h11.4c.6 0 1.1-.2 1.4-.6l-4.7-3.8L8 10.7Z" />
));

/** `pin.fill`. */
export const PinFill = ({ size }: { size: number }): JSX.Element => symbol("pin.fill", size, "0 0 16 16", (
  <path fill="currentColor" d="M5.1 1.4h5.8c.5 0 .7.6.4.9l-.9.9.3 3.6c1.3.7 2.1 1.7 2.3 2.9.1.4-.2.7-.6.7H8.7L8 14.8l-.7-4.4H3.6a.6.6 0 0 1-.6-.7c.2-1.2 1-2.2 2.3-2.9l.3-3.6-.9-.9c-.3-.3-.1-.9.4-.9Z" />
));
