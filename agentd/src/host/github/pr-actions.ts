import { splitRepo } from "./pr-status-query.js";
import { MERGE_METHODS, type MergeMethod, type PullRequestStatus } from "./pr-types.js";

/**
 * The popover's buttons that change the pull request (docs/github-connector-plan.md 5.6). The user presses them, and `gh` runs in the
 * Pickle's folder with its own environment, as push and pull do. Pure: a request becomes `gh` arguments, or a refusal with a reason
 * the popover can show, and a `gh` failure becomes text. Nothing here starts a process.
 */

export type PrAction =
  | { kind: "merge"; method: MergeMethod; headSha: string; deleteBranch: boolean }
  | { kind: "enableAutoMerge"; method: MergeMethod; headSha: string }
  | { kind: "disableAutoMerge" }
  | { kind: "updateBranch"; rebase: boolean }
  | { kind: "addReviewer"; login: string };

export type PrActionKind = PrAction["kind"];

/** The fields a client sends: one flat shape, the kind says which of the others it needs. */
export interface PrActionRequest {
  kind: PrActionKind;
  method?: MergeMethod | undefined;
  headSha?: string | undefined;
  deleteBranch?: boolean | undefined;
  rebase?: boolean | undefined;
  login?: string | undefined;
}

const SHA = /^[0-9a-f]{7,64}$/i;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/;

export class PrActionRefusal extends Error {
  constructor(readonly code: "invalid" | "forbidden" | "closed" | "unsupported", message: string) {
    super(message);
    this.name = "PrActionRefusal";
  }
}

/** The typed action of a request, or a refusal when a field it needs is missing or not plain text. */
export function readAction(request: PrActionRequest): PrAction {
  switch (request.kind) {
    case "merge":
    case "enableAutoMerge": {
      const method = request.method;
      const headSha = request.headSha;
      if (method === undefined || !MERGE_METHODS.includes(method)) throw new PrActionRefusal("invalid", "Name the merge method: merge, squash, or rebase.");
      if (headSha === undefined || !SHA.test(headSha)) throw new PrActionRefusal("invalid", "Send the commit the user confirmed (headSha).");
      return request.kind === "merge" ? { kind: "merge", method, headSha, deleteBranch: request.deleteBranch === true } : { kind: "enableAutoMerge", method, headSha };
    }
    case "disableAutoMerge":
      return { kind: "disableAutoMerge" };
    case "updateBranch":
      return { kind: "updateBranch", rebase: request.rebase === true };
    case "addReviewer": {
      const login = request.login?.trim();
      if (login === undefined || !LOGIN.test(login)) throw new PrActionRefusal("invalid", "Name the reviewer's GitHub login.");
      return { kind: "addReviewer", login };
    }
  }
}

/**
 * What the last status read says about whether the action may be tried. It does not judge merge readiness (`gh` and GitHub do, and
 * say why in their own words); it keeps the Host from sending what the popover would not have offered.
 */
export function checkAction(action: PrAction, status: PullRequestStatus | undefined): void {
  if (!status) return;
  if (!status.repository.viewerCanWrite) throw new PrActionRefusal("forbidden", "This account cannot write to the repository.");
  if (status.state !== "open") throw new PrActionRefusal("closed", "The pull request is not open.");
  if (action.kind === "enableAutoMerge" && !status.repository.autoMergeAllowed) throw new PrActionRefusal("unsupported", "The repository does not allow auto-merge.");
  if ((action.kind === "merge" || action.kind === "enableAutoMerge") && status.repository.mergeMethods.length > 0 && !status.repository.mergeMethods.includes(action.method)) {
    throw new PrActionRefusal("unsupported", `The repository does not allow the ${action.method} merge method.`);
  }
}

/** The `gh` arguments of the action. The repository name is checked: it reaches `--repo` as one argument. */
export function ghArguments(action: PrAction, repo: string, number: number): string[] {
  if (!splitRepo(repo) || !Number.isInteger(number) || number <= 0) throw new PrActionRefusal("invalid", "The repository or the pull request number is not valid.");
  const target = ["--repo", repo];
  switch (action.kind) {
    case "merge":
      return ["pr", "merge", String(number), ...target, `--${action.method}`, "--match-head-commit", action.headSha, ...(action.deleteBranch ? ["--delete-branch"] : [])];
    case "enableAutoMerge":
      return ["pr", "merge", String(number), ...target, "--auto", `--${action.method}`, "--match-head-commit", action.headSha];
    case "disableAutoMerge":
      return ["pr", "merge", String(number), ...target, "--disable-auto"];
    case "updateBranch":
      return ["pr", "update-branch", String(number), ...target, ...(action.rebase ? ["--rebase"] : [])];
    case "addReviewer":
      return ["pr", "edit", String(number), ...target, "--add-reviewer", action.login];
  }
}

/**
 * The line left in the Pickle's conversation after the action worked. It is not a turn: it tells the Pickle, the next time it reads,
 * that the remote changed under it.
 */
export function systemNote(action: PrAction, number: number): string {
  switch (action.kind) {
    case "merge": return `The user merged PR #${number} (${action.method}).${action.deleteBranch ? " The remote branch was deleted." : ""}`;
    case "enableAutoMerge": return `The user turned on auto-merge for PR #${number} (${action.method}).`;
    case "disableAutoMerge": return `The user turned off auto-merge for PR #${number}.`;
    case "updateBranch": return `The user updated PR #${number}'s branch from its base${action.rebase ? " (rebase)" : ""}. Your local branch is behind it: pull before you commit.`;
    case "addReviewer": return `The user asked @${action.login} to review PR #${number} again.`;
  }
}

/** `gh`'s own words for the failure, without its usage text or color. */
export function ghFailureMessage(output: { stderr: string; stdout: string; exitCode: number | null; timedOut?: boolean; spawnError?: string | undefined }): string {
  if (output.spawnError !== undefined) return "gh could not start.";
  if (output.timedOut) return "gh did not finish in time.";
  const text = `${output.stderr}\n${output.stdout}`;
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^(usage|flags|options|inherited flags|examples|learn more):?/i.test(line));
  const message = lines.slice(0, 3).join(" ");
  const clipped = message.length > 400 ? `${message.slice(0, 397)}...` : message;
  return clipped === "" ? `gh exited with ${output.exitCode ?? "no status"}.` : clipped;
}
