import { readFile } from "node:fs/promises";
import { createPickleWorktree, PickleWorktreeError, removePickleWorktree, type PickleWorktree, type PickleWorktreeErrorCode } from "../application/pickle-worktree.js";
import { workingDirectoryProblem } from "../application/working-directory.js";
import type { EventEnvelope } from "../protocol.js";
import { loadCliConnection, type PickyCliConnection } from "./connection-loader.js";
import { awaitTerminalAfterAck, matchExternalEntryAck, matchPickleFinalAnswerForSession, printAck, printWaitResult, type ExternalEntryAck } from "./external-entry.js";
import { PickyCliConnectionError, PickyCliServerError, sendCommand, sendCommandAndWaitForReply } from "./ws-client.js";
import type { CliDeps } from "./cli-deps.js";
import { readStdinText } from "./text-input.js";
import { createPickleWithRuntimeChoice } from "./pickle-create-model.js";
import { resolvePathArgument } from "../platform/path-argument.js";

/** `picky pickle-create`: validation, the optional new worktree, and creation through the external route. */

/** A usage or input problem: `cli.ts` prints the message and exits with `exitCode`. */
export class PickyCliExitError extends Error {
  constructor(message: string, readonly exitCode: number) {
    super(message);
    this.name = "PickyCliExitError";
  }
}

function fail(message: string, code: number): never {
  throw new PickyCliExitError(message, code);
}

export interface PickleCreateOptions {
  json?: boolean;
  instructions?: string;
  instructionsFile?: string;
  empty?: boolean;
  model?: string;
  thinking?: string;
  context?: boolean;
  cwd?: string;
  group?: string;
  wait?: boolean;
  worktree?: string;
  branch?: string;
  base?: string;
  notifyMain?: string;
  notifyMacos?: string;
}

/**
 * A blank Pickle on the external route: `empty` makes the daemon create it without a first turn. The title and instructions are
 * placeholders the command's schema requires; a daemon older than `empty` ran them as the Pickle's first prompt.
 */
export const EMPTY_PICKLE_PLACEHOLDERS = { type: "createPickleFromExternal", title: "Untitled Pickle", instructions: "(empty pickle session)", empty: true } as const;

/** The notification channels the caller chose; an omitted one is left out so the daemon applies the new-Pickle default. */
export type NotificationChoice = { notifyMainOnCompletion?: boolean; notifyMacOSOnCompletion?: boolean };

export async function runPickleCreate(title: string | undefined, options: PickleCreateOptions, caller: { isMainAgent: boolean; deps: CliDeps }): Promise<void> {
  if (caller.isMainAgent) fail("The Picky main agent creates Pickles with its pickle_delegation tool (action create), not `picky pickle-create`, so the request stays in the conversation.", 64);
  const group = options.group?.trim();
  if (options.group !== undefined && !group) fail("--group cannot be empty", 64);
  const notifications = notificationChoice(options);
  const worktreeRepo = resolveWorktreeOptions(options);
  const withRuntimeChoice = options.model !== undefined || options.thinking !== undefined;
  if (withRuntimeChoice && options.empty) fail("--model and --thinking cannot be combined with --empty: create it empty, then use `picky pickle-model`", 64);
  options.instructions = await readInstructions(options);
  options.cwd = await resolveCwdOption(options.cwd);
  if (withRuntimeChoice) return await createPickleWithRuntimeChoice(caller.deps, title, options, { group, worktreeRepo, notifications });
  const connection = await loadCliConnection();
  if (options.empty) return await createEmptyPickle(connection, title, options, group, notifications);
  return await createNamedPickle(connection, title, options, group, worktreeRepo, notifications);
}

/** `--instructions <text>`, `--instructions -` (standard input), or `--instructions-file <path>`: one source at most. */
async function readInstructions(options: PickleCreateOptions): Promise<string | undefined> {
  if (options.instructionsFile !== undefined && options.instructions !== undefined) fail("Pass --instructions or --instructions-file, not both", 64);
  if (options.instructionsFile !== undefined) {
    const path = resolvePathArgument(process.cwd(), options.instructionsFile);
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      fail(`--instructions-file: cannot read ${path}${code ? ` (${code})` : ""}`, code === "ENOENT" || code === "EISDIR" || code === "ENOTDIR" ? 66 : 1);
    }
  }
  if (options.instructions === "-") return await readStdinText();
  return options.instructions;
}

