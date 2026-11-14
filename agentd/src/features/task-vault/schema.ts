import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";

/**
 * A Task worker's Vault tool call to the primary (docs/vault-implementation.md 15). The worker is a separate Pi process: its tool
 * sends the call on the Host's session endpoint, the primary runs the real tool as the main agent (asking the user in the main
 * conversation when the item says so), and answers with the text the worker's model reads. No app sends or decodes these.
 *
 * Neither message carries a credential's value. `key` proves the caller is the worker process the primary started for `taskId`; it
 * is never logged. The worker gives up on a call by closing its connection, which stops the call.
 */
export const taskVaultCommandSchemas = [
  CommandBaseSchema.extend({
    type: z.literal("runTaskVaultTool"),
    taskId: z.string().min(1).max(200),
    key: z.string().min(1).max(200),
    /** The worker's tool call id. */
    callId: z.string().min(1).max(200),
    /** `vault_list`, `vault_http_request`, or `vault_run_command`. */
    tool: z.string().min(1).max(64),
    /** The tool's arguments as the model gave them; the primary checks them against the tool's own parameters. */
    params: z.unknown().optional(),
  }),
] as const;

export const taskVaultEventSchemas = [
  /** The primary's answer to `runTaskVaultTool`, to the connection that asked: the tool's text, or why it failed (for the model to read). */
  EventBaseSchema.extend({
    type: z.literal("taskVaultToolResult"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    text: z.string().optional(),
    errorMessage: z.string().optional(),
  }),
] as const;
