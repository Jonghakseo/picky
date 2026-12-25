/** The Hub's inbox (`agentd/src/host/inbox-protocol.ts`), and what the conversation page asks besides `main.*`. */
import { homedir } from "node:os";
import { z } from "zod";
import type { InboxItem } from "@src/domain/inbox";
import { isoTimestamp } from "@src/protocol-base";
import type { CommandName } from "../page/protocol";
import { ask, CommandRefusal, Id, Nothing, sendToHost, type CommandContext, type Rows } from "./context";
import { resumeCommand } from "./work";

const OnItem = z.object({ itemId: Id });

async function readItem(context: CommandContext, itemId: string, signal: AbortSignal): Promise<InboxItem> {
  const { item } = await ask(context, { type: "getInboxItem", itemId }, { signal, reply: "inboxCommandResult" });
  if (!item) throw new CommandRefusal("noReply", "The Host answered without the item.");
  return item as InboxItem;
}

export const MAILBOX_ROWS: Rows<Extract<CommandName, `mailbox.${string}`> | "main.resumeCommand" | "main.messages"> = {
  "mailbox.list": { args: z.object({ from: z.number().int().nonnegative() }), run: async ({ from }, context) => context.hubHome.mailboxPage(from) },
  "mailbox.item": { args: OnItem, run: ({ itemId }, context, signal) => readItem(context, itemId, signal) },
  "mailbox.setDone": { args: OnItem.extend({ done: z.boolean() }), run: (args, context) => sendToHost(context, { type: "setInboxItemDone", ...args }) },
  "mailbox.reschedule": {
    args: z.union([z.strictObject({ itemId: Id, deliverAt: isoTimestamp }), z.strictObject({ itemId: Id, now: z.literal(true) })]),
    run: (args, context) => sendToHost(context, { type: "rescheduleInboxItem", ...args }),
  },
  "mailbox.remove": { args: OnItem, run: (args, context) => sendToHost(context, { type: "removeInboxItem", ...args }) },
  "mailbox.openAttachment": {
    args: OnItem.extend({ path: z.string().min(1).max(4_096), reveal: z.boolean().optional() }),
    run: async ({ itemId, path, reveal }, context, signal) => {
      const { shell } = context;
      if (!shell) throw new CommandRefusal("noShell", "This needs the Picky app.");
      // The Host says which files the item has: a page cannot have any other opened.
      const { attachments } = await readItem(context, itemId, signal);
      if (!attachments.some((one) => one.path === path)) throw new CommandRefusal("notReferenced", "This item has no such file.");
      await (reveal ? shell.revealFile(path) : shell.openFile(path));
      return null;
    },
  },
  "main.messages": {
    args: z.object({ before: Id }),
    run: async ({ before }, context) => {
      const page = context.main.olderThan(before);
      if (!page) throw new CommandRefusal("notFound", "This message is not in the conversation any more.");
      return page;
    },
  },
  "main.resumeCommand": {
    args: Nothing,
    run: async (_args, context) => {
      const { piSession } = context.main.state();
      if (!piSession?.sessionFilePath) throw new CommandRefusal("notFound", "The conversation has no Pi session yet.");
      return { command: resumeCommand(piSession.cwd || homedir(), piSession.sessionFilePath) };
    },
  },
};
