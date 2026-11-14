import type { Command } from "commander";
import type { z } from "zod";
import { VAULT_LIMITS, vaultNameKey, type VaultItem, type VaultItemsPatch } from "../domain/vault.js";
import { VaultCommandResultEventSchema } from "../host/vault-protocol.js";

/** `picky vault-*`: the input mistakes the CLI reports with exit code 64 before anything is sent. */
export class VaultCliInputError extends Error {}

export interface VaultSetOptions {
  on?: boolean;
  off?: boolean;
  for?: string;
  before?: string;
  seconds?: string;
  denyAfter?: string;
}

const SUBJECTS: Record<string, VaultItem["subject"]> = { main: "main", picky: "main", pickle: "pickle", pickles: "pickle", both: "both" };

function wholeNumber(text: string, option: string, range: { min: number; max: number }, unit: string): number {
  const value = /^\d+$/.test(text.trim()) ? Number(text.trim()) : Number.NaN;
  if (!Number.isInteger(value) || value < range.min || value > range.max) {
    throw new VaultCliInputError(`${option} takes ${range.min} to ${range.max} ${unit}`);
  }
  return value;
}

/** `30`, `30s`, `1m`, `5m` as seconds. */
function seconds(text: string, option: string, range: { min: number; max: number }): number {
  const match = /^(\d+)\s*(s|m)?$/i.exec(text.trim());
  const value = match ? Number(match[1]) * (match[2]?.toLowerCase() === "m" ? 60 : 1) : Number.NaN;
  if (!Number.isInteger(value) || value < range.min || value > range.max) {
    throw new VaultCliInputError(`${option} takes ${range.min} to ${range.max} seconds, such as 30, 30s, or 5m`);
  }
  return value;
}

/** What `--before`, `--seconds`, and `--deny-after` set: the approval and the number that belongs to it. */
function approvalPatch(options: VaultSetOptions): VaultItemsPatch {
  const before = options.before?.trim().toLowerCase();
  if (before !== undefined && before !== "direct" && before !== "notify" && before !== "ask") {
    throw new VaultCliInputError("--before takes direct, notify, or ask");
  }
  if (options.seconds !== undefined && before !== "notify") throw new VaultCliInputError("--seconds goes with --before notify");
  if (options.denyAfter !== undefined && before !== "ask") throw new VaultCliInputError("--deny-after goes with --before ask");
  switch (before) {
    case undefined: return {};
    case "direct": return { approval: "direct" };
    case "notify":
      return { approval: "notify", ...(options.seconds !== undefined ? { notifySeconds: wholeNumber(options.seconds, "--seconds", VAULT_LIMITS.notifySeconds, "seconds") } : {}) };
    case "ask":
      return { approval: "ask", askTimeoutSeconds: options.denyAfter !== undefined ? seconds(options.denyAfter, "--deny-after", VAULT_LIMITS.askTimeoutSeconds) : null };
  }
}

/**
 * The one change `picky vault-set` sends for every item it names (docs/vault-implementation.md 13): only what the options name.
 * `--before ask` without `--deny-after` waits for the answer without a limit and removes a limit the item had, as "Ask before use"
 * does on the Vault page; `--before notify` without `--seconds` keeps each item's own number.
 */
export function buildVaultSetPatch(options: VaultSetOptions): VaultItemsPatch {
  if (options.on && options.off) throw new VaultCliInputError("Pass --on or --off, not both");
  const patch: VaultItemsPatch = { ...approvalPatch(options) };
  if (options.on) patch.enabled = true;
  if (options.off) patch.enabled = false;
  if (options.for !== undefined) {
    const subject = SUBJECTS[options.for.trim().toLowerCase()];
    if (!subject) throw new VaultCliInputError("--for takes main, pickle, or both");
    patch.subject = subject;
  }
  if (Object.keys(patch).length === 0) throw new VaultCliInputError("Pass what to change: --on, --off, --for, or --before");
  return patch;
}

/**
 * The items the arguments name, each once, in the order named. An argument is an item's id or its name; names are compared as the
 * Host keeps them unique (case and surrounding spaces do not matter). What names nothing is returned as `unknown`.
 */
export function resolveVaultItems(items: readonly VaultItem[], references: readonly string[]): { found: VaultItem[]; unknown: string[] } {
  const byId = new Map(items.map((item) => [item.id, item]));
  const byName = new Map(items.map((item) => [vaultNameKey(item.name), item]));
  const found: VaultItem[] = [];
  const unknown: string[] = [];
  const seen = new Set<string>();
  for (const reference of references) {
    const item = byId.get(reference.trim()) ?? byName.get(vaultNameKey(reference));
    if (!item) {
      unknown.push(reference);
    } else if (!seen.has(item.id)) {
      seen.add(item.id);
      found.push(item);
    }
  }
  return { found, unknown };
}

/**
 * What `picky vault-remove` refuses with until `--yes` is passed: the items it would remove, by name, and what removing does. The
 * names are there so the caller (often an agent) can show the user exactly what goes before confirming.
 */