/** Parses a completion-notification flag: on/true or off/false, case-insensitive. */
export function parsePickleNotifyChannel(flag: string, raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "on" || normalized === "true") return true;
  if (normalized === "off" || normalized === "false") return false;
  fail(`${flag} must be on or off`, 64);
}

function notificationChoice(options: PickleCreateOptions): NotificationChoice {
  const main = parsePickleNotifyChannel("--notify-main", options.notifyMain);
  const macOS = parsePickleNotifyChannel("--notify-macos", options.notifyMacos);
  return {
    ...(main !== undefined ? { notifyMainOnCompletion: main } : {}),
    ...(macOS !== undefined ? { notifyMacOSOnCompletion: macOS } : {}),
  };
}

/** Validates the worktree flags together and returns the absolute repository path, if any. */
function resolveWorktreeOptions(options: PickleCreateOptions): string | undefined {
  const repo = options.worktree?.trim();
  if (options.worktree !== undefined && !repo) fail("--worktree cannot be empty", 64);
  if (!repo) {
    if (options.branch !== undefined || options.base !== undefined) fail("--branch and --base need --worktree", 64);
    return undefined;
  }
  if (options.cwd !== undefined) fail("--worktree cannot be combined with --cwd: the Pickle starts in the new worktree", 64);
  if (options.empty) fail("--worktree cannot be combined with --empty", 64);
  if (options.branch !== undefined && !options.branch.trim()) fail("--branch cannot be empty", 64);
  if (options.base !== undefined && !options.base.trim()) fail("--base cannot be empty", 64);
  return resolvePathArgument(process.cwd(), repo);
}

async function createEmptyPickle(
  connection: PickyCliConnection,
  title: string | undefined,
  options: PickleCreateOptions,
  group: string | undefined,
  notifications: NotificationChoice,
): Promise<void> {
  if (title || options.instructions) fail("--empty cannot be combined with a title or --instructions", 64);
  // A blank Pickle runs nothing until its first message, so there is no answer to wait for.
  if (options.wait) fail("--wait cannot be combined with --empty: an empty Pickle runs nothing until its first message. Give it work, then use `picky pickle-wait`", 64);
  const ack = await sendCommand(connection, { ...EMPTY_PICKLE_PLACEHOLDERS, captureContext: options.context !== false, ...(options.cwd ? { cwd: options.cwd } : {}), ...(group ? { group } : {}), ...notifications }, {
    matchEvent: matchExternalEntryAck("createPickle"),
  });
  printAck(ack, options.json, "Created empty Pickle");
}

async function createNamedPickle(
  connection: PickyCliConnection,
  title: string | undefined,
  options: PickleCreateOptions,
  group: string | undefined,
  worktreeRepo: string | undefined,
  notifications: NotificationChoice,
): Promise<void> {
  if (!title) fail("Missing required <title>. Use `picky pickle-create --help` for usage, or pass --empty.", 64);
  const instructions = options.instructions?.trim();
  if (!instructions) fail("Missing required --instructions. Use `picky pickle-create --help` for usage, or pass --empty.", 64);
  const worktree = worktreeRepo ? await createWorktreeForCli(worktreeRepo, title, options) : undefined;
  const cwd = worktree?.path ?? options.cwd;
  const command = { type: "createPickleFromExternal" as const, title, instructions, captureContext: options.context !== false, ...(cwd ? { cwd } : {}), ...(group ? { group } : {}), ...notifications };
  // Until the daemon acknowledges the Pickle, a failure means it was not created and the new
  // worktree is removed again. Once acknowledged, the worktree belongs to the Pickle.
  let acknowledged = false;
  const matchAck = matchExternalEntryAck("createPickle");
  const matchAckAndRecord = (event: EventEnvelope, commandId: string) => {
    const ack = matchAck(event, commandId);
    if (ack) acknowledged = true;
    return ack;
  };
  try {
    if (!options.wait) {
      const ack = await sendCommand(connection, command, { matchEvent: matchAckAndRecord });
      printAck(withWorktree(ack, worktree), options.json, "Created Pickle");
      for (const line of worktreeLines(worktree, options.json)) process.stdout.write(`${line}\n`);
      return;
    }
    const { ack, replyText } = await sendCommandAndWaitForReply<ExternalEntryAck>(connection, command, {
      matchAck: matchAckAndRecord,
      afterAck: awaitTerminalAfterAck,
      matchReply: matchPickleFinalAnswerForSession,
    });
    printWaitResult(withWorktree(ack, worktree), replyText, options.json, "Created Pickle", worktreeLines(worktree, options.json));
  } catch (error) {
    if (worktree) {
      if (acknowledged) noteKeptWorktree(worktree, error, "The Pickle was created");
      else await rollBackWorktree(worktree, error);
    }
    throw error;
  }
}

