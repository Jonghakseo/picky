/**
 * The gateway's side of the Host's repository queries (docs/multi-platform-plan.md section 7, step 3a-5), the counterpart of the
 * Mac app's `PickyRepositoryQueryBroker`: one command id per question, the answer's parts joined in order, a time limit, and every
 * waiting question failing when the link to the Host drops.
 *
 * A question ends exactly one way: its final part, the Host's `error` for the command, the link dropping, the time limit, or a
 * malformed answer. After a time limit the Host is told to cancel (it never answers a cancelled query, so nothing else would end
 * it), and parts or an `error` that still arrive are dropped by the link, never seen by anything else.
 *
 * Failures carry the phone's own error codes. The Host's error text is not kept: it can hold paths beyond the room's folder.
 */
import { RepositoryAnswerAssembler, RepositoryAnswerError, type RepositoryAnswerPart } from "../domain/repository/answer-assembler.js";
import type { RepositoryQuery } from "../host/repository/repository-types.js";
import type { RemoteErrorCode } from "../remote/protocol.js";
import { DaemonCommandError, type DaemonEvent, type DaemonLink } from "./daemon-link.js";

/** The Mac app waits 60 s for a summary. The phone's own wait is shorter, so a slow repository ends as an error there. */
export const REPOSITORY_QUERY_TIMEOUT_MS = 30_000;

export class RepositoryClientError extends Error {
  constructor(readonly code: Extract<RemoteErrorCode, "macOffline" | "timeout" | "rejected">, message: string) {
    super(message);
    this.name = "RepositoryClientError";
  }
}

export interface RepositoryQueryResult {
  /** The question's JSON document, parsed. A failure of the question itself (`notGitRepository`, ...) is inside it. */
  document: unknown;
  fingerprint: string;
}

/**
 * Asks the Host one question about `cwd` over `link` and resolves with its document. Rejects with `RepositoryClientError`.
 * `link` must be the Host link, registered with the `repository` capability.
 */
export function queryRepository(
  link: DaemonLink,
  cwd: string,
  query: RepositoryQuery,
  timeoutMs: number = REPOSITORY_QUERY_TIMEOUT_MS,
): Promise<RepositoryQueryResult> {
  return new Promise<RepositoryQueryResult>((resolve, reject) => {
    const assembler = new RepositoryAnswerAssembler();
    let stream: ReturnType<DaemonLink["openStream"]> | undefined;
    let timer: NodeJS.Timeout | undefined;

    const end = (finish: () => void): void => {
      if (timer) clearTimeout(timer);
      stream?.close();
      finish();
    };

    try {
      stream = link.openStream((id) => ({ type: "queryRepository", id, cwd, query }), {
        onEvent: (event) => {
          if (event.type !== "repositoryResult") return;
          try {
            const part = answerPart(event);
            if (!part) throw new RepositoryAnswerError("a part of the answer is malformed");
            const answer = assembler.accept(part);
            if (!answer) return;
            const document = JSON.parse(answer.text) as unknown;
            end(() => resolve({ document, fingerprint: answer.fingerprint }));
          } catch (error) {
            // An answer that is not one is ended on our side too, so the Host does not keep sending parts to nobody.
            const id = stream?.id;
            end(() => reject(new RepositoryClientError("rejected", error instanceof RepositoryAnswerError ? error.message : "The repository answer was not readable.")));
            if (id) link.sendUnanswered({ type: "cancelRepositoryQuery", commandId: id });
          }
        },
        onFail: (error) => end(() => reject(failureFor(error))),
      });
    } catch {
      reject(new RepositoryClientError("macOffline", "Picky on the Mac is not reachable right now."));
      return;
    }

    const id = stream.id;
    timer = setTimeout(() => {
      end(() => reject(new RepositoryClientError("timeout", "The repository did not answer in time.")));
      link.sendUnanswered({ type: "cancelRepositoryQuery", commandId: id });
    }, timeoutMs);
    timer.unref?.();
  });
}

