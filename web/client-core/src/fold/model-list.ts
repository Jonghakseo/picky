/** Whether the main agent has a model it can use (the model options of `PickyMainAgentConversationStore`). */
import { HostCommandError } from "../host/errors";
import type { HostClient, HostFrame } from "../host/host-client";
import type { ModelCheck } from "../page/protocol-onboarding";

const TIMEOUT_MS = 15_000;

export class ModelList {
  /** How many the last answer had. */
  private count?: number;
  private failure?: { message?: string };
  private lookups = 0;

  constructor(private readonly options: { host: Pick<HostClient, "request">; onChanged(): void; timeoutMs?: number }) {}

  /** A list that was usable stays so while it is read again, and when that fails. */
  get check(): ModelCheck {
    if (this.count) return { kind: "ready" };
    if (this.failure) return { kind: "failed", ...this.failure };
    return { kind: this.count === undefined ? "checking" : "missing" };
  }

  refresh(): void {
    const lookup = (this.lookups += 1);
    this.failure = undefined;
    // An empty list was the answer to another question.
    if (this.count === 0) this.count = undefined;
    this.options.onChanged();
    this.options.host.request({ type: "listMainAgentModels" }, { timeoutMs: this.options.timeoutMs ?? TIMEOUT_MS, matches: ({ type }) => type === "mainAgentModelsSnapshot" }).catch((error: unknown) => {
      if (lookup !== this.lookups) return;
      this.failure = error instanceof HostCommandError ? { message: error.message } : {};
      this.options.onChanged();
    });
  }

  /** It says nothing about the accounts: a lookup without an answer waits for the next connection. */
  disconnected(): void {
    this.lookups += 1;
    this.failure = undefined;
    this.options.onChanged();
  }

  receive({ type, models }: HostFrame): void {
    if (type !== "mainAgentModelsSnapshot") return;
    this.lookups += 1;
    this.count = (models as unknown[]).length;
    this.failure = undefined;
    this.options.onChanged();
  }
}
