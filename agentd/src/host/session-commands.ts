import type { WakeOutcome } from "./scheduled-message-wake.js";
import type { SessionTopology } from "./session-directory.js";

/**
 * The Host's own commands to a Pickle's daemon (docs/github-connector-plan.md 11.3): the follow-up that hands a pull request's new
 * activity to its Pickle, and the system note that records what the user did. No client is involved, so the placement a client's
 * command gets (which waits for a relay to see the child's first frame) does not apply; the Host looks at the topology itself.
 */

export interface SessionCommandDeps {
  topology: Pick<SessionTopology, "childFor">;
  /** Starts the session's child when it has none (`ChildLifecycle.wakeForHost`). */
  wake(sessionId: string): WakeOutcome;
  links: { sendToDaemon(target: { kind: "primary" } | { kind: "child"; sessionId: string; generation: number }, body: Record<string, unknown>, timeoutMs: number): Promise<void> };
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface SendOptions {
  /** Start the Pickle's child when it sleeps. Off for a note that is not worth waking it for: it goes to whoever holds the session. */
  wake: boolean;
  timeoutMs: number;
}

const POLL_MS = 250;
/** A child that just started can refuse a command for a session it has not finished loading; a few more tries find it ready. */
const FRESH_CHILD_RETRY_MS = 500;
const FRESH_CHILD_ATTEMPTS = 3;

/** Nothing was sent: the Pickle's child was still starting at the deadline. */
export class DaemonNotStartedError extends Error {
  constructor() {
    super("The Pickle's daemon did not start in time.");
    this.name = "DaemonNotStartedError";
  }
}

export class SessionCommands {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly deps: SessionCommandDeps) {
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = deps.now ?? Date.now;
  }

  /** `body` is the command without its id and protocol version. Resolves at the daemon's ack. */
  async send(sessionId: string, body: Record<string, unknown>, options: SendOptions): Promise<void> {
    const deadline = this.now() + options.timeoutMs;
    let woke = false;
    for (;;) {
      const child = this.deps.topology.childFor(sessionId);
      if (child) return this.sendToChild(child, body, deadline, woke);
      if (!options.wake) return this.deps.links.sendToDaemon({ kind: "primary" }, body, Math.max(deadline - this.now(), 1));
      const outcome = this.deps.wake(sessionId);
      woke = true;
      // A session no child can serve (one the primary runs itself, or whose file is gone) is the primary's.
      if (outcome === "unavailable") return this.deps.links.sendToDaemon({ kind: "primary" }, body, Math.max(deadline - this.now(), 1));
      if (this.now() >= deadline) throw new DaemonNotStartedError();
      await this.sleep(POLL_MS);
    }
  }

  private async sendToChild(child: { sessionId: string; generation: number }, body: Record<string, unknown>, deadline: number, fresh: boolean): Promise<void> {
    const attempts = fresh ? FRESH_CHILD_ATTEMPTS : 1;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.deps.links.sendToDaemon({ kind: "child", sessionId: child.sessionId, generation: child.generation }, body, Math.max(deadline - this.now(), 1));
      } catch (error) {
        if (attempt >= attempts || this.now() >= deadline) throw error;
        await this.sleep(FRESH_CHILD_RETRY_MS);
      }
    }
  }
}