/**
 * How long the phone waits for a push or pull. The Host ends git at 300 s, but the phone's own command wait is 60 s
 * (`COMMAND_TIMEOUT_MS` in the PWA), so this ends a little before it and answers "not known yet" rather than a timeout.
 */
export const REPOSITORY_REMOTE_WAIT_MS = 55_000;

/** How a push or pull ended, as far as the gateway can tell (the Mac app's `PickyGitRemoteRunResult`). */
export type RepositoryRemoteOutcome =
  /** git ran, or could not run, and its end is known. Success is exit code 0. Git's output is dropped: it can hold remote URLs. */
  | { kind: "finished"; exitCode: number }
  /**
   * The wait ended, the link dropped, or the Host's worker died while git may still be running or may have finished. Not a
   * failure: the Git summary, asked again, shows what happened.
   */
  | { kind: "unknown" };

/**
 * Asks the Host to run `git push` or `git pull` in `cwd` and resolves with how it ended. Unlike a query it is never cancelled
 * from here (`cancelRepositoryQuery` does not name it): a push cut halfway is worse than a result nobody reads, so a wait that
 * runs out leaves git running and resolves `unknown`. Rejects with `RepositoryClientError("macOffline")` only when nothing was
 * sent because the link is not up; a refusal by the Host means git did not run and resolves as a finished failure.
 */
export function runRepositoryRemote(
  link: DaemonLink,
  cwd: string,
  action: "push" | "pull",
  waitMs: number = REPOSITORY_REMOTE_WAIT_MS,
): Promise<RepositoryRemoteOutcome> {
  return new Promise<RepositoryRemoteOutcome>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    let stream: ReturnType<DaemonLink["openStream"]> | undefined;
    const end = (outcome: RepositoryRemoteOutcome): void => {
      if (timer) clearTimeout(timer);
      stream?.close();
      resolve(outcome);
    };
    try {
      stream = link.openStream((id) => ({ type: "runRepositoryRemote", id, cwd, action }), {
        onEvent: (event) => {
          if (event.type !== "repositoryRemoteResult") return;
          end(typeof event.exitCode === "number" ? { kind: "finished", exitCode: event.exitCode } : { kind: "unknown" });
        },
        onFail: (error) => {
          if (error instanceof DaemonCommandError) {
            // The worker died under it: git may have been past the point of no return. Any other refusal means git did not run.
            end(error.code === "repositoryUnavailable" ? { kind: "unknown" } : { kind: "finished", exitCode: -1 });
            return;
          }
          // The link dropped, stopped, or reconnected under the command: git runs on in the Host.
          end({ kind: "unknown" });
        },
      });
    } catch {
      reject(new RepositoryClientError("macOffline", "Picky on the Mac is not reachable right now."));
      return;
    }
    timer = setTimeout(() => end({ kind: "unknown" }), waitMs);
    timer.unref?.();
  });
}

function answerPart(event: DaemonEvent): RepositoryAnswerPart | undefined {
  const { part, final, body, fingerprint } = event;
  if (typeof part !== "number" || typeof final !== "boolean" || typeof body !== "string") return undefined;
  return { part, final, body, ...(typeof fingerprint === "string" ? { fingerprint } : {}) };
}

function failureFor(error: Error): RepositoryClientError {
  if (error instanceof DaemonCommandError) {
    // The worker is not there (or the Host cannot serve queries): the same as the Mac being away.
    if (error.code === "repositoryUnavailable" || error.code === "repositoryNotRegistered") {
      return new RepositoryClientError("macOffline", "Picky on the Mac cannot read the repository right now.");
    }
    return new RepositoryClientError("rejected", "The repository question was refused.");
  }
  // The link dropped, stopped, or reconnected under the question.
  return new RepositoryClientError("macOffline", "Picky on the Mac is not reachable right now.");
}
