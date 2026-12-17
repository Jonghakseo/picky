import type { Command } from "commander";
import { parsePullRequestReference, type PullRequestReference } from "../domain/github-follow.js";
import {
  GITHUB_NOTE_MAX,
  GithubFollowedPullRequestsEventSchema,
  GithubResponseStylesUpdatedEventSchema,
  type GithubFollowedPullRequest,
  type GithubFollowedPullRequestsEvent,
  type GithubResponseStylesUpdatedEvent,
} from "../host/github/protocol.js";
import { readCallerSession } from "./caller-context.js";
import { matchAck, printResult, type CliDeps } from "./cli-deps.js";
import { findPickle } from "./pickle-lookup.js";

/**
 * `picky pr-auto-manage`: the "이 PR 자동관리" switch of a Pickle's PR popover, its response style, and the PR's note, from the command
 * line (docs/github-connector-plan.md 5.1). It sends the app's own `githubSetAutoManage`, so turning it on goes the same way as the
 * switch: a pause of the safety net ends, and what already stands on the PR is handed to the Pickle once.
 */

type Followed = Omit<GithubFollowedPullRequestsEvent, "id" | "protocolVersion" | "timestamp" | "type" | "commandId">;
type Style = GithubResponseStylesUpdatedEvent["styles"][number];

export interface PrAutoManageOptions {
  self?: boolean;
  pr?: string;
  style?: string;
  note?: string;
  json?: boolean;
}

/** What the command line asks for, checked before anything is sent. */
interface PrAutoManageInput {
  /** The `<pickle>` argument; absent with `--self`. */
  reference?: string;
  /** The session `--self` names. */
  selfId?: string;
  on?: boolean;
  style?: string;
  note?: string;
  pr?: PullRequestReference;
}

class PrAutoManageInputError extends Error {}

function parseState(raw: string): boolean {
  const value = raw.trim().toLowerCase();
  if (value === "on") return true;
  if (value === "off") return false;
  throw new PrAutoManageInputError(`[state] must be on or off, not "${raw}"`);
}

/** Which Pickle and which state: `<pickle> [state]`, or `--self [state]` for the Pickle the command runs in. */
function readTarget(env: NodeJS.ProcessEnv, first: string | undefined, second: string | undefined, self: boolean): { reference?: string; selfId?: string; state?: string } {
  if (!self) {
    if (first === undefined) throw new PrAutoManageInputError("Name the Pickle: pr-auto-manage <pickle> [on|off], or pr-auto-manage --self [on|off] inside a Pickle");
    if (second === undefined && /^(on|off)$/i.test(first.trim())) throw new PrAutoManageInputError(`Name the Pickle before ${first}: pr-auto-manage <pickle> ${first}, or pr-auto-manage --self ${first} inside a Pickle`);
    return { reference: first, ...(second !== undefined ? { state: second } : {}) };
  }
  if (second !== undefined) throw new PrAutoManageInputError("With --self, pass only [state] (on or off), not a Pickle");
  const caller = readCallerSession(env);
  if (!caller.inside || caller.sessionId === undefined) throw new PrAutoManageInputError("--self works only inside a Pickle; name the Pickle by its session id instead (`picky whoami` prints it)");
  if (caller.sessionId === "picky") throw new PrAutoManageInputError("The main agent watches no pull request; name the Pickle whose pull request it is");
  return { selfId: caller.sessionId, ...(first !== undefined ? { state: first } : {}) };
}

function readPullRequestOption(raw: string): PullRequestReference {
  try {
    return parsePullRequestReference(raw);
  } catch {
    throw new PrAutoManageInputError("--pr takes a pull request URL, owner/name#number, #number, or number");
  }
}

function readInput(deps: Pick<CliDeps, "env">, first: string | undefined, second: string | undefined, options: PrAutoManageOptions): PrAutoManageInput {
  const { state, ...target } = readTarget(deps.env, first, second, options.self === true);
  const note = options.note?.trim();
  if (note !== undefined && note.length > GITHUB_NOTE_MAX) throw new PrAutoManageInputError(`--note is at most ${GITHUB_NOTE_MAX} characters`);
  const style = options.style?.trim();
  if (style === "") throw new PrAutoManageInputError("--style needs a style id or name");
  return {
    ...target,
    ...(state !== undefined ? { on: parseState(state) } : {}),
    ...(style !== undefined ? { style } : {}),
    ...(note !== undefined ? { note } : {}),
    ...(options.pr !== undefined ? { pr: readPullRequestOption(options.pr) } : {}),
  };
}

