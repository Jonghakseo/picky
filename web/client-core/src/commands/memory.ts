/** The Memory page: memories, and their automatic cleanup. */
import { z } from "zod";
import type { HostCommand } from "../host/host-client";
import type { CommandName } from "../page/protocol";
import type { MemorySnapshot } from "../page/protocol-memory";
import { Id, MAX_TEXT_CHARS, Nothing, type CommandContext, type Rows } from "./context";
import { operate } from "./daemon-answer";

const MemoryText = z.string().max(MAX_TEXT_CHARS);
const Draft = z.object({ scope: z.enum(["user", "project"]), projectId: z.string().nullable().optional(), topic: MemoryText, title: MemoryText, content: MemoryText, tier: z.enum(["profile", "log", "note"]) });
const Memory = z.object({ memoryId: Id });
const Proposal = z.object({ proposalId: Id });
const Rule = z.object({ ruleId: Id });

export const MEMORY_ROWS: Rows<Extract<CommandName, `memory.${string}`>> = {
  "memory.list": { args: Nothing, run: async (_args, context, signal) => (await operate(context, { type: "listMemories" }, { reply: "memoryList", signal })).snapshot as MemorySnapshot },
  "memory.save": {
    args: z.object({ draft: Draft, memoryId: Id.optional() }),
    run: ({ draft, memoryId }, context) => change(context, { type: "saveMemory", memoryDraft: draft, ...(memoryId === undefined ? {} : { memoryId }) }),
  },
  "memory.delete": { args: Memory, run: (args, context) => change(context, { type: "deleteMemory", ...args }) },
  "memory.setLocks": { args: Memory.extend({ locks: z.object({ move: z.boolean(), edit: z.boolean(), delete: z.boolean() }) }), run: (args, context) => change(context, { type: "setMemoryLocks", ...args }) },
  "memory.cleanup.read": { args: Nothing, run: (_args, context) => cleanup(context, { type: "getMemoryDreaming" }) },
  "memory.cleanup.setEnabled": { args: z.object({ enabled: z.boolean() }), run: (args, context) => cleanup(context, { type: "setMemoryDreamingEnabled", ...args }) },
  "memory.cleanup.run": { args: Nothing, run: (_args, context) => cleanup(context, { type: "runMemoryDreaming" }) },
  "memory.cleanup.cancel": { args: Nothing, run: (_args, context) => cleanup(context, { type: "cancelMemoryDreaming" }) },
  "memory.cleanup.apply": { args: Proposal.extend({ changeIds: z.array(Id).max(5_000) }), run: (args, context) => cleanup(context, { type: "applyMemoryDreamingProposal", ...args }) },
  "memory.cleanup.discard": { args: Proposal, run: (args, context) => cleanup(context, { type: "discardMemoryDreamingProposal", ...args }) },
  "memory.cleanup.undo": { args: z.object({ backupId: Id }), run: (args, context) => cleanup(context, { type: "undoMemoryDreaming", ...args }) },
  "memory.cleanup.addRule": { args: z.object({ text: MemoryText, origin: MemoryText.optional() }), run: ({ text, origin }, context) => cleanup(context, { type: "addMemoryDreamingRule", text, ...(origin === undefined ? {} : { title: origin }) }) },
  "memory.cleanup.updateRule": { args: Rule.extend({ text: MemoryText }), run: (args, context) => cleanup(context, { type: "updateMemoryDreamingRule", ...args }) },
  "memory.cleanup.removeRule": { args: Rule, run: (args, context) => cleanup(context, { type: "removeMemoryDreamingRule", ...args }) },
};

async function change(context: CommandContext, command: HostCommand): Promise<null> {
  await operate(context, command, { reply: "memoryOperationCompleted" });
  return null;
}

/** The answer carries the whole state, also a refusal's: the topic has it before the page hears of the result. */
async function cleanup(context: CommandContext, command: HostCommand): Promise<null> {
  await operate(context, command, { reply: "memoryDreamingState" });
  return null;
}
