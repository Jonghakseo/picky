import { randomUUID } from "node:crypto";
import type { Command } from "commander";
import type { z } from "zod";
import { VAULT_LIMITS, VaultItemDraftSchema, VaultItemsPatchSchema, vaultNameKey, type VaultItem, type VaultItemsPatch } from "../domain/vault.js";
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
  /** When to use the item, for agents to read. Empty removes it. */
  note?: string;
  /** `vault-set`: the item's new hosts, replacing what it had. `vault-add`: the new item's hosts. */
  host?: string[];
  /** `vault-set` only: hosts added to, or removed from, what each item has. */
  addHost?: string[];
  removeHost?: string[];
  /** `vault-set` only: a token tied to no destination (any host, and commands). */
  anyHost?: boolean;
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
function approvalPatch(options: VaultSetOptions): Pick<VaultItemsPatch, "approval" | "notifySeconds" | "askTimeoutSeconds"> {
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

const HOST_FLAGS: Record<string, string> = { hosts: "--host", addHosts: "--add-host", removeHosts: "--remove-host" };

function trimmedHosts(values: readonly string[] | undefined): string[] | undefined {
  return values?.map((host) => host.trim()).filter((host) => host.length > 0);
}

/** What `--host`, `--add-host`, `--remove-host`, and `--any-host` set (13): a new list, or what to take out and put in. */
function hostsPatch(options: VaultSetOptions): Pick<VaultItemsPatch, "hosts" | "addHosts" | "removeHosts"> {
  const replace = trimmedHosts(options.host);
  const add = trimmedHosts(options.addHost);
  const remove = trimmedHosts(options.removeHost);
  const replacing = [replace !== undefined && "--host", options.anyHost && "--any-host"].filter(Boolean);
  if (replacing.length > 1) throw new VaultCliInputError("Pass --host or --any-host, not both");
  if (replacing.length === 1 && (add !== undefined || remove !== undefined)) {
    throw new VaultCliInputError(`${replacing[0]} replaces the hosts: pass it without --add-host or --remove-host`);
  }
  if (replace !== undefined && replace.length === 0) throw new VaultCliInputError("--host takes the hosts to keep; for a token tied to no destination, pass --any-host");
  if (add !== undefined && add.length === 0) throw new VaultCliInputError("--add-host takes at least one host");
  if (remove !== undefined && remove.length === 0) throw new VaultCliInputError("--remove-host takes at least one host");
  return {
    ...(options.anyHost ? { hosts: [] } : {}),
    ...(replace !== undefined ? { hosts: replace } : {}),
    ...(add !== undefined ? { addHosts: add } : {}),
    ...(remove !== undefined ? { removeHosts: remove } : {}),
  };
}

/** The Host's refusal of a patch in the words of the options: a host names its option and itself. */
function patchInputError(patch: VaultItemsPatch, issue: { path: PropertyKey[]; message: string } | undefined): VaultCliInputError {
  const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
  const flag = field !== undefined ? HOST_FLAGS[field] : undefined;
  const index = issue?.path[1];
  if (flag !== undefined && typeof index === "number") {
    const host = (patch[field as "hosts" | "addHosts" | "removeHosts"] ?? [])[index];
    return new VaultCliInputError(`${flag}: ${String(host)} is not a plain host name, such as api.example.com`);
  }
  if (flag !== undefined) return new VaultCliInputError(`${flag} takes at most ${VAULT_LIMITS.hostsMax} hosts`);
  return new VaultCliInputError(issue?.message ?? "That change is not valid");
}

/**
 * The one change `picky vault-set` sends for every item it names (docs/vault-implementation.md 13): only what the options name.
 * `--before ask` without `--deny-after` waits for the answer without a limit and removes a limit the item had, as "Ask before use"
 * does on the Vault page; `--before notify` without `--seconds` keeps each item's own number. `--note ""` removes the note.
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
  if (options.note !== undefined) patch.note = options.note;
  Object.assign(patch, hostsPatch(options));
  if (Object.keys(patch).length === 0) throw new VaultCliInputError("Pass what to change: --on, --off, --for, --before, --note, or the hosts (--host, --add-host, --remove-host, --any-host)");
  // The Host's own check, here, so a note that is too long or a host that is not one is reported before anything is sent.
  const checked = VaultItemsPatchSchema.safeParse(patch);
  if (!checked.success) throw patchInputError(patch, checked.error.issues[0]);
  return patch;
}

export interface VaultAddOptions extends VaultSetOptions {
  kind?: string;
  host?: string[];
  username?: string;
  header?: string;
  prefix?: string;
  method?: string[];
  path?: string[];
}

/** What `picky vault-add` sends as the item, before the Host fills in its defaults. */
export type VaultAddDraft = z.input<typeof VaultItemDraftSchema>;

type VaultAddKind = "login" | "token";

function addKind(options: VaultAddOptions): VaultAddKind {
  const kind = options.kind?.trim().toLowerCase();
  if (kind !== "login" && kind !== "token") throw new VaultCliInputError("--kind takes login (a site's user name and password) or token (an API token)");
  return kind;
}

/** Where the item goes: a login's sites and user name, or a token's hosts and how it is attached. An option of the other kind is a mistake. */
function addTarget(kind: VaultAddKind, options: VaultAddOptions): VaultAddDraft["target"] {
  const hosts = (options.host ?? []).map((host) => host.trim()).filter((host) => host.length > 0);
  if (kind === "login") {
    if (hosts.length === 0) throw new VaultCliInputError("Pass the login's site with --host, such as --host github.com");
    const forToken = ([["--header", options.header], ["--prefix", options.prefix], ["--method", options.method], ["--path", options.path]] as const).filter(([, value]) => value !== undefined).map(([flag]) => flag);
    if (forToken.length > 0) throw new VaultCliInputError(`${forToken.join(", ")} ${forToken.length === 1 ? "goes" : "go"} with --kind token`);
    return { hosts, username: options.username ?? "" };
  }
  if (options.username !== undefined) throw new VaultCliInputError("--username goes with --kind login");
  return {
    hosts,
    ...(options.header !== undefined ? { header: options.header } : {}),
    ...(options.prefix !== undefined ? { prefix: options.prefix } : {}),
    ...(options.method?.length ? { methods: options.method.map((method) => method.trim().toUpperCase()) as never } : {}),
    ...(options.path?.length ? { pathPrefixes: options.path } : {}),
  };
}

/** The settings a new item starts with, where the options name them. */
function addSettings(options: VaultAddOptions): Pick<VaultAddDraft, "enabled" | "subject" | "approval" | "notifySeconds" | "askTimeoutSeconds" | "note"> {
  if (options.on) throw new VaultCliInputError("A new item is on unless you pass --off");
  const { askTimeoutSeconds, ...approval } = approvalPatch(options);
  const note = options.note?.trim();
  const subject = options.for !== undefined ? SUBJECTS[options.for.trim().toLowerCase()] : undefined;
  if (options.for !== undefined && !subject) throw new VaultCliInputError("--for takes main, pickle, or both");
  return {
    ...(options.off ? { enabled: false } : {}),
    ...(subject ? { subject } : {}),
    ...approval,
    // A draft has no "remove the limit": a new item has none.
    ...(typeof askTimeoutSeconds === "number" ? { askTimeoutSeconds } : {}),
    ...(note ? { note } : {}),
  };
}

/**
 * The item `picky vault-add` creates (docs/vault-implementation.md 13.3): a web login (its sites and user name) or an API token (where
 * it goes, if it is tied to a destination at all, and how it is attached), with the settings the options name. What is not named is the Host's default: on, usable by both,
 * "notify, use after 5 seconds". Checked here with the Host's own schema, so a wrong site or name is reported before the value is
 * read or sent anywhere.
 */
export function buildVaultAddDraft(name: string, options: VaultAddOptions, id: string): VaultAddDraft {
  const kind = addKind(options);
  const draft = { id, name, kind, target: addTarget(kind, options), ...addSettings(options) } as VaultAddDraft;
  const checked = VaultItemDraftSchema.safeParse(draft);
  if (!checked.success) {
    const issue = checked.error.issues[0];
    throw new VaultCliInputError(`The item is not valid (${issue?.path.join(".") || "item"}): ${issue?.message ?? "invalid"}`);
  }
  return draft;
}

/**
 * The value as it is kept, from what standard input gave. A token is pasted, so space and line breaks around it are dropped; a
 * password is kept as typed, less the one line break a pipe or the Return key adds, because a space at its end may be part of it.
 * The message of a refusal never repeats the input.
 */
export function vaultValueFromInput(kind: "login" | "token", input: string): string {
  const value = kind === "token" ? input.trim() : input.replace(/\r?\n$/, "");
  const what = kind === "token" ? "token" : "password";
  if (value.length === 0) throw new VaultCliInputError(`No ${what} on standard input. Pipe it in, such as pbpaste | picky vault-add ..., or run the command in a terminal to type it`);
  if (value.length > VAULT_LIMITS.valueMax) throw new VaultCliInputError(`The ${what} is longer than ${VAULT_LIMITS.valueMax} characters`);
  return value;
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
    return item.name.toLowerCase().includes(needle) || item.target.hosts.some((host) => host.includes(needle)) || username.toLowerCase().includes(needle)
      || (item.note ?? "").toLowerCase().includes(needle);
  });
}