async function fetchFollowed(deps: Pick<CliDeps, "send">, sessionId: string): Promise<Followed> {
  // The Host answers GitHub commands itself, so the answer is a Host event, read through the Host's schema.
  const event = await deps.send({ type: "githubFollowedPullRequests", sessionId }, (candidate, commandId) => {
    const parsed = GithubFollowedPullRequestsEventSchema.safeParse(candidate);
    return parsed.success && parsed.data.commandId === commandId ? parsed.data : null;
  });
  return { sessionId: event.sessionId, watching: event.watching, pullRequests: event.pullRequests };
}

async function fetchStyles(deps: Pick<CliDeps, "send">): Promise<Style[]> {
  const event = await deps.send({ type: "githubResponseStyles" }, (candidate, commandId) => {
    const parsed = GithubResponseStylesUpdatedEventSchema.safeParse(candidate);
    return parsed.success && parsed.data.commandId === commandId ? parsed.data : null;
  });
  return event.styles;
}

const label = (pr: Pick<GithubFollowedPullRequest, "repo" | "number">): string => `${pr.repo}#${pr.number}`;
const listLine = (pr: GithubFollowedPullRequest): string => [label(pr), pr.state, ...(pr.title ? [pr.title] : [])].join("\t");

function sameRef(pr: Pick<GithubFollowedPullRequest, "repo" | "number">, ref: PullRequestReference): boolean {
  return pr.number === ref.number && (ref.repo === undefined || pr.repo.toLowerCase() === ref.repo.toLowerCase());
}

/**
 * The PR a change is for: the one `--pr` names among those the Pickle watches; without `--pr`, the only one it watches, or the only
 * open one of several. Anything else is refused with the list, so a change never lands on a PR the caller did not mean.
 */
function pickPullRequest(deps: Pick<CliDeps, "fail">, followed: Followed, ref: PrAutoManageInput["pr"]): GithubFollowedPullRequest {
  const all = followed.pullRequests;
  const listed = all.map(listLine).join("\n");
  if (all.length === 0) {
    deps.fail(`Pickle ${followed.sessionId} watches no pull request. Picky links the open pull request of its branch by itself; for another one, the Pickle's pr_follow tool watches it.`, 1);
  }
  if (ref !== undefined) {
    const matches = all.filter((pr) => sameRef(pr, ref));
    if (matches.length === 1) return matches[0]!;
    const named = ref.repo === undefined ? `#${ref.number}` : `${ref.repo}#${ref.number}`;
    if (matches.length === 0) deps.fail(`Pickle ${followed.sessionId} does not watch ${named}. It watches:\n${listed}`, 1);
    deps.fail(`Several pull requests numbered #${ref.number} are watched; pass --pr owner/name#${ref.number} with one of:\n${matches.map(listLine).join("\n")}`, 1);
  }
  if (all.length === 1) return all[0]!;
  const open = all.filter((pr) => pr.state === "open");
  if (open.length === 1) return open[0]!;
  return deps.fail(`Pickle ${followed.sessionId} watches several pull requests; pass --pr with one of:\n${listed}`, 1);
}

/** A style by its id, else by its name or id ignoring case. Unknown: the list to choose from. */
export function resolveStyle(name: string, styles: readonly Style[]): Style {
  const exact = styles.find((style) => style.id === name);
  if (exact) return exact;
  const wanted = name.toLocaleLowerCase();
  const matches = styles.filter((style) => style.name.toLocaleLowerCase() === wanted || style.id.toLocaleLowerCase() === wanted);
  if (matches.length === 1) return matches[0]!;
  const list = styles.map((style) => `${style.id}\t${style.name}${style.isDefault ? "\tdefault" : ""}`).join("\n");
  throw new PrAutoManageInputError(`No response style matches "${name}". Styles:\n${list}`);
}

function describe(pr: GithubFollowedPullRequest): string[] {
  const auto = !pr.autoManage ? "off" : pr.autoManagePaused ? "on, paused by the safety net (more than 30 hand-offs in a day); `on` turns it back on" : "on";
  return [
    listLine(pr),
    `  auto-manage: ${auto}`,
    `  style: ${pr.responseStyleId} (${pr.responseStyleName})`,
    ...(pr.note ? [`  note: ${pr.note}`] : []),
    `  ${pr.url}`,
  ];
}

