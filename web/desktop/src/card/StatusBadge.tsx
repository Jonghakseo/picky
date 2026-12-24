/**
 * The button over the header's Pickle badge (`PickyConversationHeaderView.piBadgeSlot`): a click makes this Pickle the target of the
 * next voice or Quick Input message, or takes that back; holding it for a second makes it the target until released.
 */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Glyph } from "@ui/icon/Glyph";
import { lockFill } from "@ui/icon/glyphs.generated";
import { PickyMark } from "@ui/icons";
import { t } from "@ui/i18n";
import { shortcutText } from "../hud/shortcuts";
import { hudTokens } from "../tokens";

const HOLD = hudTokens.conversationStickyArmHold;
/** Of a circle of radius 14 with 2.2 wide strokes, as a 28 box draws it. */
const RADIUS = 14;
const ROUND = 2 * Math.PI * RADIUS;

export interface StatusBadgeProps {
  /** The status in the user's words. */
  status: string;
  armed: { sticky: boolean } | undefined;
  /** `sticky` asks for a target that stays. */
  onArm: (sticky: boolean) => void;
}

export function StatusBadge({ status, armed, onArm }: StatusBadgeProps): JSX.Element {
  const [ring, setRing] = useState<"none" | "filling" | "full">("none");
  const press = useRef<{ x: number; y: number; held: boolean; timers: Array<ReturnType<typeof setTimeout>> } | undefined>(undefined);
  const latest = useRef({ armed, onArm });
  latest.current = { armed, onArm };
  const stop = (): void => { for (const timer of press.current?.timers ?? []) clearTimeout(timer); };
  useEffect(() => stop, []);

  const begin = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    stop();
    const now = { x: event.clientX, y: event.clientY, held: false, timers: [] as Array<ReturnType<typeof setTimeout>> };
    now.timers.push(
      setTimeout(() => setRing("filling"), HOLD.feedbackStartDelay),
      setTimeout(() => {
        now.held = true;
        setRing("full");
        if (!latest.current.armed?.sticky) latest.current.onArm(true);
        now.timers.push(setTimeout(() => setRing("none"), HOLD_RING_LINGER_MS));
      }, HOLD.duration),
    );
    press.current = now;
  };
  const cancel = (): void => {
    if (!press.current || press.current.held) return;
    stop();
    setRing("none");
  };
  const words = armed?.sticky ? "locked" : armed ? "armed" : "route";
  const part = `${ROUND * HOLD.ringUsableFraction} ${ROUND}`;
  const from = `rotate(${-90 + 360 * HOLD.ringGapStartFraction} 17 17)`;
  return (
    <button
      type="button" class={`hud-card-badge is-${words}`} aria-pressed={armed !== undefined}
      title={helpText(words, status)} aria-label={t(ARIA_KEY[words], status)}
      onPointerDown={begin} onPointerUp={cancel} onPointerLeave={cancel} onPointerCancel={cancel}
      onPointerMove={(event) => { if (press.current && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > HOLD.maximumDistance) cancel(); }}
      onClick={() => {
        // The click that ends a hold does not take the target back.
        const held = press.current?.held === true;
        press.current = undefined;
        if (!held) onArm(false);
      }}
    >
      {armed ? <span class="hud-card-badge-face"><PickyMark size={15.5} /></span> : null}
      {armed?.sticky ? <span class="hud-card-badge-lock"><Glyph glyph={lockFill} size={7} /></span> : null}
      <svg class={`hud-card-badge-ring is-${ring}`} width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
        <circle cx="17" cy="17" r={RADIUS} stroke-dasharray={part} transform={from} opacity={0.18} />
        <circle class="hud-card-badge-ring-value" cx="17" cy="17" r={RADIUS} stroke-dasharray={part} stroke-dashoffset={ring === "none" ? ROUND * HOLD.ringUsableFraction : 0} transform={from} />
      </svg>
    </button>
  );
}

/** The ring stays a moment after the lock appeared. */
const HOLD_RING_LINGER_MS = 220;

const ARIA_KEY = { route: "hud.header.target.accessibilityLabel", armed: "hud.header.target.armed.accessibilityLabel", locked: "hud.header.target.locked.accessibilityLabel" } as const;

function helpText(words: keyof typeof ARIA_KEY, status: string): string {
  const text = words === "route" ? t("hud.header.target.route.help", status) : words === "armed" ? t("hud.header.target.armed.help") : t("hud.header.target.locked.help");
  // The Mac's catalog names the Mac's key.
  return text.replace("⌘K", shortcutText("armPickle") ?? "⌘K");
}