function approvalText(settings: { approval: VaultItem["approval"]; notifySeconds: number; askTimeoutSeconds?: number | undefined }): string {
  if (settings.approval === "direct") return "direct";
  if (settings.approval === "notify") return `notify ${settings.notifySeconds}s`;
  return settings.askTimeoutSeconds !== undefined ? `ask, deny after ${settings.askTimeoutSeconds}s` : "ask";
}

/** One line of the list: the name, on or off, where it goes, who may use it, what happens before a use, the id, and the note on when to use it. */
export function describeVaultItem(item: VaultItem): string {
  // A token with no hosts is tied to no destination: any host in a request, and commands (docs/vault-implementation.md 14).
  const hosts = item.target.hosts.length > 0 ? item.target.hosts.join(",") : "any host or command";
  const where = item.kind === "login" && item.target.username ? `${hosts} (${item.target.username})` : hosts;
  const otp = item.kind === "login" && item.otp ? `  otp: ${approvalText(item.otp)}` : "";
  const note = item.note ? `  note: ${item.note.replace(/\s+/gu, " ")}` : "";
  return `${item.name}  ${item.enabled ? "on" : "off"}  ${item.kind}  ${where}  for: ${item.subject}  before: ${approvalText(item)}${otp}  (${item.id})${note}`;
}

