/** The Host's repository service: questions with answers in parts, and push and pull. */
import { isAbsolute } from "node:path";
import { z } from "zod";
import { RepositoryAnswerAssembler, type RepositoryAnswer } from "@src/domain/repository/answer-assembler";
import { RepositoryQuerySchema } from "@src/host/repository-protocol";
import { HostNoAnswerError } from "../host/errors";
import type { HostCommand, HostFrame } from "../host/host-client";
import type { CommandArgs } from "../page/protocol";
import { CommandRefusal, Folder, unlessCancelled, type CommandContext, type Rows } from "./context";

/** `TimeLimit` of PickyReviewHostLoader.swift: the Host ends each git command after 30 s, and these ask for several or for a lot. */
export const QUERY_TIMEOUT_MS = 60_000;
const LARGE_QUERY_TIMEOUT_MS = 120_000;
const LARGE_KINDS: ReadonlySet<string> = new Set(["diff", "files", "file"]);
/** The Host ends git after 300 s. */
const REMOTE_TIMEOUT_MS = 330_000;
/** The dock, the card, and the header ask these about one folder at the same time (P22-153). The others belong to one window. */
const SHARED_KINDS: ReadonlySet<string> = new Set(["summary", "probe", "pullRequest"]);

const RepositoryFolder = Folder.refine(isAbsolute, "the folder must be an absolute path");
const Question = z.object({ cwd: RepositoryFolder, query: RepositoryQuerySchema });

interface SharedQuestion {
  answer: Promise<RepositoryAnswer>;
  waiting: number;
  controller: AbortController;
}

export function repositoryRows(): Rows<"repository.query" | "repository.fingerprint" | "repository.remote"> {
  const shared = new Map<string, SharedQuestion>();
  return {
    "repository.query": {
      args: Question,
      run: async (args, context, signal) => {
        const { text, fingerprint } = await (SHARED_KINDS.has(args.query.kind) ? askShared(shared, context, args, signal) : question(context, args, signal));
        const document = parsed(text);
        if (args.query.kind === "probe") context.documents.probed(args.cwd, document);
        return { document, fingerprint, bytes: Buffer.byteLength(text) };
      },
    },
    "repository.fingerprint": {
      args: Question,
      run: async (args, context, signal) => ({ fingerprint: (await question(context, { ...args, fingerprintOnly: true }, signal)).fingerprint }),
    },
    "repository.remote": {
      args: z.object({ cwd: RepositoryFolder, action: z.enum(["push", "pull"]) }),
      // Never cancelled: a push cut halfway is worse than a result nobody reads.
      run: ({ cwd, action }, context) =>
        streamed(context, { type: "runRepositoryRemote", cwd, action }, REMOTE_TIMEOUT_MS, (frame) => {
          if (frame.type !== "repositoryRemoteResult") return undefined;
          return { exitCode: Number(frame.exitCode), output: String(frame.output) };
        }).finally(() => {
          // An answer from before it says nothing about after it (P22-154).
          shared.clear();
        }),
    },
  };
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new CommandRefusal("unreadable", "The answer from the repository service could not be read.");
  }
}

/** One question for everybody who asks it at the same time. The Host is told to stop when the last one left. */
async function askShared(shared: Map<string, SharedQuestion>, context: CommandContext, args: CommandArgs<"repository.query">, signal: AbortSignal): Promise<RepositoryAnswer> {
  const key = JSON.stringify([args.cwd, args.query]);
  let held = shared.get(key);
  if (!held) {
    const controller = new AbortController();
    held = { controller, waiting: 0, answer: question(context, args, controller.signal) };
    shared.set(key, held);
  }
  const entry = held;
  const forget = (): void => { if (shared.get(key) === entry) shared.delete(key); };
  entry.waiting += 1;
  try {
    return await unlessCancelled(entry.answer, signal);
  } finally {
    entry.waiting -= 1;
    // Settled, or left by the last one: either way the next one asks anew.
    if (entry.waiting === 0) {
      forget();
      entry.controller.abort();
    }
  }
}

export function question(context: CommandContext, args: CommandArgs<"repository.query"> & { fingerprintOnly?: boolean }, signal: AbortSignal): Promise<RepositoryAnswer> {
  const assembler = new RepositoryAnswerAssembler();
  return streamed(context, { type: "queryRepository", ...args }, LARGE_KINDS.has(args.query.kind) ? LARGE_QUERY_TIMEOUT_MS : QUERY_TIMEOUT_MS, (frame): RepositoryAnswer | undefined => {
    const { part, final, body, fingerprint } = frame;
    if (typeof part !== "number" || typeof final !== "boolean" || typeof body !== "string") throw new Error("A part of the repository's answer is unreadable.");
    return assembler.accept({ part, final, body, ...(typeof fingerprint === "string" ? { fingerprint } : {}) });
  }, signal);
}

/** Runs a command the Host answers with events. With a `signal` it is a query, which the Host is told to stop when nobody waits. */
function streamed<T>(context: CommandContext, command: HostCommand, timeoutMs: number, read: (frame: HostFrame) => T | undefined, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const end = (finish: () => void, options: { cancel: boolean }): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      stream.close();
      if (options.cancel && signal) context.host.sendUnanswered({ type: "cancelRepositoryQuery", commandId: stream.id });
      finish();
    };
    const onAbort = (): void => end(() => reject(new CommandRefusal("cancelled", "The question was cancelled.")), { cancel: true });
    const stream = context.host.openStream(command, {
      onEvent: (frame) => {
        try {
          const value = read(frame);
          if (value !== undefined) end(() => resolve(value), { cancel: false });
        } catch (error) {
          end(() => reject(error as Error), { cancel: true });
        }
      },
      onFail: (error) => end(() => reject(error), { cancel: false }),
    });
    const timer = setTimeout(() => end(() => reject(new HostNoAnswerError("The repository did not answer in time.", "timeout")), { cancel: true }), timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}
