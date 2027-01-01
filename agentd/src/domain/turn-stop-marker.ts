import type { PickyMessagePresentation } from "../protocol-message-presentation.js";

/** Why a model turn was stopped. Absent: the user stopped it. `input`: Picky stopped it to deliver a message the user sent (auto delivery). */
export type TurnStopReason = "input";

/**
 * The system line a stopped turn leaves in the conversation, `undefined` when it leaves none. `text` is the English wording for
 * readers without the code. A stop for a message (`input`) leaves none: the message itself follows, and the turn goes on with it.
 */
export function stoppedTurnMarker(reason?: TurnStopReason): { text: string; presentation: PickyMessagePresentation } | undefined {
  return reason === "input" ? undefined : { text: "Cancelled by user", presentation: { code: "sessionCancelledByUser" } };
}
