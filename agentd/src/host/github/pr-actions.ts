import type { PickyMessagePresentation } from "../../protocol-message-presentation.js";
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
      return ["pr", "merge", String(number), ...target, `--${action.method}`, "--match-head-commit", action.headSha];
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
 * What a merge's "delete the remote branch" does after the merge went through. It is not `gh pr merge --delete-branch`: that also
 * deletes the local branch and switches the Pickle's checkout. Only the remote head branch goes, and only when it lives in the
 * repository the pull request merges into. A branch name that is not plain is left alone, like the other inputs.
 */
export type BranchDeletionPlan = { kind: "delete"; args: string[] } | { kind: "skip"; reason: string };

export function branchDeletionPlan(repo: string, status: PullRequestStatus | undefined): BranchDeletionPlan {
  if (!status) return { kind: "skip", reason: "The head branch is not known." };
  if (status.isCrossRepository) return { kind: "skip", reason: "The head branch is in a fork." };
  if (!splitRepo(repo) || !isPlainBranchName(status.headRef)) return { kind: "skip", reason: "The head branch name has characters Picky does not delete by itself." };
  if (status.headRef === status.baseRef) return { kind: "skip", reason: "The head branch is the base branch." };
  return { kind: "delete", args: ["api", "-X", "DELETE", `repos/${repo}/git/refs/heads/${status.headRef}`] };
}

/** Letters, digits, and `. _ - /` in segments that are not empty, hidden, or `..`; no `.lock` ending. Enough for the usual branch names. */
export function isPlainBranchName(name: string): boolean {
  if (name.length === 0 || name.length > 200 || !/^[A-Za-z0-9._/-]+$/.test(name)) return false;
  if (name.endsWith(".lock") || name.endsWith("/") || name.includes("..")) return false;
  return name.split("/").every((segment) => segment !== "" && !segment.startsWith(".") && !segment.startsWith("-"));
}

/** `gh api` says so when the branch is already gone (GitHub deletes it itself when the repository is set to): that is the wanted result. */
export function isBranchAlreadyGone(output: { stderr: string; stdout: string }): boolean {
  return /reference does not exist|HTTP 404|Not Found/i.test(`${output.stderr}\n${output.stdout}`);
}

/** What the Host leaves in the Pickle's conversation: the English `text`, and the `presentation` the app renders in its own language. */
export interface SystemNote {
  text: string;
  presentation: PickyMessagePresentation;
}

/**
 * The line left in the Pickle's conversation after the action worked. It is not a turn: it tells the Pickle, the next time it reads,
 * that the remote changed under it. The English `text` is what the Pickle, the CLI, and older apps read; the app shows `presentation`.
 */
export function systemNote(action: PrAction, number: number, remoteBranchDeleted = false): SystemNote {
  switch (action.kind) {
    case "merge":
      return {
        text: `The user merged PR #${number} (${action.method}).${remoteBranchDeleted ? " The remote branch was deleted; the local branch in this folder was left as is." : ""}`,
        presentation: { code: "githubPullRequestMerged", params: { number, method: action.method, ...(remoteBranchDeleted ? { remoteBranchDeleted: true } : {}) } },
      };
    case "enableAutoMerge":
      return { text: `The user turned on auto-merge for PR #${number} (${action.method}).`, presentation: { code: "githubPullRequestAutoMergeEnabled", params: { number, method: action.method } } };
    case "disableAutoMerge":
      return { text: `The user turned off auto-merge for PR #${number}.`, presentation: { code: "githubPullRequestAutoMergeDisabled", params: { number } } };
    case "updateBranch":
      return {
        text: `The user updated PR #${number}'s branch from its base${action.rebase ? " (rebase)" : ""}. Your local branch is behind it: pull before you commit.`,
        presentation: { code: "githubPullRequestBranchUpdated", params: { number, rebase: action.rebase } },
      };
    case "addReviewer":
      return { text: `The user asked @${action.login} to review PR #${number} again.`, presentation: { code: "githubPullRequestReviewRequested", params: { number, login: action.login } } };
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
