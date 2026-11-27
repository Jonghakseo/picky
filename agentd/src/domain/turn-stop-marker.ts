import type { PickyMessagePresentation } from "../protocol-message-presentation.js";

/** Why a model turn was stopped. Absent: the user stopped it. `input`: Picky stopped it to deliver a message the user sent (auto delivery). */
export type TurnStopReason = "input";

/** The system line a stopped turn leaves in the conversation. `text` is the English wording for readers without the code. */
export function stoppedTurnMarker(reason?: TurnStopReason): { text: string; presentation: PickyMessagePresentation } {
  return reason === "input"
    ? { text: "Stopped the work to deliver your message", presentation: { code: "turnStoppedForMessage" } }
    : { text: "Cancelled by user", presentation: { code: "sessionCancelledByUser" } };
}