export async function createWorktreeForCli(repo: string, title: string, options: PickleCreateOptions): Promise<PickleWorktree> {
  try {
    const worktree = await createPickleWorktree({ repo, title, branch: options.branch?.trim(), base: options.base?.trim() });
    for (const warning of worktree.warnings) process.stderr.write(`picky: ${warning}\n`);
    return worktree;
  } catch (error) {
    fail(`--worktree: ${error instanceof Error ? error.message : String(error)}`, error instanceof PickleWorktreeError ? WORKTREE_EXIT_CODES[error.code] : 1);
  }
}

const WORKTREE_EXIT_CODES: Record<PickleWorktreeErrorCode, number> = {
  not_a_repository: 66,
  base_not_found: 66,
  branch_exists: 73,
  path_exists: 73,
  invalid_branch: 64,
  git_failed: 1,
};

/**
 * A refusal from the daemon, or a connection that failed before the command was sent, means no Pickle
 * exists. A timeout or a connection dropped mid-flight leaves it unknown, so the worktree stays and
 * the message names it.
 */
export async function rollBackWorktree(worktree: PickleWorktree, error: unknown): Promise<void> {
  const notCreated = error instanceof PickyCliServerError || (error instanceof PickyCliConnectionError && !error.commandSent);
  if (!notCreated) return noteKeptWorktree(worktree, error, "The Pickle may exist");
  try {
    await removePickleWorktree(worktree);
    if (error instanceof Error) error.message += `. Removed the new worktree ${worktree.path} and branch ${worktree.branch}.`;
  } catch (cleanupError) {
    if (error instanceof Error) error.message += `. ${(cleanupError as Error).message}`;
  }
}

export function noteKeptWorktree(worktree: PickleWorktree, error: unknown, reason: string): void {
  if (error instanceof Error) error.message += `. ${reason}, so the worktree ${worktree.path} (branch ${worktree.branch}) was kept; check pickle-list before removing it.`;
}

export function withWorktree(ack: ExternalEntryAck, worktree: PickleWorktree | undefined): ExternalEntryAck {
  if (!worktree) return ack;
  return { ...ack, worktree: { path: worktree.path, branch: worktree.branch, base: worktree.baseRef } } as ExternalEntryAck;
}

export function worktreeLines(worktree: PickleWorktree | undefined, asJson: boolean | undefined): string[] {
  if (!worktree || asJson) return [];
  return [`Worktree: ${worktree.path} (branch ${worktree.branch} from ${worktree.baseRef})`];
}

/**
 * Resolves `--cwd` against the caller's directory (the daemon runs elsewhere, so
 * a relative path must not reach it) and rejects missing folders before any
 * session is created.
 */
export async function resolveCwdOption(raw: string | undefined): Promise<string | undefined> {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const cwd = resolvePathArgument(process.cwd(), trimmed);
  const problem = await workingDirectoryProblem(cwd);
  if (problem) fail(`--cwd: ${problem}`, 66);
  return cwd;
}
