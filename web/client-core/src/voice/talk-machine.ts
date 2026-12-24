/**
 * `PickyTalkMachine`: a spoken conversation, sentence by sentence. It decides what is said, what is held back while the user talks, and
 * what the transcript may claim the user heard: a sentence counts from its first sound, and one that was cut is marked. Its proof is the
 * Swift machine's own answers (`contracts/voice/README.md`).
 *
 * Positions are milliseconds of the recording. The messages leave in this order: the cut sentence's report, the cancel, the new words.
 */
export type TalkPhase = "off" | "listening" | "thinking" | "speaking" | "paused";

export interface TalkSentence {
  readonly turn: number;
  readonly index: number;
  readonly text: string;
}

export interface TalkState {
  readonly phase: TalkPhase;
  readonly generation: number;
  readonly turn: number;
  /** What arrived and did not finish playing. The first one plays or is next. */
  readonly queue: readonly TalkSentence[];
  /** The floor goes back to the user once the queue is empty. */
  readonly replyEnded: boolean;
  readonly failedTurn?: number;
  /** The user is speaking: what arrives waits. */
  readonly holding: boolean;
  /** Absent while the first sentence is still being made or waits. */
  readonly headStartedAt?: number;
  /** The voice has the first sentence. */
  readonly headRequested: boolean;
  readonly nextIndex: number;
}

export const INITIAL_TALK_STATE: TalkState = { phase: "off", generation: 0, turn: 0, queue: [], replyEnded: false, holding: false, headRequested: false, nextIndex: 0 };

export interface TalkReplyChunk {
  readonly generation: number;
  readonly turn: number;
  readonly index: number;
  readonly kind: "text" | "done" | "error";
  readonly text?: string;
}

export type TalkInput =
  | { readonly type: "start"; readonly generation: number; readonly turn: number; readonly replyPending: boolean }
  | { readonly type: "pauseRequested" | "stopRequested" }
  | { readonly type: "resumeRequested"; readonly turn: number; readonly replyPending: boolean }
  | { readonly type: "reply"; readonly chunk: TalkReplyChunk }
  /** The first sound of the first sentence is out. */
  | { readonly type: "sentenceStarted" }
  /** `played` is false when no voice could say it. */
  | { readonly type: "sentenceEnded"; readonly played: boolean }
  /** Its sound was dropped, for example with the output device. The reply goes on. */
  | { readonly type: "sentenceCut" }
  | { readonly type: "userBegan" }
  /** Without `heard`, nothing was understood. */
  | { readonly type: "userEnded"; readonly heard?: { readonly text: string; readonly startMs: number; readonly endMs: number; readonly typed: boolean } };

export type TalkEffect =
  | { readonly type: "speak" | "showSpoken"; readonly sentence: TalkSentence }
  | { readonly type: "prefetch"; readonly text: string }
  | { readonly type: "stopSpeaking" | "clearFailure" | "voiceFailed" }
  | { readonly type: "replyFailed"; readonly reason?: string }
  | { readonly type: "spoken"; readonly generation: number; readonly turn: number; readonly text: string; readonly startMs: number; readonly endMs: number; readonly interrupted: boolean }
  | { readonly type: "cancelReply"; readonly generation: number; readonly turn: number }
  | { readonly type: "utterance"; readonly generation: number; readonly turn: number; readonly text: string; readonly startMs: number; readonly endMs: number; readonly typed: boolean };

export interface TalkTransition {
  readonly state: TalkState;
  readonly effects: readonly TalkEffect[];
}

const NO_REPLY = { queue: [], replyEnded: false, headStartedAt: undefined, headRequested: false, nextIndex: 0 } as const;

const isTalking = ({ phase }: TalkState): boolean => phase === "thinking" || phase === "speaking";
const isLive = (state: TalkState): boolean => state.phase === "listening" || isTalking(state);
const unchanged = (state: TalkState): TalkTransition => ({ state, effects: [] });

function heardHead(state: TalkState, now: number, interrupted: boolean): TalkEffect[] {
  const [head] = state.queue;
  if (!head || (interrupted && state.headStartedAt === undefined)) return [];
  const startMs = state.headStartedAt ?? now;
  return [{ type: "spoken", generation: state.generation, turn: head.turn, text: head.text, startMs, endMs: Math.max(now, startMs), interrupted }];
}

/** Silence now; what was sounding counts as heard up to here. */
function cut(state: TalkState, now: number): TalkEffect[] {
  return state.phase === "speaking" && state.queue.length > 0 ? [{ type: "stopSpeaking" }, ...heardHead(state, now, true)] : [];
}

function speakHead(state: TalkState): TalkTransition {
  const [sentence] = state.queue;
  return sentence ? { state: { ...state, headRequested: true, headStartedAt: undefined }, effects: [{ type: "speak", sentence }] } : unchanged(state);
}

/** The first sentence is done with. */
function advance(state: TalkState, effects: readonly TalkEffect[]): TalkTransition {
  const next: TalkState = { ...state, queue: state.queue.slice(1), headStartedAt: undefined, headRequested: false };
  if (next.queue.length === 0) return { state: next.replyEnded ? { ...next, phase: "listening", replyEnded: false } : next, effects };
  if (next.holding) return { state: next, effects };
  const spoken = speakHead(next);
  return { state: spoken.state, effects: [...effects, ...spoken.effects] };
}

function endReply(state: TalkState): TalkState {
  return state.queue.length === 0 ? { ...state, phase: "listening", replyEnded: false } : { ...state, replyEnded: true };
}

