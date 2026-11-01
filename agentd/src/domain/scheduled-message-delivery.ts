import type { PickyAgentSession } from "../protocol.js";

/**
 * Whether a prompt a Pi extension sends is one of the session's scheduled messages that Picky delivers as the user's own
 * input, as "Send now" does. Only for a session that settled as cancelled or failed: there Pi's own path meets the admission
 * a stop or restart closed, and the turn's events are dropped as late output of the ended turn, so the message vanishes.
 * Matched by its text against the projected schedule, which still lists it when the delayed-action extension sends it (the
 * extension rewrites its store file after the send). Every other extension prompt keeps Pi's path: a stop still stops a loop
 * or watcher extension that prompts again, and unresolved async work still fences scheduled messages.
 */
export function deliversScheduledMessageAsUserInput(session: PickyAgentSession, text: string): boolean {
  if (session.status !== "cancelled" && session.status !== "failed") return false;
  if (session.archived === true || session.asyncControl?.releasePrepared) return false;
  if (session.asyncControl?.operations.some((operation) => operation.outcome === "accepted")) return false;
  const episode = session.asyncWorkSummary?.episode;
  if (episode && episode.settled !== true) return false;
  return (session.scheduledMessages ?? []).some((message) => message.text === text);
}
