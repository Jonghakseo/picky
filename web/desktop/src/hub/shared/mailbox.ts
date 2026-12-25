/** The inbox as the page holds it (`mailbox.ts` in web/ui), for `host.shared`: it stays when the page is hidden, with its undo. */
import { signal, type ReadonlySignal } from "@preact/signals";
import { EMPTY_MAILBOX, stepMailbox, type Mailbox, type MailboxCommand, type MailboxEvent } from "@ui/hub/inbox/mailbox";
import type { CommandFailure } from "../../../../client-core/src/page/protocol";
import type { HubHost } from "../host";
import { followWhole } from "./home";

export interface MailboxModel {
  state: ReadonlySignal<Mailbox>;
  /** Steps it and sends its commands. */
  step(event: MailboxEvent): void;
}

export function mailbox({ source }: HubHost): MailboxModel {
  const state = signal<Mailbox>(EMPTY_MAILBOX);
  const step = (event: MailboxEvent): void => {
    const [next, commands] = stepMailbox(state.peek(), event);
    state.value = next;
    for (const command of commands) void send(command);
  };
  const send = async (command: MailboxCommand): Promise<void> => {
    const { id: itemId } = command;
    if (command.type === "read") {
      const outcome = await source.command("mailbox.item", { itemId });
      return step(outcome.ok ? { type: "loaded", item: outcome.value } : { type: "quietlyFailed", command: "read", id: itemId });
    }
    const outcome = await change(command);
    if (!outcome.ok) step(command.type === "open" ? { type: "quietlyFailed", command: "open", id: itemId } : { type: "changeFailed" });
  };
  const change = (command: MailboxCommand): Promise<{ ok: true } | { ok: false; error: CommandFailure }> => {
    const { id: itemId } = command;
    switch (command.type) {
      case "open": return source.command("inbox.markOpened", { itemId });
      case "setDone": return source.command("mailbox.setDone", { itemId, done: command.done });
      case "reschedule": return source.command("mailbox.reschedule", { itemId, deliverAt: new Date(command.at).toISOString() });
      case "receiveNow": return source.command("mailbox.reschedule", { itemId, now: true });
      default: return source.command("mailbox.remove", { itemId });
    }
  };
  followWhole(source, "mailbox", ({ loaded, revision, usage }, items) => {
    const held = state.peek();
    // Another connection counts from its own start.
    if (held.hasSnapshot && (!loaded || revision < held.revision)) step({ type: "reset" });
    if (loaded && usage) step({ type: "snapshot", revision, items, usage });
  });
  return { state, step };
}