/** Only the reply that is awaited or playing, each sentence once. */
function receive(state: TalkState, { generation, turn, index, kind, text }: TalkReplyChunk): TalkTransition {
  if (generation !== state.generation || turn !== state.turn || !isTalking(state) || state.replyEnded) return unchanged(state);
  if (kind === "done") return unchanged(endReply(state));
  if (kind === "error") return { state: endReply({ ...state, failedTurn: state.turn }), effects: [{ type: "replyFailed", reason: text }] };
  const words = text?.trim() ?? "";
  if (words === "" || index < state.nextIndex) return unchanged(state);
  const next: TalkState = { ...state, nextIndex: index + 1, phase: "speaking", queue: [...state.queue, { turn, index, text: words }] };
  return next.queue.length === 1 && !next.holding ? speakHead(next) : { state: next, effects: [{ type: "prefetch", text: words }] };
}

function beginUser(state: TalkState, now: number): TalkTransition {
  if (!isLive(state)) return unchanged(state);
  const holding = { ...state, holding: true };
  if (state.phase === "speaking" && state.headStartedAt !== undefined) {
    const { generation, turn } = state;
    return { state: { ...holding, ...NO_REPLY, phase: "listening" }, effects: [...cut(state, now), { type: "cancelReply", generation, turn }] };
  }
  // Still being made, it would start over the user: it waits with the rest.
  if (state.phase === "speaking" && state.headRequested) return { state: { ...holding, headRequested: false }, effects: [{ type: "stopSpeaking" }] };
  return unchanged(holding);
}

function endUser(state: TalkState, heard: Extract<TalkInput, { type: "userEnded" }>["heard"], now: number): TalkTransition {
  const released = { ...state, holding: false };
  if (!isLive(state)) return unchanged(released);
  const text = heard?.text.trim() ?? "";
  if (!heard || text === "") return state.holding && state.phase === "speaking" && !state.headRequested ? speakHead(released) : unchanged(released);
  const { generation } = state;
  const { startMs, typed } = heard;
  const turn = state.turn + 1;
  const effects: TalkEffect[] = [...cut(state, now), ...(isTalking(state) ? [{ type: "cancelReply", generation, turn: state.turn } as const] : [])];
  effects.push({ type: "utterance", generation, turn, text, startMs, endMs: Math.max(startMs, heard.endMs), typed }, { type: "clearFailure" });
  return { state: { ...released, ...NO_REPLY, turn, failedTurn: undefined, phase: "thinking" }, effects };
}

function endSentence(state: TalkState, input: Extract<TalkInput, { type: "sentenceEnded" | "sentenceCut" }>, now: number): TalkTransition {
  const [head] = state.queue;
  if (state.phase !== "speaking" || !state.headRequested || !head) return unchanged(state);
  if (input.type === "sentenceCut") return advance(state, heardHead(state, now, true));
  if (!input.played) return advance({ ...state, failedTurn: state.turn }, [{ type: "voiceFailed" }]);
  const shown: TalkEffect[] = state.headStartedAt === undefined ? [{ type: "showSpoken", sentence: head }] : [];
  return advance(state, [...shown, ...heardHead(state, now, false)]);
}

type InputOf<Type extends TalkInput["type"]> = Extract<TalkInput, { type: Type }>;

function resume(state: TalkState, { turn, replyPending }: InputOf<"resumeRequested">): TalkTransition {
  if (state.phase !== "paused") return unchanged(state);
  // Words that ended while the pause settled are newer than this resume: their turn stays, and its answer will come.
  const isAhead = state.turn > turn;
  return unchanged({ ...state, ...NO_REPLY, phase: isAhead || replyPending ? "thinking" : "listening", turn: Math.max(state.turn, turn), holding: false });
}

function startSentence(state: TalkState, now: number): TalkTransition {
  const [sentence] = state.queue;
  if (state.phase !== "speaking" || !sentence || !state.headRequested || state.headStartedAt !== undefined) return unchanged(state);
  return { state: { ...state, headStartedAt: now }, effects: [{ type: "showSpoken", sentence }] };
}

const INPUTS: { readonly [Type in TalkInput["type"]]: (state: TalkState, input: InputOf<Type>, now: number) => TalkTransition } = {
  start: (_, { generation, turn, replyPending }) => ({ state: { ...INITIAL_TALK_STATE, generation, turn, phase: replyPending ? "thinking" : "listening" }, effects: [{ type: "clearFailure" }] }),
  pauseRequested: (state, _, now) => (isLive(state) ? { state: { ...state, ...NO_REPLY, phase: "paused", holding: false }, effects: cut(state, now) } : unchanged(state)),
  resumeRequested: resume,
  stopRequested: (state, _, now) => (state.phase === "off" ? unchanged(state) : { state: { ...state, ...NO_REPLY, phase: "off", holding: false }, effects: cut(state, now) }),
  reply: (state, { chunk }) => receive(state, chunk),
  sentenceStarted: (state, _, now) => startSentence(state, now),
  sentenceEnded: endSentence,
  sentenceCut: endSentence,
  userBegan: (state, _, now) => beginUser(state, now),
  userEnded: (state, { heard }, now) => endUser(state, heard, now),
};

export function reduceTalk(state: TalkState, input: TalkInput, now: number): TalkTransition {
  return (INPUTS[input.type] as (state: TalkState, input: TalkInput, now: number) => TalkTransition)(state, input, now);
}
