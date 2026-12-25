/**
 * The grammar of the `cron` tool, from the Cron extension's `cli.ts` (`@ryan_nookpi/pi-extension-cron` 0.8.0, MIT). Without the commands
 * for its daemon and LaunchAgent, and with paths like `C:\\new` kept as they are written.
 */
import type { CronCommandParams } from "./cron-commands.js";
import { GUARD_DEFAULT_TIMEOUT_MS, GUARD_MAX_TIMEOUT_MS } from "./cron-guard.js";

export type CronCliParseResult = { type: "help" } | { type: "params"; params: CronCommandParams } | { type: "error"; message: string };

/** A token, or an option's inline value, that begins with a drive. */
const WINDOWS_PATH_START = /^(?:--[A-Za-z-]+=)?[A-Za-z]:/;

export const CRON_CLI_HELP_TEXT = `Cron CLI

Always call with: { command: "cron ..." }

Rules
1. Scopes and prompts
   - New jobs default to --scope user. Use --scope project for this Git project.
   - --scope session delivers into this conversation, also when it was closed meanwhile.
   - User and project jobs run on their own, so their prompts must be self-contained. Session jobs keep their conversation's history.
2. Use -- to separate options from the prompt markdown of upsert and update, and quote the schedule:
   cron upsert --name daily --kind cron --schedule "0 10 * * *" -- <self-contained prompt>
3. One-time jobs: --kind at and --kind delay run once. For a cron rule that should run once, pass --once.
4. Guards (run the model only when a shell check says so)
   - --guard '<cmd>' runs the command in Git Bash, in the job's folder, before every run. Write paths with forward slashes (C:/work).
     Only the tools of Git for Windows and the programs on PATH are there; a missing one is a guard error (exit 127).
   - --guard-mode exit (default): exit 0 runs, exit 1 skips, anything else (2 or more, a timeout, no start) is a guard error and skips.
   - --guard-mode changed: runs only on exit 0 with output that differs from the last successful run.
   - The output is added to that run's prompt as "## Guard output". --guard-timeout <ms> defaults to ${GUARD_DEFAULT_TIMEOUT_MS} (max ${GUARD_MAX_TIMEOUT_MS}).
   - cron update <id> --guard "" removes the guard.
5. Picky runs the jobs while it is running, also with its windows closed. A job whose time passed meanwhile runs once afterwards.
6. cron remove <id> deletes the job at once.

Commands
  cron help
  cron status [--scope <user|project|session>]
  cron list [--scope <user|project|session>] [--include-prompt]
  cron history [--scope <user|project|session>] [--include-prompt]
  cron upsert [<id>] --name <name> --kind <cron|at|delay> (--schedule <expr>|--run-at <iso>) [--scope <user|project|session>] [--cwd <path>] [--enabled <true|false>] [--once] [--guard <cmd>] [--guard-mode <exit|changed>] [--guard-timeout <ms>] [--model <provider/id[:thinking]>] -- <promptMarkdown>
  cron update <id> [the options of upsert] [--once=false] [--guard ""] [--model ""] [-- <promptMarkdown>]
  cron run|enable|disable|remove <id> [--scope <user|project|session>]

Examples
  cron upsert --name "daily-release-check" --kind cron --schedule "0 10 * * *" -- "# Daily release check\\n\\nRun the following checks..."
  cron upsert --name "qa-follow-up" --kind at --run-at "2026-05-01T09:00:00+09:00" -- "# QA follow-up\\n\\nContext and checklist..."
  cron upsert --name pr-watch --kind cron --schedule "*/10 * * * *" --scope session --guard 'gh pr list --json number' --guard-mode changed -- "# New pull requests\\n\\nReview the guard output below..."
  cron upsert --name nightly --kind cron --schedule "0 3 * * *" --model openai/gpt-5.4:low -- "# Nightly\\n\\nTask..."
  cron update daily-release-check --schedule "30 9 * * 1-5"`;

