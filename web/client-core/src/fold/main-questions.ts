/**
 * The one question the main agent's panel shows (`PickyMainQuestionPanelManager`). Questions of this app itself, such as whether Picky
 * may operate an app, wait in order before the agent's: they are answered here and never sent to the Host.
 */
import type { PickyExtensionUiRequest } from "@src/protocol";

/** What closing a question without an answer sends. */
export const CANCELLED = { cancelled: true } as const;

export class MainQuestions {
  private agents?: PickyExtensionUiRequest;
  private own: Array<{ request: PickyExtensionUiRequest; answer(value: unknown): void }> = [];

  constructor(private readonly changed: () => void = () => {}) {}

  get shown(): PickyExtensionUiRequest | null {
    return this.own[0]?.request ?? this.agents ?? null;
  }

  asked(request: PickyExtensionUiRequest): void {
    this.agents = request;
  }

  /** A word about an older question must not close a newer one. */
  settled(requestId: unknown): void {
    if (this.agents?.id === requestId) this.agents = undefined;
  }

  /** The agent's question is gone with its conversation or its connection. This app's own stay. */
  dropAgents(): void {
    this.agents = undefined;
  }

  /** `answer` is called once, with the form's value or `CANCELLED`, unless the question is withdrawn. */
  ask(request: PickyExtensionUiRequest, answer: (value: unknown) => void): void {
    this.own.push({ request, answer });
    this.changed();
  }

  /** Nobody can answer it any more: what it was for has ended. */
  withdraw(requestId: string): void {
    this.own = this.own.filter(({ request }) => request.id !== requestId);
    this.changed();
  }

  /** False for a question that is the agent's to hear the answer of. */
  answerOwn(requestId: string, value: unknown): boolean {
    const question = this.own.find(({ request }) => request.id === requestId);
    if (!question) return false;
    this.withdraw(requestId);
    question.answer(value ?? CANCELLED);
    return true;
  }
}
