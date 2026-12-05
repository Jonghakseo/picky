/**
 * The primary's side of a scheduled job's inbox tools (docs/inbox-plan.md 4.5).
 *
 * A scheduled job runs in a Task worker (`application/scheduled-tasks.ts`): a separate Pi process with no link to the Host and none
 * of the daemon's `PICKY_*` variables. Its `inbox_post` and `inbox` (`worker-inbox.ts`) are stand-ins that send the call here, and the
 * primary runs the real tool for it over the job's view of the mailbox (`ScheduledJobInboxAccess`): a post is the job's (`cron`
 * source), and the list and reads show the job's own items only. The Host applies its usual limits to the job as a source.
 *
 * Who may call: the worker process the key was made for, while that process is the run in flight of a scheduled job. The key is
 * random, lives in the process's environment, and stops working when the process ends, as a Task's Vault key does (`vault-calls.ts`).
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";
import type { InboxAccess } from "../../domain/inbox.js";
import { createScheduledJobInboxTools, SCHEDULED_JOB_INBOX_TOOL_NAMES } from "../picky-inbox-extension.js";

export interface TaskInboxCall {
  taskId: string;
  key: string;
  /** The worker's tool call id. */
  callId: string;
  tool: string;
  params: unknown;
}

export interface TaskInboxCallsOptions {
  /** The scheduled job whose run in flight `taskId` is, or undefined when it is none (any other Task, or a run that ended). */
  scheduledJob(taskId: string): string | undefined;
  /** The mailbox as that job sees it. */
  access(jobId: string): InboxAccess;
  now?: () => number;
}

/** Why a call was not run at all. The message is for the worker's model. */
export class TaskInboxRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TaskInboxRefused";
  }
}

const NO_ACCESS = "This run cannot use the Picky inbox right now. Report status blocked with what you wanted to deliver.";

export class TaskInboxCalls {
  private readonly keys = new Map<string, string>();

  constructor(private readonly options: TaskInboxCallsOptions) {}

  /** A worker process is starting for `taskId`: the key its inbox tools present, until `close`. A new process gets a new key. */
  open(taskId: string): { key: string; close(): void } {
    const key = randomBytes(32).toString("base64url");
    this.keys.set(taskId, key);
    return {
      key,
      close: () => {
        if (this.keys.get(taskId) === key) this.keys.delete(taskId);
      },
    };
  }

  /** Runs one tool call and resolves with the text the worker's model reads; rejects with the tool's error or `TaskInboxRefused`. */
  async call(input: TaskInboxCall): Promise<string> {
    const key = this.keys.get(input.taskId);
    if (!key || !sameKey(key, input.key)) throw new TaskInboxRefused(NO_ACCESS);
    const jobId = this.options.scheduledJob(input.taskId);
    if (!jobId) throw new TaskInboxRefused(NO_ACCESS);
    const tool = this.tool(jobId, input.tool);
    if (!tool) throw new TaskInboxRefused(`${input.tool} is not available inside a scheduled job's run.`);
    if (!Value.Check(tool.parameters, input.params)) throw new TaskInboxRefused(`The arguments do not match ${input.tool}'s parameters.`);
    const result = await tool.execute(input.callId, input.params as never, undefined, undefined, {} as never);
    return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
  }

  private tool(jobId: string, name: string): ToolDefinition | undefined {
    if (!(SCHEDULED_JOB_INBOX_TOOL_NAMES as readonly string[]).includes(name)) return undefined;
    return createScheduledJobInboxTools(this.options.access(jobId), this.options.now).find((tool) => tool.name === name);
  }
}

function sameKey(expected: string, given: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}