type VaultCommandResult = z.infer<typeof VaultCommandResultEventSchema>;

/** The Host answers Vault commands itself, so the answer is a Host event, read through the Host's schema. */
function matchVaultCommandResult(event: unknown, commandId: string): VaultCommandResult | null {
  const parsed = VaultCommandResultEventSchema.safeParse(event);
  return parsed.success && parsed.data.commandId === commandId ? parsed.data : null;
}

/**
 * Reads a value from the terminal without showing it: the keys are not echoed, Return ends it, Backspace takes one character back,
 * and Ctrl-C gives up. The prompt goes to standard error, so a redirected standard output stays clean.
 */
function promptHidden(label: string): Promise<string> {
  const { stdin } = process;
  process.stderr.write(label);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    const typed: string[] = [];
    const end = (settle: () => void): void => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write("\n");
      settle();
    };
    const onData = (chunk: string): void => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n" || char === "\u0004") return end(() => resolve(typed.join("")));
        if (char === "\u0003") return end(() => reject(new VaultCliInputError("Cancelled")));
        if (char === "\u007f" || char === "\b") typed.pop();
        else typed.push(char);
      }
    };
    stdin.on("data", onData);
  });
}

/** Everything standard input holds: what a pipe or a redirect gave. */
async function readPipedInput(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  return Buffer.concat(chunks).toString("utf8");
}

export interface VaultCliDeps {
  /** Sends one command through the Host's session endpoint and resolves with the event `matchEvent` accepts. */
  send<T>(command: { type: string; [key: string]: unknown }, matchEvent: (event: unknown, commandId: string) => T | null): Promise<T>;
  run(action: () => Promise<void>): Promise<void>;
  fail(message: string, code: number): never;
}

/** What each `picky vault-*` command needs: the connection, the checked reading of options, and the printing. */
interface VaultCommandContext {
  deps: VaultCliDeps;
  send(command: { type: string; [key: string]: unknown }): Promise<VaultCommandResult>;
  /** Runs `read` and ends the command with exit code 64 on an input mistake. */
  input<T>(read: () => T): T;
  listItems(): Promise<VaultItem[]>;
  print(json: boolean | undefined, value: object, text: string): void;
}

