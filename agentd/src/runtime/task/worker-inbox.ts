/**
 * Private extension loaded into every Picky Task worker process: the inbox tools of a scheduled job's run (docs/inbox-plan.md 4.5),
 * `inbox_post` and an `inbox` that lists and reads the job's own earlier items.
 *
 * They are stand-ins. The worker has no link to the Host, so each call goes to the primary over the Host's session endpoint
 * (`runTaskInboxTool`), and the primary runs the real tool as the scheduled job (`inbox-calls.ts`): the item's source is the job, so
 * the Hub's "Open scheduled job" leads to it, and the inbox's limits count per job.
 *
 * Without the key the primary gave this worker (`PICKY_TASK_INBOX_KEY`), which only a scheduled job's run has, no tool is registered.
 * The main agent's Tasks report to the main agent, which posts for them (`taskId`).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadCliConnection, type PickyCliConnection } from "../../cli/connection-loader.js";
import { sendCommand } from "../../cli/ws-client.js";
import type { InboxAccess } from "../../domain/inbox.js";
import { createScheduledJobInboxTools } from "../picky-inbox-extension.js";
import { ENV_TASK_APP_SUPPORT_DIR, ENV_TASK_ID, ENV_TASK_INBOX_KEY } from "./protocol.js";

/** Sends one tool call to the primary and resolves with the text for the model. */
export interface TaskInboxRemote {
  call(tool: string, callId: string, params: unknown, signal?: AbortSignal): Promise<string>;
}

/** A post copies attachments in the Host; the Host's own bound for an agent's request is 15 seconds. */
const CALL_TIMEOUT_MS = 60_000;

export interface RemoteTaskInboxOptions {
  taskId: string;
  key: string;
  appSupportDir?: string;
  loadConnection?: (appSupportDir?: string) => Promise<PickyCliConnection>;
  send?: typeof sendCommand;
}

export class RemoteTaskInbox implements TaskInboxRemote {
  constructor(private readonly options: RemoteTaskInboxOptions) {}

  async call(tool: string, callId: string, params: unknown, signal?: AbortSignal): Promise<string> {
    const connection = await (this.options.loadConnection ?? loadCliConnection)(this.options.appSupportDir);
    const reply = await (this.options.send ?? sendCommand)(connection, { type: "runTaskInboxTool", taskId: this.options.taskId, key: this.options.key, callId, tool, params }, {
      matchEvent: (candidate, commandId) => (candidate.type === "taskInboxToolResult" && candidate.commandId === commandId ? candidate : null),
      timeoutMs: CALL_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    });
    if (!reply.ok) throw new Error(reply.errorMessage ?? "The Picky inbox did not answer.");
    return reply.text ?? "";
  }
}

/** The real tools are only read for their names, descriptions, and parameters; nothing here reaches the inbox. */
const NO_ACCESS: InboxAccess = {
  post: () => Promise.reject(new Error("The inbox is reached through the primary.")),
  list: () => Promise.reject(new Error("The inbox is reached through the primary.")),
  read: () => Promise.reject(new Error("The inbox is reached through the primary.")),
  markDone: () => Promise.reject(new Error("The inbox is reached through the primary.")),
};

export function registerWorkerInboxTools(pi: Pick<ExtensionAPI, "registerTool">, remote: TaskInboxRemote): void {
  for (const tool of createScheduledJobInboxTools(NO_ACCESS)) {
    pi.registerTool({
      ...tool,
      execute: async (toolCallId, params, signal) => ({
        content: [{ type: "text" as const, text: await remote.call(tool.name, toolCallId, params, signal) }],
        details: {},
      }),
    });
  }
}

export default function pickyTaskWorkerInbox(pi: ExtensionAPI): void {
  const taskId = process.env[ENV_TASK_ID]?.trim();
  const key = process.env[ENV_TASK_INBOX_KEY]?.trim();
  // Loaded outside a Task worker, or in a Task that is not a scheduled job's run: register nothing.
  if (!taskId || !key) return;
  const appSupportDir = process.env[ENV_TASK_APP_SUPPORT_DIR]?.trim();
  registerWorkerInboxTools(pi, new RemoteTaskInbox({ taskId, key, ...(appSupportDir ? { appSupportDir } : {}) }));
}
