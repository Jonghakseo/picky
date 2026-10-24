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
