/** One pass of the interaction machine over one event: the state being built, and what the event asks for. */
import type { InteractionEffect, InteractionEnvelope, InteractionJournalRecord } from "./interaction-event";
import type { ContextOwner, InteractionState, OutputPhase, OverlayReason, QuickReplyKind, QuickReplyOriginSource, SpeakingOutput } from "./interaction-state";
import { announcesCompletion, isVoiceOwned, usesCursorResponsePresentation } from "./interaction-state";

/** Replies stay on screen at least this long, even when their speech ends sooner. */
export const MINIMUM_DISPLAY_SECONDS = 0.35;
/** Most drawings on screen, and most waiting to be revealed. */
export const MAXIMUM_AGENT_ANNOTATIONS = 24;

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] };

/** Every field of `state` may be replaced; the collections inside are shared with the state before, so they never change in place. */
export class Reduction {
  readonly state: Mutable<InteractionState>;
  readonly effects: InteractionEffect[] = [];
  readonly records: InteractionJournalRecord[] = [];

  constructor(
    state: InteractionState,
    readonly envelope: InteractionEnvelope,
    /** A fresh id for the timer of a buffered drawing, the only id the machine makes itself. */
    readonly makeID: () => string,
  ) {
    this.state = { ...state };
  }

  get now(): number {
    return this.envelope.occurredAt;
  }

  /** The utterance an event brings: its correlation's, or one named after the envelope. */
  get newSpeechID(): string {
    return this.envelope.correlation.speechID ?? this.envelope.id;
  }

  emit(...effects: readonly InteractionEffect[]): void {
    this.effects.push(...effects);
  }

  record(kind: InteractionJournalRecord["kind"], message: string): void {
    this.records.push({ kind, message });
  }

  get speaking(): SpeakingOutput | undefined {
    return this.state.output.type === "speaking" ? this.state.output : undefined;
  }

  /** The turn still has audio playing or queued. */
  get speechActive(): boolean {
    return this.speaking !== undefined || this.state.queuedSpeechReplies.length > 0;
  }

  /** The reply being heard answers another request. */
  isSpeakingOtherContext(contextID: string): boolean {
    return this.speaking !== undefined && this.speaking.contextID !== contextID;
  }

  setOutput(output: OutputPhase): void {
    this.state.output = output;
  }

  goIdle(): void {
    this.state.output = { type: "idle" };
  }

  addOverlayReason(reason: OverlayReason): void {
    const { overlay } = this.state;
    this.state.overlay = { type: "visible", reasons: new Set(overlay.type === "visible" ? [...overlay.reasons, reason] : [reason]) };
  }

  removeOverlayReason(reason: OverlayReason): void {
    const { overlay } = this.state;
    if (overlay.type === "visible") {
      const reasons = without(overlay.reasons, reason);
      this.state.overlay = reasons.size === 0 ? { type: "hidden" } : { type: "visible", reasons };
    } else if (overlay.type === "hiding" && overlay.reason === reason) this.state.overlay = { type: "hidden" };
  }

  forgetPendingRequest(sessionID: string | undefined): void {
    if (sessionID !== undefined) this.state.pendingAgentRequestsBySession = withoutKey(this.state.pendingAgentRequestsBySession, sessionID);
  }

  ownerOf(contextID: string, origin: QuickReplyOriginSource | undefined): ContextOwner {
    return this.state.contextOwnership.get(contextID) ?? ownerFromMetadata(origin);
  }
}

/** For a reply whose request this client did not see: the daemon's own word for where it came from. */
function ownerFromMetadata(origin: QuickReplyOriginSource | undefined): ContextOwner {
  switch (origin) {
    case "voice":
    case "voiceFollowUp":
      return { type: "metadataVoice" };
    case "text":
      return { type: "metadataText" };
    case "textFollowUp":
      return { type: "metadataQuickInput" };
    case "cli":
    case "system":
      return { type: origin };
    case "unknown":
    case undefined:
      return { type: "unknown" };
  }
}

export function presentsReplyAtCursor(owner: ContextOwner, replyKind: QuickReplyKind | undefined): boolean {
  return isVoiceOwned(owner) || usesCursorResponsePresentation(owner) || announcesCompletion(replyKind, owner);
}

export function withEntry<Key, Value>(map: ReadonlyMap<Key, Value>, key: Key, value: Value): ReadonlyMap<Key, Value> {
  return new Map(map).set(key, value);
}

export function withoutKey<Key, Value>(map: ReadonlyMap<Key, Value>, key: Key): ReadonlyMap<Key, Value> {
  if (!map.has(key)) return map;
  const copy = new Map(map);
  copy.delete(key);
  return copy;
}

export function filteredMap<Key, Value>(map: ReadonlyMap<Key, Value>, keeps: (value: Value, key: Key) => boolean): ReadonlyMap<Key, Value> {
  return new Map([...map].filter(([key, value]) => keeps(value, key)));
}

export function withMember<Member>(set: ReadonlySet<Member>, member: Member): ReadonlySet<Member> {
  return new Set(set).add(member);
}

export function without<Member>(set: ReadonlySet<Member>, member: Member): ReadonlySet<Member> {
  if (!set.has(member)) return set;
  const copy = new Set(set);
  copy.delete(member);
  return copy;
}

/** The list with `item` at its end and no more than `limit` items: the oldest go first. */
export function appendedWithin<Item>(list: readonly Item[], item: Item, limit: number): readonly Item[] {
  return [...list, item].slice(-limit);
}
