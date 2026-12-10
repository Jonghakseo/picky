import type { EventEnvelope } from "../protocol.js";
import { isFinalSessionStatus } from "../domain/session-status.js";
import { PickyCliServerError } from "./ws-client.js";

/** Ack matching, `--wait` reply matching, and output for the CLI's external entry commands (`submit`, `pickle-create`). */

/** The app was not running, so nothing on the screen went with the request (docs/host-background-mode.md). */
export const CONTEXT_OMITTED_NOTICE = "Picky app is not open, so this was sent without screen context.";

export type ExternalEntryAck = Extract<EventEnvelope, { type: "externalEntryAck" }>;

export function matchExternalEntryAck(kind: "submitMain" | "createPickle"): (event: EventEnvelope, commandId: string) => ExternalEntryAck | null {
  return (event, commandId) => {
    if (event.type !== "externalEntryAck") return null;
    if (event.commandId !== commandId) return null;
    if (event.kind !== kind) return null;
    if (event.errorMessage) {
      throw new PickyCliServerError("external_entry_failed", event.errorMessage, commandId);
    }
    if (event.contextOmitted) process.stderr.write(`${CONTEXT_OMITTED_NOTICE}\n`);
    return event;
  };
}

/**
 * Reply matcher for `submit --wait`: the route may have taken the quick_reply path
 * (main agent answers without opening a Pickle) or the create path (a new Pickle
 * session whose first message is the assistant reply). Match whichever lands.
 */
export function matchMainReplyForContext(event: EventEnvelope, ack: ExternalEntryAck): string | null {
  if (event.type === "quickReply" && (event as { contextId?: string }).contextId === ack.contextId) {
    return (event as { text?: string }).text ?? "";
  }
  return matchPickleFinalAnswerForSession(event, ack);
}

/** Second command for `--wait`: the daemon replies once the acked Pickle reaches a terminal status. */
export function awaitTerminalAfterAck(ack: ExternalEntryAck): { type: "awaitPickleSessionTerminal"; sessionId: string } | undefined {
  return ack.sessionId ? { type: "awaitPickleSessionTerminal", sessionId: ack.sessionId } : undefined;
}

/**
 * Reply matcher for `pickle-create --wait`: hang on until the Pickle session
 * reaches a terminal status and surface its final answer.
 */
export function matchPickleFinalAnswerForSession(event: EventEnvelope, ack: ExternalEntryAck): string | null {
  if (!ack.sessionId || event.type !== "pickleSessionUpdated") return null;
  const session = event.session;
  if (session.id !== ack.sessionId) return null;
  if (isFinalSessionStatus(session.status)) return session.finalAnswer ?? session.lastSummary ?? "";
  return null;
}

export function printAck(ack: ExternalEntryAck | EventEnvelope, asJson: boolean | undefined, defaultMessage: string): void {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(ack, null, 2)}\n`);
    return;
  }
  const sessionId = (ack as { sessionId?: string }).sessionId;
  if (sessionId) {
    process.stdout.write(`${defaultMessage} (session=${sessionId})\n`);
  } else {
    process.stdout.write(`${defaultMessage}\n`);
  }
}

/** `detailLines` print right under the headline, before the reply. */
export function printWaitResult(ack: ExternalEntryAck, replyText: string, asJson: boolean | undefined, defaultMessage: string, detailLines: readonly string[] = []): void {
  if (asJson) {
    process.stdout.write(`${JSON.stringify({ ack, reply: replyText }, null, 2)}\n`);
    return;
  }
  const sessionId = ack.sessionId;
  if (sessionId) process.stdout.write(`${defaultMessage} (session=${sessionId})\n`);
  else process.stdout.write(`${defaultMessage}\n`);
  for (const line of detailLines) process.stdout.write(`${line}\n`);
  if (replyText.length > 0) process.stdout.write(`${replyText}\n`);
}
