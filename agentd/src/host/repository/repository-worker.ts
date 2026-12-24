// The Host's repository worker thread (docs/multi-platform-plan.md 7.2 decision 1, step 3a-3). It runs git, reads repository
// files, parses, serializes, and fingerprints; the Host's main thread only moves finished parts to a socket. One worker serves
// every client. `repository-worker-host.ts` starts it and owns its messages (`worker-messages.ts`).
//
// Nothing here imports Host routing, relay, or server code.

import { performance } from "node:perf_hooks";
import { parentPort, workerData } from "node:worker_threads";
import { ProcessRunner } from "./process-runner.js";
import { serializeRepositoryDocument } from "./repository-document.js";
import { queryRepository, runRepositoryRemote, type RepositoryRemoteAction } from "./repository-service.js";
import type { RepositoryQuery } from "./repository-types.js";
import { ANSWER_PART_CHARS, type AnswerStats, type FromWorkerMessage, type ToWorkerMessage } from "./worker-messages.js";

interface Answer {
  controller: AbortController;
  /** Set once the answer is built, together with what the part that ends it carries. */
  built?: { text: string; fingerprint: string; stats: AnswerStats };
  /** The offset of the next part in the text. */
  offset: number;
  /** The index of the next part. */
  part: number;
}

const port = parentPort;
if (!port) throw new Error("repository-worker must run in a worker thread");

const post = (message: FromWorkerMessage): void => port.postMessage(message);

const appSupportDir = (workerData as { appSupportDir?: unknown } | null | undefined)?.appSupportDir;
const runner = new ProcessRunner({
  ...(typeof appSupportDir === "string" ? { appSupportDir } : {}),
  onGroupStarted: (pid, started) => post({ type: "processStarted", pid, started }),
  onGroupEnded: (pid) => post({ type: "processEnded", pid }),
});
const answers = new Map<number, Answer>();
/** The push and pull runs: no message cancels one, only `shutdown` ends them. */
const remotes = new Set<AbortController>();

port.on("message", (message: ToWorkerMessage) => {
  switch (message.type) {
    case "query":
      void answer(message.id, message.cwd, message.query, message.fingerprintOnly);
      return;
    case "remote":
      void remote(message.id, message.cwd, message.action);
      return;
    case "next":
      sendNextPart(message.id);
      return;
    case "cancel": {
      const entry = answers.get(message.id);
      if (!entry) return;
      answers.delete(message.id);
      entry.controller.abort();
      return;
    }
    case "shutdown":
      void shutdown();
      return;
  }
});

async function answer(id: number, cwd: string, query: RepositoryQuery, fingerprintOnly: boolean): Promise<void> {
  const entry: Answer = { controller: new AbortController(), offset: 0, part: 0 };
  answers.set(id, entry);
  const startedAt = performance.now();
  try {
    const document = await queryRepository({ runner, signal: entry.controller.signal }, cwd, query);
    // Cancelled while git ran: the service answered with a document nobody wants.
    if (answers.get(id) !== entry) return;
    const serialized = serializeRepositoryDocument(document);
    const stats = { bytes: fingerprintOnly ? 0 : Buffer.byteLength(serialized.text), workerMs: Math.round(performance.now() - startedAt) };
    if (fingerprintOnly) {
      answers.delete(id);
      post({ type: "part", id, part: 0, final: true, body: "", fingerprint: serialized.fingerprint, stats });
      return;
    }
    entry.built = { text: serialized.text, fingerprint: serialized.fingerprint, stats };
    sendNextPart(id);
  } catch (error) {
    if (answers.get(id) !== entry) return;
    answers.delete(id);
    post({ type: "failed", id, message: error instanceof Error ? error.message : String(error) });
  }
}

async function remote(id: number, cwd: string, action: RepositoryRemoteAction): Promise<void> {
  const controller = new AbortController();
  remotes.add(controller);
  const startedAt = performance.now();
  try {
    const result = await runRepositoryRemote({ runner, signal: controller.signal }, cwd, action);
    post({ type: "remoteResult", id, exitCode: result.exitCode, output: result.output, durationMs: Math.round(performance.now() - startedAt) });
  } catch (error) {
    post({ type: "failed", id, message: error instanceof Error ? error.message : String(error) });
  } finally {
    remotes.delete(controller);
  }
}

function sendNextPart(id: number): void {
  const entry = answers.get(id);
  const built = entry?.built;
  if (!entry || !built) return;
  const { text } = built;
  let end = Math.min(entry.offset + ANSWER_PART_CHARS, text.length);
  // Never cut between the two halves of a surrogate pair: the receiver decodes each part on its own.
  if (end < text.length && end - 1 > entry.offset && isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
  const body = text.slice(entry.offset, end);
  const final = end >= text.length;
  const part = entry.part;
  entry.offset = end;
  entry.part += 1;
  if (!final) {
    post({ type: "part", id, part, final: false, body });
    return;
  }
  answers.delete(id);
  post({ type: "part", id, part, final: true, body, fingerprint: built.fingerprint, stats: built.stats });
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

async function shutdown(): Promise<void> {
  for (const entry of answers.values()) entry.controller.abort();
  answers.clear();
  for (const controller of remotes) controller.abort();
  await runner.killAll();
  post({ type: "stopped" });
}
