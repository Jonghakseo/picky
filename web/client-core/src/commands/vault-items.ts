/** The Vault page's commands: the batches and limits of `PickyVaultStore`. The Host checks every item and patch itself. */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { VAULT_LIMITS, VaultApprovalSchema, VaultSecretSchema, VaultSourceSchema, VaultSubjectSchema, type VaultItem, type VaultUse } from "@src/domain/vault";
import type { VaultHostValuesErrorCode } from "@src/host/vault-host-values-protocol";
import { parseVaultTotp, type VaultTotpProblem } from "@src/host/vault-totp";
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
/** The Host's limit. */
const OtpText = z.string().min(1).max(4_000);
const OTP_PROBLEMS: Record<VaultTotpProblem, VaultHostValuesErrorCode> = {
  notAKey: "vaultOtpNotAKey", notTimeBased: "vaultOtpNotTimeBased", migrationExport: "vaultOtpMigrationExport", unsupported: "vaultOtpUnsupported", invalidSecret: "vaultOtpInvalidSecret",
};
const Seconds = z.number().int().positive();

interface VaultResult extends HostFrame {
  updated?: string[];
  removed?: string[];
}

type VaultCommand = Extract<CommandName, `vaultItems.${string}` | `vaultImport.${string}`>;
type HandOver = "vaultItems.handOverOtp";

const ROWS: Rows<Exclude<VaultCommand, HandOver>> = {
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

  "vaultItems.replaceValue": {
    args: z.object({ itemId: Id, value: z.string() }),
    run: ({ itemId, value }, context) => {
      if (value.trim() === "" && (value === "" || itemOf(context, itemId)?.kind === "token")) throw new CommandRefusal("emptyValue", "There is no value to keep.");
      return sendToHost(context, { type: "replaceVaultItemValue", itemId, value }, VALUE_TIMEOUT_MS);
    },
  },
  "vaultItems.checkValues": { args: Nothing, run: (_args, context) => sendToHost(context, { type: "getVaultValuePresence" }, TIMEOUT_MS) },
  "vaultItems.showValue": {
    args: z.object({ itemId: Id }),
    run: async ({ itemId }, context) => {
      const value = await reveal(context, itemId, "show");
      return value === undefined ? {} : { value };
    },
  },
  "vaultItems.copyValue": {
    args: z.object({ itemId: Id }),
    run: async ({ itemId }, context) => {
      const value = await reveal(context, itemId, "copy");
      if (value !== undefined) await context.shell!.copySecret!(value);
      return { isCopied: value !== undefined };
    },
  },
  "vaultItems.readOtpKey": {
    args: z.object({ key: OtpText }),
    run: async ({ key }) => {
      const read = parseVaultTotp(key);
      if (typeof read === "string") throw new CommandRefusal(OTP_PROBLEMS[read], "No one-time codes can be made from this.");
      const { issuer, account, digits, period } = read;
      return { digits, period, ...(issuer === undefined ? {} : { issuer }), ...(account === undefined ? {} : { account }) };
    },
  },
  "vaultItems.registerOtp": { args: z.object({ itemId: Id, key: OtpText }), run: (args, context) => sendToHost(context, { type: "registerVaultOtp", ...args }, VALUE_TIMEOUT_MS) },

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

export function vaultItemsRows(agents: Agents): Rows<VaultCommand> {
  return { ...ROWS, "vaultItems.handOverOtp": { args: z.object({ itemId: Id }), run: (args, context, signal) => handOver(args, context, signal, agents) } };
}

const itemOf = (context: CommandContext, itemId: string): VaultItem | undefined => context.hubRecords.vault.state().items.find(({ id }) => id === itemId);

/**
 * The one way a value leaves the Host. The check is the system's, made for this request; what this returns goes to whoever asked and is
 * kept nowhere. The Host asks for the shell's word, and `false` never gets that far.
 */
async function reveal({ host, shell, hubRecords }: CommandContext, itemId: string, purpose: "show" | "copy"): Promise<string | undefined> {
  const item = hubRecords.vault.state().items.find(({ id }) => id === itemId);
  if (!item) throw new CommandRefusal("vaultNotFound", "There is no such item.");
  const isVerified = await shell?.verifyUser?.({ purpose, itemName: item.name }).catch(() => false) ?? false;
  if (!isVerified) throw new CommandRefusal("userNotVerified", "The system did not verify the user.");
  const { value } = await host.request({ type: "revealVaultItemValue", itemId, purpose, isUserVerified: true }, { timeoutMs: VALUE_TIMEOUT_MS }) as HostFrame & { value?: string };
  return value;
}

/** What `commands.ts` does for every page. */
export interface Agents {
  sendMain(message: { text: string }, context: CommandContext, shownAs: string): Promise<unknown>;
  createPickle(pickle: { text: string }, context: CommandContext): Promise<CommandValue<"pickle.create">>;
}

/** The catalog's `vault.otp.delegate.bubble`: the agent gets a long English text, the conversation shows this line. */
const HANDED_OVER = { en: "Hand over OTP setup for \u201c%@\u201d", ko: "\u2018%@\u2019 OTP \ub4f1\ub85d \ub9e1\uae30\uae30" } as const;
const SHOWN_CHARS = 200;

async function handOver({ itemId }: CommandArgs<HandOver>, context: CommandContext, signal: AbortSignal, { sendMain, createPickle }: Agents): Promise<CommandValue<HandOver>> {
  const item = itemOf(context, itemId);
  if (!item) throw new CommandRefusal("vaultNotFound", "There is no such item.");
  const { language } = context.settings;
  const { text } = await ask(context, { type: "getVaultOtpHandover", itemId, language }, { signal, reply: "vaultHostValuesResult", timeoutMs: TIMEOUT_MS }) as HostFrame & { text: string };
  if (item.subject !== "pickle") {
    await sendMain({ text }, context, [...HANDED_OVER[language].replace("%@", () => item.name)].slice(0, SHOWN_CHARS).join(""));
    return { kind: "main" };
  }
  const { sessionId, firstMessage } = await createPickle({ text }, context);
  if (typeof firstMessage === "object") throw new CommandRefusal(firstMessage.code, firstMessage.message);
  return { kind: "pickle", sessionId };
}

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
