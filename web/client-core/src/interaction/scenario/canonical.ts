/**
 * One text for everything a transition holds, the same that the Swift harness writes from the Swift machines (Canonical.swift):
 * keys and set members sorted, absent values left out, numbers as whole millionths. Equal digests mean equal machines.
 */
import { createHash } from "node:crypto";
import type { InteractionTransition } from "../interaction-reducer";
import { projectInteraction } from "../interaction-projection";
import type { VoiceTransition } from "../voice-machine";
import { projectVoice } from "../voice-machine";

function byCodeUnits(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function writtenFields(entries: Iterable<readonly [unknown, unknown]>): string {
  const present = [...entries].filter(([, value]) => value !== undefined).map(([key, value]) => [String(key), value] as const);
  return `{${present.sort(([left], [right]) => byCodeUnits(left, right)).map(([key, value]) => `${key}=${written(value)}`).join(",")}}`;
}

export function written(value: unknown): string {
  if (typeof value === "string") return `${value.length}:${value}`;
  if (typeof value === "number") return String(Math.floor(value * 1_000_000 + 0.5));
  if (typeof value === "boolean") return value ? "T" : "F";
  if (value instanceof Set) return `[${([...value] as string[]).sort(byCodeUnits).map(written).join(",")}]`;
  if (Array.isArray(value)) return `[${value.map(written).join(",")}]`;
  if (value instanceof Map) return writtenFields(value);
  if (typeof value === "object" && value !== null) return writtenFields(Object.entries(value));
  throw new Error(`cannot write ${typeof value}`);
}

export function writtenTransition({ state, effects, journal }: InteractionTransition): string {
  const { state: _, latestDisplayIdentity, ...projection } = projectInteraction(state);
  // An opaque key made of ids, which Swift spells in capitals.
  const identity = latestDisplayIdentity?.toLowerCase();
  const commands = effects.map((effect) => ("context" in effect ? { ...effect, context: { id: effect.context.id } } : effect));
  return written({ state, projection: { ...projection, latestDisplayIdentity: identity }, effects: commands, journal });
}

export function writtenVoiceTransition({ state, effects }: VoiceTransition): string {
  return written({ ...state, ...projectVoice(state), effects });
}

export function digestOf(texts: readonly string[]): string {
  return createHash("sha256").update(texts.join("\n")).digest("hex").slice(0, 16);
}
