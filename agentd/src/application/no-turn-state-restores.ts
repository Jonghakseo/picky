import type { PickyAgentSession } from "../protocol.js";

/**
 * The status fields a slash command that runs no turn (`/name`, `/reload`, ...) must give back when it ends, so the command
 * does not leave the Pickle looking as if a turn just finished. `remember` takes them before the command runs; the runtime event
 * handler `consume`s them when its terminal status arrives.
 */
export class NoTurnStateRestores {
  private readonly restores = new Map<string, Partial<PickyAgentSession>>();

  remember(sessionId: string, session: PickyAgentSession): void {
    this.restores.set(sessionId, {
      status: session.status,
      lastSummary: session.lastSummary,
      finalAnswer: session.finalAnswer,
      thinkingPreview: session.thinkingPreview,
    });
  }

  consume(sessionId: string): Partial<PickyAgentSession> | undefined {
    const restore = this.restores.get(sessionId);
    this.restores.delete(sessionId);
    return restore;
  }

  forget(sessionId: string): void {
    this.restores.delete(sessionId);
  }
}
