/** What stands beside the pointer without words: the mascot, the armed Pickle, and the dots that stand in for a hidden mascot. */
import type { JSX } from "preact";
import { MASCOT_REACH } from "../geometry/displays";
import type { MascotFace, MascotLook, MascotMood, MoodChange } from "../model/mascot";
import { mascotLook, moodColor, pickleLook } from "../model/mascot";
import { MASCOT, TIMES } from "../pending-tokens";
import { css } from "./css";
import { ThemeGlyph } from "./theme-glyph";

export interface CompanionProps {
  readonly mood: MascotMood;
  readonly color: MoodChange;
  /** 1 on the ground, up to 1.3 in flight. */
  readonly scale: number;
  /** The Pickle that takes the next input stands in for the mascot. */
  readonly isPickle: boolean;
  readonly now: number;
}

const mix = (color: string, part: number): string => `color-mix(in srgb, ${color} ${part * 100}%, transparent)`;

function Layer({ size, color, transform, children, opacity, blur }: { size: number; color: string; transform?: string; children: JSX.Element; opacity?: number; blur?: number }): JSX.Element {
  return <span class="ov-layer" style={css({ width: size, height: size, color, transform, opacity, filter: blur ? `blur(${blur}px)` : undefined })}>{children}</span>;
}

function Mascot({ look: { face, scale, tilt, pulse }, color }: { look: MascotLook; color: string }): JSX.Element {
  const slot = `cursor.${face satisfies MascotFace}` as const;
  const pose = `scale(${scale}) rotate(${tilt}deg)`;
  const { size, highlightOffset: offset } = MASCOT;
  return (
    <>
      <Layer size={MASCOT.glowSize} color={mix(color, MASCOT.glowOpacity)} blur={MASCOT.glowBlur} transform={`scale(${MASCOT.glowScale * scale})`}><ThemeGlyph slot={slot} size={MASCOT.glowSize} isSilhouette /></Layer>
      <Layer size={size} color={color} transform={pose}><ThemeGlyph slot={slot} size={size} /></Layer>
      {pulse > 0 && <Layer size={size} color="#fff" transform={pose} opacity={pulse}><ThemeGlyph slot={slot} size={size} isSilhouette /></Layer>}
      <Layer size={size} color={`rgba(255, 255, 255, ${MASCOT.highlightOpacity})`} transform={`translate(${offset}px, ${offset}px) ${pose}`}><ThemeGlyph slot={slot} size={size} isSilhouette /></Layer>
    </>
  );
}

function Pickle({ look: { scale, tilt, pulse }, color }: { look: Omit<MascotLook, "face">; color: string }): JSX.Element {
  const { pickleSize: size, pickleGlowSize: glow } = MASCOT;
  return (
    <span class="ov-pickle" style={{ transform: `scale(${scale}) rotate(${tilt}deg)` }}>
      <Layer size={glow} color={mix(color, 0.3)} blur={MASCOT.pickleGlowBlur} transform={`scale(${MASCOT.pickleGlowScale})`}><ThemeGlyph slot="pickle" size={glow} isSilhouette /></Layer>
      <span class="ov-pickle-body"><Layer size={size} color={color}><ThemeGlyph slot="pickle" size={size} /></Layer></span>
      {pulse > 0 && <Layer size={size} color="#fff" opacity={pulse}><ThemeGlyph slot="pickle" size={size} isSilhouette /></Layer>}
    </span>
  );
}

/** Fills the window of `mascotWindow` (displays.ts), with the mascot in its middle. */
export function Companion({ mood, color: change, scale, isPickle, now }: CompanionProps): JSX.Element {
  const color = moodColor(change, now);
  const blur = MASCOT.shadowBlur + (scale - 1) * MASCOT.shadowFlightBlur;
  return (
    <div class="ov-companion" aria-hidden="true" style={css({ width: MASCOT_REACH * 2, height: MASCOT_REACH * 2 })}>
      <span class="ov-mascot" data-cursor={mood.cursor} style={{ transform: scale === 1 ? undefined : `scale(${scale})`, filter: isPickle ? undefined : `drop-shadow(0 0 ${blur}px ${mix(color, MASCOT.shadowOpacity)})` }}>
        {isPickle ? <Pickle look={pickleLook(mood, now)} color={color} /> : <Mascot look={mascotLook(mood, now)} color={color} />}
      </span>
    </div>
  );
}

/** Bouncing dots near the pointer while an answer is due and the user turned the mascot off. */
export function WaitingDots({ now, reduceMotion }: { now: number; reduceMotion: boolean }): JSX.Element {
  return (
    <div class="ov-surface ov-dots" aria-hidden="true">
      {[0, 1, 2].map((index) => {
        const lift = reduceMotion ? 1 : (1 - Math.cos(((now - index * TIMES.dotStagger) / TIMES.dotHalfPeriod) * Math.PI)) / 2;
        return <i key={index} style={{ opacity: 0.42 + 0.53 * lift, transform: `translateY(${reduceMotion ? 0 : 1 - 2 * lift}px) scale(${0.72 + 0.28 * lift})` }} />;
      })}
    </div>
  );
}