export function vaultRemoveConfirmation(items: readonly VaultItem[]): string {
  const names = items.map((item) => item.name).join(", ");
  return `This removes ${items.length} Vault item${items.length === 1 ? "" : "s"} with ${items.length === 1 ? "its" : "their"} stored value${items.length === 1 ? "" : "s"} and cannot be undone: ${names}. Run it again with --yes only if the user asked for it`;
}

/** The items `picky vault-list` prints: on, off, or all, narrowed by a search of the name, the sites, and a login's user name. */
export function filterVaultItems(items: readonly VaultItem[], options: { on?: boolean; off?: boolean; search?: string }): VaultItem[] {
  if (options.on && options.off) throw new VaultCliInputError("Pass --on or --off, not both");
  const needle = options.search?.trim().toLowerCase() ?? "";
  return items.filter((item) => {
    if (options.on && !item.enabled) return false;
    if (options.off && item.enabled) return false;
    if (!needle) return true;
    const username = item.kind === "login" ? item.target.username : "";
    return item.name.toLowerCase().includes(needle) || item.target.hosts.some((host) => host.includes(needle)) || username.toLowerCase().includes(needle);
  });
}

function approvalText(settings: { approval: VaultItem["approval"]; notifySeconds: number; askTimeoutSeconds?: number | undefined }): string {
  if (settings.approval === "direct") return "direct";
  if (settings.approval === "notify") return `notify ${settings.notifySeconds}s`;
  return settings.askTimeoutSeconds !== undefined ? `ask, deny after ${settings.askTimeoutSeconds}s` : "ask";
}

/** One line of the list: the name, on or off, where it goes, who may use it, what happens before a use, and the id. */
export function describeVaultItem(item: VaultItem): string {
  const where = item.kind === "login" && item.target.username ? `${item.target.hosts.join(",")} (${item.target.username})` : item.target.hosts.join(",");
  const otp = item.kind === "login" && item.otp ? `  otp: ${approvalText(item.otp)}` : "";
  return `${item.name}  ${item.enabled ? "on" : "off"}  ${item.kind}  ${where}  for: ${item.subject}  before: ${approvalText(item)}${otp}  (${item.id})`;
}

type VaultCommandResult = z.infer<typeof VaultCommandResultEventSchema>;

/** The Host answers Vault commands itself, so the answer is a Host event, read through the Host's schema. */
function matchVaultCommandResult(event: unknown, commandId: string): VaultCommandResult | null {
  const parsed = VaultCommandResultEventSchema.safeParse(event);
  return parsed.success && parsed.data.commandId === commandId ? parsed.data : null;
}

export interface VaultCliDeps {
  /** Sends one command through the Host's session endpoint and resolves with the event `matchEvent` accepts. */
  send<T>(command: { type: string; [key: string]: unknown }, matchEvent: (event: unknown, commandId: string) => T | null): Promise<T>;
  run(action: () => Promise<void>): Promise<void>;
  fail(message: string, code: number): never;
}

/**
 * `picky vault-*` (docs/vault-implementation.md 13): reads the Vault's list, changes the settings every item has, and removes items.
 * The Host answers from `picky.db`. No command reads, prints, or takes a credential's value: values stay in the app's Keychain, and
 * the app deletes the values of removed items when its list loses them.
 */
