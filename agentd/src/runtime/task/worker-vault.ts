/**
 * Private extension loaded into every Picky Task worker process: the Vault tools a Task may use (docs/vault-implementation.md 15),
 * `vault_list`, `vault_http_request`, and `vault_run_command`.
 *
 * They are stand-ins. The worker has no link to the Host, so each call goes to the primary over the Host's session endpoint
 * (`runTaskVaultTool`), and the primary runs the real tool as the main agent: it applies the item's rules, asks the user in the main
 * conversation when the item says so, sends the request or runs the command, and answers with the text. No credential's value comes
 * back here, not even for a command: the primary runs it.
 *
 * Without the key the primary gave this worker (`PICKY_TASK_VAULT_KEY`), no tool is registered and the worker runs as before.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadCliConnection, type PickyCliConnection } from "../../cli/connection-loader.js";
import { PickyCliAbortedError, sendCommand } from "../../cli/ws-client.js";
import { VAULT_MAIN_SESSION_ID, VaultRequestError, type VaultAccess } from "../../domain/vault.js";
import { createPickyVaultTools, TASK_VAULT_TOOL_NAMES } from "../picky-vault-extension.js";
import { ENV_TASK_APP_SUPPORT_DIR, ENV_TASK_ID, ENV_TASK_VAULT_KEY } from "./protocol.js";

/** Sends one tool call to the primary and resolves with the text for the model. */
export interface TaskVaultRemote {
  call(tool: string, callId: string, params: unknown, signal?: AbortSignal): Promise<string>;
}

/**
 * A use can wait for the user's answer, and an item set to "ask" waits without a limit unless the user gave it one. So the worker
 * waits long; the primary ends the call earlier when the item's own limits do.
 */
const CALL_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const STOPPED = "The turn was stopped before the Vault answered. Whether anything was sent or run is not known here; check before trying again.";

export interface RemoteTaskVaultOptions {
  taskId: string;
  key: string;
  appSupportDir?: string;
  loadConnection?: (appSupportDir?: string) => Promise<PickyCliConnection>;
  send?: typeof sendCommand;
}

export class RemoteTaskVault implements TaskVaultRemote {
  constructor(private readonly options: RemoteTaskVaultOptions) {}

  async call(tool: string, callId: string, params: unknown, signal?: AbortSignal): Promise<string> {
    const connection = await (this.options.loadConnection ?? loadCliConnection)(this.options.appSupportDir);
    let reply: { ok: boolean; text?: string | undefined; errorMessage?: string | undefined };
    try {
      reply = await (this.options.send ?? sendCommand)(connection, { type: "runTaskVaultTool", taskId: this.options.taskId, key: this.options.key, callId, tool, params }, {
        matchEvent: (candidate, commandId) => (candidate.type === "taskVaultToolResult" && candidate.commandId === commandId ? candidate : null),
        timeoutMs: CALL_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (error instanceof PickyCliAbortedError) throw new Error(STOPPED);
      throw error;
    }
    if (!reply.ok) throw new Error(reply.errorMessage ?? "The Vault did not answer.");
    return reply.text ?? "";
  }
}

/** The real tools are only read for their names, descriptions, and parameters; nothing here reaches a Vault. */
const NO_ACCESS: VaultAccess = {
  list: () => Promise.reject(new VaultRequestError("vaultUnavailable", "The Vault is reached through the primary.")),
  begin: () => Promise.reject(new VaultRequestError("vaultUnavailable", "The Vault is reached through the primary.")),
  resolve: () => Promise.reject(new VaultRequestError("vaultUnavailable", "The Vault is reached through the primary.")),
  cancel: () => Promise.resolve(),
};

export function registerWorkerVaultTools(pi: Pick<ExtensionAPI, "registerTool">, remote: TaskVaultRemote): void {
  const names: readonly string[] = TASK_VAULT_TOOL_NAMES;
  for (const tool of createPickyVaultTools(NO_ACCESS, VAULT_MAIN_SESSION_ID)) {
    if (!names.includes(tool.name)) continue;
    pi.registerTool({
      ...tool,
      execute: async (toolCallId, params, signal) => ({
        content: [{ type: "text" as const, text: await remote.call(tool.name, toolCallId, params, signal) }],
        details: {},
      }),
    });
  }
}

export default function pickyTaskWorkerVault(pi: ExtensionAPI): void {
  const taskId = process.env[ENV_TASK_ID]?.trim();
  const key = process.env[ENV_TASK_VAULT_KEY]?.trim();
  // Loaded outside a Task worker, or for a Task without a Vault: register nothing.
  if (!taskId || !key) return;
  const appSupportDir = process.env[ENV_TASK_APP_SUPPORT_DIR]?.trim();
  registerWorkerVaultTools(pi, new RemoteTaskVault({ taskId, key, ...(appSupportDir ? { appSupportDir } : {}) }));
}