const VALID_COMMANDS = "help, status, list, history, upsert, update, run, enable, disable, remove";
const VERBS: Record<string, CronCommandParams["action"]> = {
  status: "status", list: "list", history: "history", upsert: "upsert", schedule: "upsert", update: "update",
  run: "run", enable: "enable", disable: "disable", remove: "remove", delete: "remove", rm: "remove",
};
const DAEMON_VERBS = new Set(["start", "start-daemon", "stop", "stop-daemon", "update-runtime", "install", "install-launchd", "uninstall", "uninstall-launchd"]);

/** What is wrong with a command, as the model reads it. */
class CronCommandError extends Error {}

export function parseCronToolCommand(command: unknown): CronCliParseResult {
  try {
    if (typeof command !== "string" || !command.trim()) throw new CronCommandError("❌ Empty command\n\n✓ Try: cron help\n✓ Try: cron list\n✓ Try: cron status");
    const tokens = tokenize(command.trim());
    const [verb = "help", ...args] = tokens[0] === "cron" ? tokens.slice(1) : tokens;
    if (verb === "help") return { type: "help" };
    if (DAEMON_VERBS.has(verb)) throw new CronCommandError("❌ There is no Cron daemon to manage on this computer: Picky runs the jobs itself while it is running.\n\n✓ Try: cron status");
    const action = Object.hasOwn(VERBS, verb) ? VERBS[verb] : undefined;
    if (!action) throw new CronCommandError(`❌ Unknown subcommand: "${verb}"\n\nValid commands: ${VALID_COMMANDS}\n\n✓ Try: cron help`);
    return { type: "params", params: parseArguments(action, args) };
  } catch (error) {
    if (error instanceof CronCommandError) return { type: "error", message: error.message };
    throw error;
  }
}

/** One quoted or bare word after another. A quoted empty one counts: `--guard ""` removes the guard. */
function tokenize(input: string): string[] {
  const tokens: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index]!;
    if (character === "\\" && !isPathSeparator(tokens, word)) {
      index += 1;
      word = (word ?? "") + unescaped(input[index]);
    } else if (quote !== undefined) {
      if (character === quote) quote = undefined;
      else word = (word ?? "") + character;
    } else if (character === '"' || character === "'") {
      quote = character;
      word ??= "";
    } else if (!/\s/.test(character)) {
      word = (word ?? "") + character;
    } else if (word !== undefined) {
      tokens.push(word);
      word = undefined;
    }
  }
  if (quote !== undefined) throw new CronCommandError('❌ Syntax error: Unclosed quote in command.\n\n✓ Correct: cron upsert --name daily --kind cron --schedule "0 10 * * *" -- "prompt"');
  return word === undefined ? tokens : [...tokens, word];
}

/** `C:\new` is a folder and no line break. In the prompt, after `--`, a backslash always escapes. */
const isPathSeparator = (tokens: string[], word: string | undefined): boolean => word !== undefined && WINDOWS_PATH_START.test(word) && !tokens.includes("--");
const unescaped = (character: string | undefined): string => (character === undefined ? "\\" : character === "n" ? "\n" : character === "t" ? "\t" : character);

function parseArguments(action: CronCommandParams["action"], args: string[]): CronCommandParams {
  const takesPrompt = action === "upsert" || action === "update";
  const takesId = !["status", "list", "history"].includes(action);
  const end = args.indexOf("--");
  if (end !== -1 && !takesPrompt) throw new CronCommandError("❌ This command does not accept prompt markdown after `--`.");
  const { params, positional } = parseOptions(action, end === -1 ? args : args.slice(0, end));
  const prompt = end === -1 ? "" : args.slice(end + 1).join(" ").trim();
  if (prompt) params.promptMarkdown = prompt;
  const [id, ...extra] = positional;
  if (extra.length > 0 || (id !== undefined && !takesId)) throw new CronCommandError(`❌ Unexpected argument: ${(takesId ? extra : positional).join(" ")}\n\nTry: cron help`);
  if (id !== undefined) {
    if (params.id) throw new CronCommandError("❌ Provide id either positionally or with --id, not both.");
    params.id = id;
  }
  if (takesId && action !== "upsert" && !params.id) throw new CronCommandError(`❌ ${action} requires <id>\n\n✓ Example: cron ${action} daily-release-check`);
  return params;
}

