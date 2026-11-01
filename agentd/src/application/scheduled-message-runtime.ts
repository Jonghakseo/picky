import { deliversScheduledMessageAsUserInput } from "../domain/scheduled-message-delivery.js";
import { logAgentd } from "../local-log.js";
import type { PickyAgentSession } from "../protocol.js";
import type { RuntimeSessionHandle } from "../runtime/types.js";

export interface ScheduledMessageRuntimeDeps {
  session(sessionId: string): PickyAgentSession | undefined;
  /** A child home's session in the primary: the primary never runs it. */
  isChildSession(sessionId: string): boolean;
  hasRuntime(sessionId: string): boolean;
  asyncHosted(sessionId: string): boolean;
  releaseCommitted(sessionId: string): boolean;
  /** The on-demand resume opening the Pickle in the app uses (no restart notice). */
  resume(session: PickyAgentSession): Promise<RuntimeSessionHandle | undefined>;
  steer(sessionId: string, text: string): Promise<unknown>;
  followUp(sessionId: string, text: string): Promise<unknown>;
}

/** Keeps a session's scheduled messages deliverable: their timers need a runtime, and their delivery must not vanish. */
export class ScheduledMessageRuntime {
  constructor(private readonly deps: ScheduledMessageRuntimeDeps) {}

  /**
   * A scheduled message's timer lives only in the delayed-action extension of a running runtime, and the Host starts a sleeping
   * Pickle's daemon shortly before one falls due (`host/scheduled-message-wake.ts`). Startup restore leaves an idle session without
   * a runtime, so this resumes one for a session that still lists a scheduled message: the extension rehydrates its timers in
   * session_start and sends the message on its own clock. Only for async-hosted sessions: a settled session without async
   * tracking would drop the events of the turn the message starts. True when it attached a runtime, so the caller reopens idle
   * admission as after a restore's resume.
   */
  async resumeAtStartup(sessionId: string): Promise<boolean> {
    const session = this.deps.session(sessionId);
    if (!session || session.archived === true || !session.scheduledMessages?.length) return false;
    if (this.deps.isChildSession(sessionId) || this.deps.hasRuntime(sessionId) || !this.deps.asyncHosted(sessionId)) return false;
    return (await this.deps.resume(session)) !== undefined;
  }

  /**
   * See `deliversScheduledMessageAsUserInput`. Delivered through the same input path as "Send now" (`sendScheduledMessageNow`),
   * as a follow-up when Pi was asked to queue it. A rejection is logged and passed on, so the caller puts the prompt back on Pi's path.
   */
  claimExtensionMessage(sessionId: string, text: string, deliverAs: "steer" | "followUp" | undefined): Promise<void> | undefined {
    const session = this.deps.session(sessionId);
    if (!session || !deliversScheduledMessageAsUserInput(session, text) || this.deps.releaseCommitted(sessionId)) return undefined;
    logAgentd("scheduled message delivered as user input", { sessionId, status: session.status, textChars: text.length });
    const delivery = deliverAs === "followUp" ? this.deps.followUp(sessionId, text) : this.deps.steer(sessionId, text);
    return delivery.then(() => undefined, (error: unknown) => {
      logAgentd("scheduled message delivery as user input failed; left to Pi", { sessionId, error: error instanceof Error ? error.message : String(error) });
      throw error;
    });
  }
}