function watchingLine(followed: Followed): string[] {
  return followed.watching ? [] : ["PR watching is off in Picky's GitHub card: nothing is handed to a Pickle until it is on."];
}

async function runPrAutoManage(deps: CliDeps, first: string | undefined, second: string | undefined, options: PrAutoManageOptions): Promise<void> {
  const input = inputOrFail(deps, () => readInput(deps, first, second, options));
  const sessionId = input.selfId ?? (await findPickle(deps, input.reference as string)).id;
  const followed = await fetchFollowed(deps, sessionId);
  if (input.on === undefined && input.style === undefined && input.note === undefined) {
    const shown = input.pr === undefined || followed.pullRequests.length === 0 ? followed.pullRequests : [pickPullRequest(deps, followed, input.pr)];
    const lines = shown.length === 0 ? [`Pickle ${sessionId} watches no pull request`] : shown.flatMap(describe);
    printResult(deps, options.json, { sessionId, watching: followed.watching, pullRequests: shown, changed: false }, [...lines, ...watchingLine(followed)]);
    return;
  }
  const target = pickPullRequest(deps, followed, input.pr);
  let styleId: string | undefined;
  if (input.style !== undefined) {
    const styles = await fetchStyles(deps);
    styleId = inputOrFail(deps, () => resolveStyle(input.style as string, styles)).id;
  }
  await deps.send(
    {
      type: "githubSetAutoManage",
      sessionId,
      repo: target.repo,
      number: target.number,
      ...(input.on !== undefined ? { on: input.on } : {}),
      ...(styleId !== undefined ? { styleId } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    },
    matchAck,
  );
  const after = await fetchFollowed(deps, sessionId);
  const updated = after.pullRequests.find((pr) => sameRef(pr, target)) ?? target;
  const turnedOn = input.on === true && (!target.autoManage || target.autoManagePaused);
  const lines = [
    `Updated ${label(updated)} of Pickle ${sessionId}`,
    ...describe(updated),
    ...(turnedOn ? ["What already stands on the pull request (approvals, a conflict, a finished CI result) goes to the Pickle now."] : []),
    ...watchingLine(after),
  ];
  printResult(deps, options.json, { sessionId, watching: after.watching, pullRequests: [updated], changed: true }, lines);
}

function inputOrFail<T>(deps: Pick<CliDeps, "fail">, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof PrAutoManageInputError) deps.fail(error.message, 64);
    throw error;
  }
}

export function registerPrAutoManageCommand(program: Command, deps: CliDeps): void {
  program
    .command("pr-auto-manage [pickle] [state]")
    .description("Show or change the auto-management of the pull request a Pickle watches (<pickle>: session id, latest, or title; --self for the Pickle this runs in). Without on, off, --style, or --note it prints the current settings.")
    .option("--self", "The Pickle this command runs in; pass only [state]")
    .option("--pr <ref>", "Which watched pull request: a URL, owner/name#N, #N, or N (needed when the Pickle watches several open ones)")
    .option("--style <style>", "Response style: ask, act, actAndMerge, or a custom style's id or name")
    .option("--note <text>", `Added to every hand-off of this pull request (at most ${GITHUB_NOTE_MAX} characters; "" removes it)`)
    .option("--json", "Emit { schemaVersion: 1, sessionId, watching, pullRequests, changed } to stdout")
    .addHelpText("after", `
on hands the pull request's new reviews, comments, and CI results to the
Pickle as they come, with the response style's instruction; it also ends a
pause of the safety net, and what already stands on the pull request
(approvals, a conflict, a finished CI result) goes to the Pickle at once.
off stops handing over; the chip and popover keep showing the activity.
--style or --note without on or off keeps the switch as it is. Without --pr,
the change is for the one pull request the Pickle watches (or its only open
one); several is an error that lists them. Turn it on only when the user asks.

Examples:
  $ picky pr-auto-manage pickle-abc
  $ picky pr-auto-manage pickle-abc on --style actAndMerge
  $ picky pr-auto-manage --self on --style act --note "Run the e2e tests too"
  $ picky pr-auto-manage pickle-abc off --pr orbitlab/picky#812
`)
    .action(async (first: string | undefined, second: string | undefined, options: PrAutoManageOptions) => {
      await deps.run(() => runPrAutoManage(deps, first, second, options));
    });
}
