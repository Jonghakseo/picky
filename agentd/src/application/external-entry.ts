import { randomUUID } from "node:crypto";
import type { PickyContextPacket } from "../protocol.js";

/** What a terminal or script sends to submit to the main agent or create a Pickle. */
export interface ExternalEntryPayload {
  text?: string;
  title?: string;
  instructions?: string;
  /** A blank Pickle: nothing is sent to it, and it names itself. */
  empty?: boolean;
  captureContext: boolean;
  cwd?: string;
  group?: string;
  notifyMainOnCompletion?: boolean;
  notifyMacOSOnCompletion?: boolean;
}

/** The completion channels a caller chose; an omitted one is left out so the new-Pickle default applies. */
export function chosenCompletionNotifications(payload: ExternalEntryPayload): { notifyMainOnCompletion?: boolean; notifyMacOSOnCompletion?: boolean } {
  return {
    ...(payload.notifyMainOnCompletion !== undefined ? { notifyMainOnCompletion: payload.notifyMainOnCompletion } : {}),
    ...(payload.notifyMacOSOnCompletion !== undefined ? { notifyMacOSOnCompletion: payload.notifyMacOSOnCompletion } : {}),
  };
}

/** What an external creation asks the Host for: a blank Pickle (its placeholder title and instructions stop here), or a title and the first instructions. */
export function externalPickleContent(payload: ExternalEntryPayload): { empty: true } | { title: string; instructions: string } {
  return payload.empty ? { empty: true } : { title: payload.title!, instructions: payload.instructions! };
}

/** A context capture the app has been asked for and not answered yet. */
export interface ExternalEntryPending {
  resolve: (context: PickyContextPacket) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export function buildNeutralCliContext(payload: { cwd?: string; transcript?: string }): PickyContextPacket {
  return {
    id: `context-cli-${randomUUID()}`,
    source: "cli",
    capturedAt: new Date().toISOString(),
    screenshots: [],
    inkMarks: [],
    warnings: [],
    ...(payload.transcript !== undefined ? { transcript: payload.transcript } : {}),
    ...(payload.cwd !== undefined ? { cwd: payload.cwd } : {}),
  };
}
