import type { PickyExtensionUiRequest } from "../protocol.js";

/** How a question posted as the main agent's pending question ended: a client's answer, or it lost its place before anyone answered. */
export type MainQuestionOutcome = { answered: unknown } | { displaced: true };

/** What the queue needs of the daemon that owns the main agent (`MainAgentCoordinator`). */
export interface MainQuestionPort {
  postMainQuestion(request: PickyExtensionUiRequest): Promise<MainQuestionOutcome>;
  whenNoMainQuestion(): Promise<void>;
  withdrawMainQuestion(requestId: string): void;
}

const RETRY_DELAY_MS = 300;

/**
 * Questions for the user that do not belong to the main agent's turn, shown as the main agent's pending question so the Mac panel
 * and the phone both show them: a Task's request to use a Vault item (docs/vault-implementation.md 15).
 *
 * The main agent has one pending question at a time, and its own turn owns that place: Pi's question replaces another, and a cancelled
 * or interrupted turn clears it. None of that is the user refusing a Task. So a question here waits while another one is pending, is
 * asked one at a time in the order it came, and is asked again (under a new id, after a short pause so a turn that is ending settles
 * first) when it was displaced. It ends only with a client's answer or when its caller gives up.
 */
export class MainQuestionQueue {
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly main: MainQuestionPort, private readonly options: { retryDelayMs?: number } = {}) {}

  /**
   * Resolves with the answer exactly as a client sent it (a person's "no" is `{ cancelled: true }`), or with `{ cancelled: true }` once
   * `signal` aborts. `build` makes the request for each showing and must give each a new id.
   */
  ask(build: () => PickyExtensionUiRequest, signal?: AbortSignal): Promise<unknown> {
    const run = this.tail.then(() => this.askInTurn(build, signal));
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  private async askInTurn(build: () => PickyExtensionUiRequest, signal: AbortSignal | undefined): Promise<unknown> {
    while (!signal?.aborted) {
      await untilAborted(this.main.whenNoMainQuestion(), signal);
      if (signal?.aborted) break;
      const request = build();
      const withdraw = (): void => this.main.withdrawMainQuestion(request.id);
      signal?.addEventListener("abort", withdraw, { once: true });
      let outcome: MainQuestionOutcome;
      try {
        outcome = await this.main.postMainQuestion(request);
      } finally {
        signal?.removeEventListener("abort", withdraw);
      }
      if ("answered" in outcome) return outcome.answered;
      if (signal?.aborted) break;
      await untilAborted(new Promise<void>((resolve) => { setTimeout(resolve, this.options.retryDelayMs ?? RETRY_DELAY_MS).unref(); }), signal);
    }
    return { cancelled: true };
  }
}

/** `work`, or nothing more once `signal` aborts. */
function untilAborted(work: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return work;
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = (): void => { signal.removeEventListener("abort", done); resolve(); };
    signal.addEventListener("abort", done, { once: true });
    void work.then(done, done);
  });
}
