import type { PickyAgentSession } from "../protocol.js";
import type { RuntimeSessionHandle } from "../runtime/types.js";

export interface PendingExtensionUiCancellationDeps {
  session(sessionId: string): PickyAgentSession;
  cancelExtensionQuestion(sessionId: string, requestId: string): Promise<void>;
  patch(sessionId: string, patch: Partial<PickyAgentSession>): Promise<void>;
}

/**
 * Plain chat text sent while a question is open is the user's reply to it, typed in chat instead
 * of the form. Slash commands stay commands. Such a reply goes in as a steer even when sent as a
 * follow-up: a follow-up waits for the turn to end, after the model already moved on.
 */
export function userInputAnswersPendingQuestion(session: PickyAgentSession, text: string): boolean {
  return Boolean(session.pendingExtensionUiRequest) && !text.trimStart().startsWith("/");
}

/**
 * Delivers user input while a question may be open. A chat reply is queued before the question
 * closes: Pi hands queued steering to the model as soon as the asking tool returns, so the model
 * reads the reply before its next step instead of guessing first. Commands close the question first.
 */
export async function deliverClosingPendingQuestion<T extends { handledSynchronously?: boolean }>(deps: PendingExtensionUiCancellationDeps, sessionId: string, handle: RuntimeSessionHandle, text: string, deliver: () => Promise<T>): Promise<T> {
  if (!userInputAnswersPendingQuestion(deps.session(sessionId), text)) {
    await cancelPendingExtensionUiForUserInput(deps, sessionId, handle);
    return deliver();
  }
  let outcome: T;
  try {
    outcome = await deliver();
  } catch (error) {
    await cancelPendingExtensionUiForUserInput(deps, sessionId, handle);
    throw error;
  }
  // An input handler that consumed the text leaves no message behind to read as the answer.
  await cancelPendingExtensionUiForUserInput(deps, sessionId, handle, { answeredInChat: !outcome.handledSynchronously });
  return outcome;
}

/**
 * Cancels an open extension dialog around new user input. `answeredInChat` tells the asking tool
 * that the user's next message, already queued, is the answer.
 */
export async function cancelPendingExtensionUiForUserInput(deps: PendingExtensionUiCancellationDeps, sessionId: string, handle: RuntimeSessionHandle, options: { answeredInChat?: boolean } = {}): Promise<void> {
  const pending = deps.session(sessionId).pendingExtensionUiRequest;
  if (!pending) return;
  // Best-effort cancel of the runtime-side dialog. The bridge may have already
  // discarded this id (turn completed, runtime resume, timeout, etc.) and would
  // throw "Unknown extension UI request"; previously that failure propagated out
  // of supervisor.followUp and got reported to the HUD as `command failed`,
  // which made the user's next message look like it had been silently dropped.
  // Use ignoreUnknown so stale cleanup never blocks new user input, and always
  // run the supervisor-side state reconciliation below.
  if (handle.answerExtensionUi) {
    await handle.answerExtensionUi(pending.id, options.answeredInChat ? { cancelled: true, answeredInChat: true } : { cancelled: true }, { ignoreUnknown: true });
  }
  await deps.cancelExtensionQuestion(sessionId, pending.id);
  if (deps.session(sessionId).pendingExtensionUiRequest?.id === pending.id) {
    await deps.patch(sessionId, { pendingExtensionUiRequest: undefined, thinkingPreview: undefined });
  }
}
