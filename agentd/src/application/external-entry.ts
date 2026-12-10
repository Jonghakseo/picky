import { randomUUID } from "node:crypto";
import type { PickyContextPacket } from "../protocol.js";
import { logAgentd } from "../local-log.js";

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

/**
 * The context of a CLI entry. The desktop context is what the app sees on the screen. With no app connected (quit while a background
 * Host keeps running) there is no screen to describe, so the entry goes ahead with the neutral CLI context instead of failing every
 * `picky submit`; the ack says so (`contextOmitted`), and the CLI tells its caller on stderr.
 */
export async function externalEntryContext(input: {
  commandId: string;
  kind: "submitMain" | "createPickle";
  payload: { captureContext?: boolean; cwd?: string; text?: string };
  hasApp: boolean;
  capture: () => Promise<PickyContextPacket>;
}): Promise<{ context: PickyContextPacket; ackFields: { contextOmitted?: true } }> {
  const { payload, kind } = input;
  if (payload.captureContext && input.hasApp) return { context: await input.capture(), ackFields: {} };
  const neutral = buildNeutralCliContext({ cwd: payload.cwd, transcript: kind === "submitMain" ? payload.text : undefined });
  if (!payload.captureContext) return { context: neutral, ackFields: {} };
  logAgentd("external entry without the app, neutral context", { commandId: input.commandId, kind });
  return { context: neutral, ackFields: { contextOmitted: true } };
}
