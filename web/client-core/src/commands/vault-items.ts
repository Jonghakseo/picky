/** The Vault page's commands: the batches and limits of `PickyVaultStore`. The Host checks every item and patch itself. */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { VAULT_LIMITS, VaultApprovalSchema, VaultSecretSchema, VaultSourceSchema, VaultSubjectSchema, type VaultUse } from "@src/domain/vault";
import type { HostCommand, HostFrame } from "../host/host-client";
import { errorMessage } from "../log";
import type { CommandArgs, CommandName, CommandValue } from "../page/protocol";
import { ask, CommandRefusal, Id, Nothing, sendToHost, type CommandContext, type Rows } from "./context";

const TIMEOUT_MS = 20_000;
/** The Host itself waits 20 s for whoever keeps the value. */
const VALUE_TIMEOUT_MS = 25_000;
const MAX_ITEMS = 100_000;

/** Checked by the Host, whose refusal repeats no part of it. */
const HostChecked = <Value>() => z.custom<Value>((value) => typeof value === "object" && value !== null && !Array.isArray(value), "an object is expected");
const Seconds = z.number().int().positive();

interface VaultResult extends HostFrame {
  updated?: string[];
  removed?: string[];
}

export const VAULT_ITEMS_ROWS: Rows<Extract<CommandName, `vaultItems.${string}` | `vaultImport.${string}`>> = {
  "vaultItems.create": { args: z.object({ item: HostChecked<CommandArgs<"vaultItems.create">["item"]>(), value: z.string() }), run: create },
  "vaultItems.update": {
    args: z.object({ itemId: Id, patch: HostChecked<CommandArgs<"vaultItems.update">["patch"]>() }),
    run: (args, context) => sendToHost(context, { type: "updateVaultItem", ...args }, TIMEOUT_MS),
  },
  "vaultItems.updateMany": {
    args: z.object({ itemIds: z.array(Id).min(1).max(MAX_ITEMS), patch: HostChecked<CommandArgs<"vaultItems.updateMany">["patch"]>() }),
    run: updateMany,
  },
  "vaultItems.remove": { args: z.object({ itemId: Id }), run: (args, context) => sendToHost(context, { type: "removeVaultItem", ...args }, TIMEOUT_MS) },
  "vaultItems.removeDisabled": { args: z.object({ source: VaultSourceSchema }), run: removeDisabled },
  "vaultItems.uses": {
    args: z.object({ itemId: Id.optional(), limit: z.number().int().min(1).max(200).optional() }),
    run: async (args, context, signal) => {
      const { uses } = await ask(context, { type: "listVaultUses", ...args }, { signal, reply: "vaultCommandResult", timeoutMs: TIMEOUT_MS }) as HostFrame & { uses?: VaultUse[] };
      return { uses: uses ?? [] };
    },
  },
  "vaultItems.revokeGrant": {
    args: z.object({ itemId: Id, sessionId: Id, secret: VaultSecretSchema.optional() }),
    run: (args, context) => sendToHost(context, { type: "revokeVaultGrant", ...args }, TIMEOUT_MS),
  },

  "vaultImport.chooseFile": {
    args: Nothing,
    run: async (_args, context) => {
      if (!context.shell) throw new CommandRefusal("noShell", "This needs the Picky app.");
      const path = await context.shell.chooseFile({ extensions: ["csv", "txt"] });
      if (path === null) return { chosen: false };
      await sendToHost(context, { type: "readVaultImportFile", path }, TIMEOUT_MS);
      return { chosen: true };
    },
  },
  "vaultImport.read": { args: z.object({ path: z.string().min(1).max(32_767) }), run: (args, context) => sendToHost(context, { type: "readVaultImportFile", ...args }, TIMEOUT_MS) },
  "vaultImport.start": {
    args: z.object({
      settings: z.object({ subject: VaultSubjectSchema, approval: VaultApprovalSchema, notifySeconds: Seconds.optional(), askTimeoutSeconds: Seconds.optional() }).optional(),
      trashesFile: z.boolean().optional(),
    }),
    run: (args, context) => sendToHost(context, { type: "startVaultImport", ...args }, TIMEOUT_MS),
  },
  "vaultImport.reset": { args: Nothing, run: (_args, context) => sendToHost(context, { type: "resetVaultImport" }, TIMEOUT_MS) },
  "vaultImport.close": {
    args: Nothing,
    run: async (_args, context) => {
      await sendToHost(context, { type: "closeVaultImport" }, TIMEOUT_MS);
      // The Host shows nothing more of an import that was closed.
      context.hubRecords.vault.importClosed();
      return null;
    },
  },
};

/** The Host makes the item turned off, has the value kept, and only then turns it on; when nobody kept the value it takes the item back. */
async function create({ item, value }: CommandArgs<"vaultItems.create">, context: CommandContext): Promise<CommandValue<"vaultItems.create">> {
  // A token is pasted, so stray space and line breaks around it are dropped; a password is kept as typed.
  const kept = item.kind === "login" ? value : value.trim();
  if (kept === "") throw new CommandRefusal("emptyValue", "There is no value to keep.");
  const id = randomUUID();
  await context.host.send({ type: "createVaultItemWithValue", item: { ...item, id }, value: kept }, { timeoutMs: VALUE_TIMEOUT_MS });
  return { id };
}

async function runBatch(context: CommandContext, command: HostCommand & { itemIds: string[] }, answer: "updated" | "removed"): Promise<number | undefined> {
  try {
    const ids = (await context.host.request(command, { timeoutMs: TIMEOUT_MS }) as VaultResult)[answer];
    if (ids) return new Set(ids).size;
    context.log("vault batch answered without its items", { type: command.type });
  } catch (error) {
    context.log("vault batch failed", { type: command.type, count: command.itemIds.length, error: errorMessage(error) });
  }
  return undefined;
}

async function updateMany({ itemIds, patch }: CommandArgs<"vaultItems.updateMany">, context: CommandContext): Promise<CommandValue<"vaultItems.updateMany">> {
  let done = 0;
  for (let start = 0; start < itemIds.length; start += VAULT_LIMITS.itemsBatchMax) {
    const updated = await runBatch(context, { type: "updateVaultItems", itemIds: itemIds.slice(start, start + VAULT_LIMITS.itemsBatchMax), patch }, "updated");
    if (updated === undefined) return { done, failed: itemIds.length - start };
    done += updated;
  }
  return { done, failed: 0 };
}

async function removeDisabled({ source }: CommandArgs<"vaultItems.removeDisabled">, context: CommandContext): Promise<CommandValue<"vaultItems.removeDisabled">> {
  const attempted = new Set<string>();
  // Read again for every batch: one that was turned on meanwhile stays.
  const left = (): string[] => context.hubRecords.vault.state().items
    .filter((item) => !item.enabled && item.source?.kind === source.kind && item.source.label === source.label && !attempted.has(item.id)).map(({ id }) => id);
  let done = 0;
  for (let batch = left().slice(0, VAULT_LIMITS.itemsBatchMax); batch.length > 0; batch = left().slice(0, VAULT_LIMITS.itemsBatchMax)) {
    const waiting = left().length;
    for (const id of batch) attempted.add(id);
    const removed = await runBatch(context, { type: "removeVaultItems", itemIds: batch }, "removed");
    if (removed === undefined) return { done, failed: waiting };
    done += removed;
  }
  return { done, failed: 0 };
}