export function registerVaultCommands(program: Command, deps: VaultCliDeps): void {
  const send = (command: { type: string; [key: string]: unknown }): Promise<VaultCommandResult> => deps.send(command, matchVaultCommandResult);
  const input = <T>(read: () => T): T => {
    try {
      return read();
    } catch (error) {
      if (error instanceof VaultCliInputError) deps.fail(error.message, 64);
      throw error;
    }
  };
  const listItems = async (): Promise<VaultItem[]> => (await send({ type: "listVaultItems" })).items ?? [];
  const print = (json: boolean | undefined, value: object, text: string): void => {
    process.stdout.write(json ? `${JSON.stringify({ schemaVersion: 1, ...value }, null, 2)}\n` : `${text}\n`);
  };

  program
    .command("vault-list")
    .description("List the credentials kept in Picky's Vault with their settings: on or off, who may use each, and what happens before a use. Values are never shown.")
    .option("--on", "Only items agents may use")
    .option("--off", "Only items that are turned off")
    .option("--search <text>", "Only items whose name, site, or user name contains the text")
    .option("--json", "Emit { schemaVersion: 1, items } to stdout")
    .addHelpText("after", `
Each line: name, on|off, kind, sites (user name), for: main|pickle|both,
before: direct | notify <seconds>s | ask[, deny after <seconds>s], and the id.
A login with a one-time code also shows otp: with that code's own setting.
`)
    .action(async (options: { on?: boolean; off?: boolean; search?: string; json?: boolean }) => {
      await deps.run(async () => {
        input(() => filterVaultItems([], options));
        const listed = filterVaultItems(await listItems(), options);
        print(options.json, { items: listed }, listed.length === 0 ? "(no Vault items)" : listed.map(describeVaultItem).join("\n"));
      });
    });

  program
    .command("vault-set <item...>")
    .description("Change the settings of Vault items: turn them on or off, choose who may use them, and what happens before a use. <item> is a name or an id from vault-list.")
    .option("--on", "Let agents use the items")
    .option("--off", "Stop agents from using the items")
    .option("--for <who>", "Who may use them: main (the main agent), pickle, or both")
    .option("--before <mode>", "Before a use: direct (use without asking), notify (tell the user, then use), or ask (wait for the user's answer)")
    .option("--seconds <n>", `With --before notify: how long the notice waits, ${VAULT_LIMITS.notifySeconds.min} to ${VAULT_LIMITS.notifySeconds.max} seconds`)
    .option("--deny-after <duration>", `With --before ask: deny when no answer comes in time, ${VAULT_LIMITS.askTimeoutSeconds.min}s to ${VAULT_LIMITS.askTimeoutSeconds.max}s, such as 30s or 5m`)
    .option("--json", "Emit { schemaVersion: 1, updated, items } to stdout")
    .addHelpText("after", `
Only what you name changes; every other setting of each item stays.
--before ask without --deny-after waits without a limit and removes a limit
the item had. --before notify without --seconds keeps each item's own number.
A login's one-time code keeps its own setting. Adding items, their values,
and one-time codes are on the Vault page of Picky's Hub.

Examples:
  $ picky vault-set GitHub "Linear API" --off
  $ picky vault-set GitHub --on --for main --before notify --seconds 10
  $ picky vault-set "AWS Console" --before ask --deny-after 30s
`)
    .action(async (references: string[], options: VaultSetOptions & { json?: boolean }) => {
      await deps.run(async () => {
        const patch = input(() => buildVaultSetPatch(options));
        const { found, unknown } = resolveVaultItems(await listItems(), references);
        if (unknown.length > 0) deps.fail(`No Vault item named: ${unknown.join(", ")}. Run picky vault-list for the names. Nothing was changed.`, 1);
        const updated: string[] = [];
        for (let start = 0; start < found.length; start += VAULT_LIMITS.itemsBatchMax) {
          const itemIds = found.slice(start, start + VAULT_LIMITS.itemsBatchMax).map((item) => item.id);
          updated.push(...((await send({ type: "updateVaultItems", itemIds, patch })).updated ?? []));
        }
        const now = new Map((await listItems()).map((item) => [item.id, item]));
        const items = updated.flatMap((id) => now.get(id) ?? []);
        const missing = found.length - updated.length;
        const lines = [`Changed ${updated.length} Vault item${updated.length === 1 ? "" : "s"}`, ...items.map(describeVaultItem)];
        if (missing > 0) lines.push(`${missing} item${missing === 1 ? " was" : "s were"} removed meanwhile and not changed`);
        print(options.json, { updated, items }, lines.join("\n"));
      });
    });

  program
    .command("vault-remove <item...>")
    .description("Remove Vault items for good, with their stored values and one-time codes. <item> is a name or an id from vault-list. Cannot be undone.")
    .option("--yes", "Confirm. Use only when the user asked to remove these items")
    .option("--json", "Emit { schemaVersion: 1, removed, items } to stdout")
    .addHelpText("after", `
Without --yes nothing is removed: the command names what it would remove.
Picky.app deletes the stored values from this Mac's Keychain, at once while
it runs and otherwise the next time it starts. Passwords saved in Chrome, or
in a file they were imported from, are not touched. To stop agents from using
an item without removing it, use picky vault-set <item> --off.

Examples:
  $ picky vault-remove "Old API token"
  $ picky vault-remove "Old API token" shop.example.net --yes
`)
    .action(async (references: string[], options: { yes?: boolean; json?: boolean }) => {
      await deps.run(async () => {
        const { found, unknown } = resolveVaultItems(await listItems(), references);
        if (unknown.length > 0) deps.fail(`No Vault item named: ${unknown.join(", ")}. Run picky vault-list for the names. Nothing was removed.`, 1);
        if (!options.yes) deps.fail(vaultRemoveConfirmation(found), 64);
        const removed: string[] = [];
        for (let start = 0; start < found.length; start += VAULT_LIMITS.itemsBatchMax) {
          const itemIds = found.slice(start, start + VAULT_LIMITS.itemsBatchMax).map((item) => item.id);
          removed.push(...((await send({ type: "removeVaultItems", itemIds })).removed ?? []));
        }
        const gone = new Set(removed);
        const items = found.filter((item) => gone.has(item.id));
        const lines = [`Removed ${items.length} Vault item${items.length === 1 ? "" : "s"}`, ...items.map((item) => `${item.name}  (${item.id})`)];
        if (items.length < found.length) lines.push(`${found.length - items.length} had already been removed`);
        print(options.json, { removed, items }, lines.join("\n"));
      });
    });
}