function registerList(program: Command, { deps, input, listItems, print }: VaultCommandContext): void {
  program
    .command("vault-list")
    .description("List the credentials kept in Picky's Vault with their settings: on or off, who may use each, and what happens before a use. Values are never shown.")
    .option("--on", "Only items agents may use")
    .option("--off", "Only items that are turned off")
    .option("--search <text>", "Only items whose name, site, user name, or note contains the text")
    .option("--json", "Emit { schemaVersion: 1, items } to stdout")
    .addHelpText("after", `
Each line: name, on|off, kind, sites (user name), for: main|pickle|both,
before: direct | notify <seconds>s | ask[, deny after <seconds>s], and the id.
A login with a one-time code also shows otp: with that code's own setting.
An item with a note on when to use it ends with note: and the text.
`)
    .action(async (options: { on?: boolean; off?: boolean; search?: string; json?: boolean }) => {
      await deps.run(async () => {
        input(() => filterVaultItems([], options));
        const listed = filterVaultItems(await listItems(), options);
        print(options.json, { items: listed }, listed.length === 0 ? "(no Vault items)" : listed.map(describeVaultItem).join("\n"));
      });
    });
}

function registerSet(program: Command, { deps, send, input, listItems, print }: VaultCommandContext): void {
  program
    .command("vault-set <item...>")
    .description("Change the settings of Vault items: turn them on or off, choose who may use them, what happens before a use, where they may be used (hosts or sites), and the note on when to use one. <item> is a name or an id from vault-list.")
    .option("--on", "Let agents use the items")
    .option("--off", "Stop agents from using the items")
    .option("--for <who>", "Who may use them: main (the main agent), pickle, or both")
    .option("--before <mode>", "Before a use: direct (use without asking), notify (tell the user, then use), or ask (wait for the user's answer)")
    .option("--seconds <n>", `With --before notify: how long the notice waits, ${VAULT_LIMITS.notifySeconds.min} to ${VAULT_LIMITS.notifySeconds.max} seconds`)
    .option("--deny-after <duration>", `With --before ask: deny when no answer comes in time, ${VAULT_LIMITS.askTimeoutSeconds.min}s to ${VAULT_LIMITS.askTimeoutSeconds.max}s, such as 30s or 5m`)
    .option("--note <text>", `For one item: when to use it, up to ${VAULT_LIMITS.noteMax} characters. Agents read it at every turn. Pass "" to remove it`)
    .option("--host <host...>", "Replace the hosts a token may be sent to, or a login's sites, with these")
    .option("--add-host <host...>", "Add these hosts (a login's sites) to what each item has")
    .option("--remove-host <host...>", "Remove these hosts (a login's sites) from what each item has")
    .option("--any-host", "Tokens only: tie them to no destination, so Picky does not limit where they go and they can be used in commands")
    .option("--json", "Emit { schemaVersion: 1, updated, items } to stdout")
    .addHelpText("after", `
Only what you name changes; every other setting of each item stays.
--before ask without --deny-after waits without a limit and removes a limit
the item had. --before notify without --seconds keeps each item's own number.
A login's one-time code keeps its own setting. Changing an item's value or
name, and one-time codes, are on the Vault page of Picky's Hub.
A note says what one item is for, so --note takes one item. It is not a
secret: never put a token or a password in it.

The hosts: --host replaces the list; --remove-host and --add-host change it
(removing first). Only --any-host ties a token to no destination (any host,
and commands); removing a token's last host is refused. A login keeps
at least one site; each site also covers its subdomains. A token's header,
methods, and paths, and a login's user name, stay. Changing the hosts takes
back every "until this Pickle ends" answer given for the item.

Examples:
  $ picky vault-set GitHub "Linear API" --off
  $ picky vault-set GitHub --on --for main --before notify --seconds 10
  $ picky vault-set "AWS Console" --before ask --deny-after 30s
  $ picky vault-set ElevenLabs --note "Narration audio for videos"
  $ picky vault-set "Claude API" --any-host
  $ picky vault-set "Linear API" --host api.linear.app
  $ picky vault-set GitHub --add-host github.example.com --remove-host old.example.com
`)
    .action(async (references: string[], options: VaultSetOptions & { json?: boolean }) => {
      await deps.run(async () => {
        const patch = input(() => buildVaultSetPatch(options));
        const { found, unknown } = resolveVaultItems(await listItems(), references);
        if (unknown.length > 0) deps.fail(`No Vault item named: ${unknown.join(", ")}. Run picky vault-list for the names. Nothing was changed.`, 1);
        if (patch.note !== undefined && found.length > 1) deps.fail("--note says what one item is for: name one item. Nothing was changed.", 1);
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
}

function registerAdd(program: Command, { deps, send, input, print }: VaultCommandContext): void {
  program
    .command("vault-add <name>")
    .description("Add a web login or an API token to Picky's Vault. The password or token is read from standard input, never from an argument, and is kept in this Mac's Keychain by Picky.app, which must be running.")
    .requiredOption("--kind <kind>", "login (a site's user name and password) or token (an API token)")
    .option("--host <host...>", "A login's sites (each also covers its subdomains; required), or the hosts a token may be sent to. A token without --host is tied to no destination: Picky does not limit where it goes and it can be used in commands")
    .option("--username <name>", "With --kind login: the user name Picky types (not a secret)")
    .option("--header <name>", "With --kind token: the request header the token goes into (default Authorization)")
    .option("--prefix <text>", 'With --kind token: put before the token in that header (default "Bearer "; pass "" for none)')
    .option("--method <method...>", "With --kind token: only these request methods, such as GET (default: all)")
    .option("--path <prefix...>", "With --kind token: only paths that start with these, such as /api/ (default: all)")
    .option("--off", "Add it turned off: agents cannot use it until it is turned on")
    .option("--for <who>", "Who may use it: main (the main agent), pickle, or both (default both)")
    .option("--before <mode>", "Before a use: direct, notify, or ask (default notify)")
    .option("--seconds <n>", `With --before notify: how long the notice waits, ${VAULT_LIMITS.notifySeconds.min} to ${VAULT_LIMITS.notifySeconds.max} seconds (default ${VAULT_LIMITS.notifySeconds.default})`)
    .option("--deny-after <duration>", `With --before ask: deny when no answer comes in time, ${VAULT_LIMITS.askTimeoutSeconds.min}s to ${VAULT_LIMITS.askTimeoutSeconds.max}s`)
    .option("--note <text>", `When to use it, up to ${VAULT_LIMITS.noteMax} characters. Agents read it at every turn; it is not a secret`)
    .option("--json", "Emit { schemaVersion: 1, item } to stdout")
    .addHelpText("after", `
The value comes from standard input. In a terminal the command asks for it
without showing what you type. In a pipe it reads everything piped in: a
token loses the space and line breaks around it, a password only the one
line break at its end. The value is not printed, and nothing can read it
back through this CLI.

Examples:
  $ picky vault-add GitHub --kind login --host github.com --username me@example.com
  $ pbpaste | picky vault-add ElevenLabs --kind token --note "Narration audio for videos"
  $ pbpaste | picky vault-add "Linear API" --kind token --host api.linear.app --prefix ""
  $ pbpaste | picky vault-add Sentry --kind token --host sentry.io --method GET --path /api/0/ --for pickle --before ask
`)
    .action(async (name: string, options: VaultAddOptions & { json?: boolean }) => {
      await deps.run(async () => {
        const draft = input(() => buildVaultAddDraft(name, options, randomUUID()));
        const what = draft.kind === "login" ? "Password" : "Token";
        const typed = process.stdin.isTTY ? await promptHidden(`${what} for ${name}: `).catch((error: unknown) => input<string>(() => { throw error; })) : await readPipedInput();
        const value = input(() => vaultValueFromInput(draft.kind, typed));
        const item = (await send({ type: "createVaultItemWithValue", item: draft, value })).item;
        if (!item) return deps.fail("Picky did not say what it added. Run picky vault-list to see.", 1);
        print(options.json, { item }, `Added to the Vault, ${what.toLowerCase()} of ${value.length} characters kept in the Keychain\n${describeVaultItem(item)}`);
      });
    });
}

function registerRemove(program: Command, { deps, send, listItems, print }: VaultCommandContext): void {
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

/**
 * `picky vault-*` (docs/vault-implementation.md 13): reads the Vault's list, changes the settings every item has, removes items, and
 * adds one. The Host answers from `picky.db`. No command reads or prints a credential's value. `vault-add` takes one, from standard
 * input only (never an argument, which a process list and a shell history would show), and passes it on to the app's Keychain through
 * the Host; the app also deletes the values of removed items when its list loses them.
 */
export function registerVaultCommands(program: Command, deps: VaultCliDeps): void {
  const context: VaultCommandContext = {
    deps,
    send: (command) => deps.send(command, matchVaultCommandResult),
    input: (read) => {
      try {
        return read();
      } catch (error) {
        if (error instanceof VaultCliInputError) deps.fail(error.message, 64);
        throw error;
      }
    },
    listItems: async () => (await context.send({ type: "listVaultItems" })).items ?? [],
    print: (json, value, text) => {
      process.stdout.write(json ? `${JSON.stringify({ schemaVersion: 1, ...value }, null, 2)}\n` : `${text}\n`);
    },
  };
  registerList(program, context);
  registerSet(program, context);
  registerAdd(program, context);
  registerRemove(program, context);
}
