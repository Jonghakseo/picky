/**
 * Private extension loaded into every Picky Task worker process: Picky's own memory tools and memory
 * index, on the same files and access records as the main agent and Pickles
 * (`../picky-memory-extension.ts`).
 *
 * A worker is the bundled Pi CLI, which loads the user's packages itself. Where the Memory Layer
 * package is one of them, this extension still answers the four tools, so a memory a Task reads is
 * counted like any other read, and it leaves the index of each turn to the package's identical copy.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { memoryProjectIdOfCwd } from "../../features/memory-dreaming/project-of-cwd.js";
import { MemoryFileStore } from "../../features/memory/memory-store.js";
import { installPickyMemory } from "../picky-memory-extension.js";
import { ENV_TASK_ID } from "./protocol.js";

export default function pickyTaskWorkerMemory(pi: ExtensionAPI): void {
  installPickyMemory(
    pi,
    {
      store: new MemoryFileStore(),
      projectIdOf: (cwd) => memoryProjectIdOfCwd(cwd),
      // The worker's stdout is its RPC channel, so notes go to stderr, which the parent keeps for failures.
      log: (message, fields) => { process.stderr.write(`picky task memory: ${message} ${JSON.stringify(fields)}\n`); },
    },
    process.env[ENV_TASK_ID] ?? "task-worker",
    { besideUserExtensions: true },
  );
}
