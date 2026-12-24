/** What users meet after one event, in the words of `contracts/voice/README.md`. */
import type { InteractionEffect } from "../interaction-event";
import { projectInteraction } from "../interaction-projection";
import type { InteractionTransition } from "../interaction-reducer";
import type { InteractionState, OutputPhase } from "../interaction-state";
import type { VoiceTransition } from "../voice-machine";
import { projectVoice } from "../voice-machine";

export type ScenarioRecord = Record<string, unknown>;

const INPUT_NAMES = { idle: "idle", voiceListening: "listening", voiceFinalizing: "finalizing", voiceSubmitting: "submitting", textSubmitting: "typing" } as const;
const OUTPUT_NAMES = { idle: "idle", waitingForAgent: "waiting", showingTextReply: "textReply", speaking: "speaking", suppressedReply: "suppressed" } as const;

/** Empty, false and absent fields are left out, so a record stays short. */
function compact(fields: ScenarioRecord): ScenarioRecord {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== false && !(Array.isArray(value) && value.length === 0)));
}

function defined(fields: ScenarioRecord): ScenarioRecord {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

/** Pointer targets and scenes carry only their id; contexts only theirs. */
function effectRecord({ type, ...effect }: InteractionEffect): ScenarioRecord {
  const fields: ScenarioRecord = { ...effect };
  if ("context" in effect) {
    delete fields.context;
    fields.contextID = effect.context.id;
  }
  if ("owner" in effect) fields.owner = effect.owner.type;
  if ("target" in effect) {
    delete fields.target;
    fields.pointerID = effect.target.id;
  }
  if ("identity" in effect) delete fields.identity;
  // Swift counts from the first speech in 2001's seconds, so the last digits of a delay say nothing.
  if ("delay" in effect) fields.delay = Math.round(effect.delay * 1e6) / 1e6;
  return defined({ kind: type, ...fields });
}

function speechRecord(output: OutputPhase): ScenarioRecord {
  if (output.type === "waitingForAgent") return { prompt: output.promptPreview };
  return output.type === "speaking" ? { speaking: output.text, finishPending: output.finishPending } : {};
}

function overlayRecord({ overlay }: InteractionState): ScenarioRecord {
  if (overlay.type === "hiding") return { overlay: [overlay.reason], hiding: true };
  return { overlay: overlay.type === "visible" ? [...overlay.reasons].sort() : undefined };
}

/** `drawings`: also the fields of drawings, the pointer, and the reading position ("record": "drawings" in the scenario). */
export function interactionRecord(transition: InteractionTransition, drawings: boolean): ScenarioRecord {
  const { state } = transition;
  const projection = projectInteraction(state);
  const extended = drawings && {
    drawings: projection.agentAnnotations.map(({ id }) => id),
    spotlights: projection.agentAnnotations.filter(({ spotlight }) => spotlight).map(({ id }) => id),
    dismissControl: projection.showsAgentAnnotationDismissControl,
    pointer: projection.pointerTarget?.id,
    waitingAtCursor: projection.isWaitingForCursorResponse,
    upcoming: projection.readingPosition?.upcoming,
  };
  return {
    ...compact({
      input: INPUT_NAMES[state.input.type],
      output: OUTPUT_NAMES[state.output.type],
      ...speechRecord(state.output),
      bubble: projection.latestDisplayText,
      queued: state.queuedSpeechReplies.map(({ text }) => text),
      ...overlayRecord(state),
      ignored: transition.journal.some(({ kind }) => kind === "staleEvent"),
      ...extended,
    }),
    effects: transition.effects.map(effectRecord),
  };
}

export function cursorRecord({ state, effects }: VoiceTransition): ScenarioRecord {
  const { voiceState, promptBubble } = projectVoice(state);
  return {
    ...compact({
      cursor: voiceState,
      prompt: promptBubble.type === "recognized" ? promptBubble.text : undefined,
      promptRecognizing: promptBubble.type === "recognizing",
      response: state.context.responseBubbleText,
      finishPending: state.context.isSpeechFinishPending,
      queued: state.context.speechQueue.map(({ text }) => text),
    }),
    effects: effects.map(({ type, ...fields }) => defined({ kind: type, ...fields })),
  };
}