type OptionReader = (params: CronCommandParams, value: OptionValue) => void;

/** The value of one option: written after `=`, or the next word. */
class OptionValue {
  constructor(readonly option: string, private readonly inline: string | undefined, private readonly args: string[]) {}

  /** The value, or undefined when there is none: the next option is not one. */
  optional(): string | undefined {
    if (this.inline !== undefined) return this.inline;
    const next = this.args[0];
    return next === undefined || next.startsWith("--") ? undefined : this.args.shift();
  }

  required(what: string): string {
    const value = this.optional();
    if (!value) throw new CronCommandError(`❌ --${this.option} requires ${what}`);
    return value;
  }

  /** Where an empty value means something: it removes what is set. */
  clearing(what: string): string {
    const value = this.optional();
    if (value === undefined) throw new CronCommandError(`❌ --${this.option} requires ${what} (or "" to remove it). A value that starts with -- needs the form --${this.option}=<value>.`);
    return value;
  }

  oneOf<const Choice extends string>(choices: readonly Choice[]): Choice {
    const value = this.optional();
    const choice = choices.find((candidate) => candidate === value);
    if (choice === undefined) throw new CronCommandError(`❌ Invalid --${this.option}: "${value ?? ""}"\n\nValid values: ${choices.join(", ")}`);
    return choice;
  }
}

const OPTIONS: Record<string, OptionReader> = {
  id: (params, value) => { params.id = value.required("a value"); },
  name: (params, value) => { params.name = value.required("a value"); },
  kind: (params, value) => { params.kind = value.oneOf(["cron", "at", "delay"]); },
  schedule: (params, value) => { params.schedule = value.required("a quoted 5-field cron expression"); },
  "run-at": (params, value) => { params.runAt = value.required("an ISO timestamp"); },
  cwd: (params, value) => { params.cwd = value.required("a path"); },
  scope: (params, value) => { params.scope = value.oneOf(["user", "project", "session"]); },
  enabled: (params, value) => { params.enabled = value.oneOf(["true", "false"]) === "true"; },
  once: (params, value) => { params.once = flag(value); },
  guard: (params, value) => { params.guard = value.clearing("a quoted shell command"); },
  model: (params, value) => { params.model = value.clearing("a model id"); },
  "guard-mode": (params, value) => { params.guardMode = value.oneOf(["exit", "changed"]); },
  "guard-timeout": (params, value) => { params.guardTimeoutMs = milliseconds(value); },
  "include-prompt": (params) => { params.includePrompt = true; },
};

function parseOptions(action: CronCommandParams["action"], args: string[]): { params: CronCommandParams; positional: string[] } {
  const params: CronCommandParams = { action };
  const positional: string[] = [];
  const rest = [...args];
  for (let token = rest.shift(); token !== undefined; token = rest.shift()) {
    if (!token.startsWith("--")) {
      if (token) positional.push(token);
      continue;
    }
    const equals = token.indexOf("=");
    const written = token.slice(2, equals === -1 ? undefined : equals);
    const name = written.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    const read = Object.hasOwn(OPTIONS, name) ? OPTIONS[name] : undefined;
    if (!read) throw new CronCommandError(`❌ Unknown option: --${written}\n\nTry: cron help`);
    read(params, new OptionValue(name, equals === -1 ? undefined : token.slice(equals + 1), rest));
  }
  return { params, positional };
}

function flag(value: OptionValue): boolean {
  const written = value.optional();
  if (written !== undefined && written !== "true" && written !== "false") throw new CronCommandError(`❌ --${value.option} requires true or false, got: "${written}"`);
  return written !== "false";
}

function milliseconds(value: OptionValue): number {
  const written = value.optional() ?? "";
  const parsed = /^\d+$/.test(written) ? Number(written) : 0;
  if (parsed <= 0 || parsed > GUARD_MAX_TIMEOUT_MS) throw new CronCommandError(`❌ --${value.option} requires milliseconds between 1 and ${GUARD_MAX_TIMEOUT_MS}, got: "${written}"`);
  return parsed;
}
