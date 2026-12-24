/**
 * The unsent message (`PickyHubConversationDraftStore`). It belongs to the page that hosts the Hub, so it outlives the field when
 * setup takes the page's place. Only the field reads it, so typing draws nothing else again.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { PickyReplyReference } from "@src/protocol-reply-reference";

export interface DraftState {
  text: string;
  /** The message the next one replies to. */
  replyTo?: PickyReplyReference;
  /** Grows when something outside the field asks for the focus. */
  focusRequest: number;
}
export type SendResult = { ok: true } | { ok: false; reason: string };

export interface ConversationDraft {
  state: ReadonlySignal<DraftState>;
  setText(text: string): void;
  /** Quotes a message; undefined takes the quote away. */
  reply(to: PickyReplyReference | undefined): void;
  /** Puts a request into the field for the user to send. What is there stays, and nothing is added twice. */
  insertExample(example: string): void;
  /** True once for each request, also for a field that is drawn after it. */
  takeFocusRequest(): boolean;
  /** Refused, all of it stays; sent, only what was typed since does. Undefined when there is nothing to send. */
  submit(send: (text: string, replyTo: PickyReplyReference | undefined) => Promise<SendResult>): Promise<SendResult | undefined>;
}

export function createDraft(text = ""): ConversationDraft {
  const state = signal<DraftState>({ text, focusRequest: 0 });
  let taken = 0;
  const change = (part: Partial<DraftState>): void => { state.value = { ...state.peek(), ...part }; };
  const withoutReply = (): void => {
    const { replyTo: _, ...rest } = state.peek();
    state.value = rest;
  };
  const askForFocus = (): void => change({ focusRequest: state.peek().focusRequest + 1 });
  return {
    state,
    setText: (next) => change({ text: next }),
    reply(to) {
      if (!to) return withoutReply();
      change({ replyTo: to });
      askForFocus();
    },
    insertExample(example) {
      const [added, held] = [example.trim(), state.peek().text];
      if (added === "") return;
      if (held.trim() === "") change({ text: added });
      else if (!held.includes(added)) change({ text: held.endsWith("\n") ? held + added : `${held}\n${added}` });
      askForFocus();
    },
    takeFocusRequest() {
      const { focusRequest } = state.peek();
      const isNew = focusRequest !== taken;
      taken = focusRequest;
      return isNew;
    },
    async submit(send) {
      const { text: sent, replyTo } = state.peek();
      if (sent.trim() === "") return undefined;
      const result = await send(sent, replyTo);
      if (!result.ok) return result;
      if (state.peek().text === sent) change({ text: "" });
      if (state.peek().replyTo === replyTo) withoutReply();
      return result;
    },
  };
}
