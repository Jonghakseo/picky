import { EventEmitter } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { WebSocket } from "ws";
import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "../../protocol-base.js";
import { CommandEnvelopeSchema, EventEnvelopeVariantSchema } from "../../protocol.js";
import type { EventPayload } from "../slice-contract.js";
import { taskVaultCommandHandlers, type TaskVaultPort } from "./handlers.js";

function run(overrides: Record<string, unknown> = {}) {
  const parsed = CommandEnvelopeSchema.parse({ protocolVersion: PROTOCOL_VERSION, id: "cmd-1", type: "runTaskVaultTool", taskId: "task-1", key: "key-1", callId: "call-1", tool: "vault_list", ...overrides });
  if (parsed.type !== "runTaskVaultTool") throw new Error("Expected runTaskVaultTool");
  return parsed;
}

function harness(taskVault: TaskVaultPort | undefined) {
  const socket = new EventEmitter() as unknown as WebSocket;
  const sent: EventPayload[] = [];
  const handlers = taskVaultCommandHandlers({ socket, taskVault, send: (_socket, event) => { sent.push(event); } });
  return { handlers, socket, sent };
}

describe("a Task worker's Vault tool call", () => {
  it("is run by the primary and answered with the tool's text on the connection that asked", async () => {
    const calls: unknown[] = [];
    const { handlers, sent } = harness({ call: async (input) => { calls.push(input); return "- Sentry API (token): hosts sentry.io; approval ask"; } });

    await handlers.runTaskVaultTool(run({ tool: "vault_http_request", params: { item: "Sentry API", method: "GET", url: "https://sentry.io/api/0/" } }));

    expect(calls).toEqual([{ taskId: "task-1", key: "key-1", callId: "call-1", tool: "vault_http_request", params: { item: "Sentry API", method: "GET", url: "https://sentry.io/api/0/" } }]);
    expect(sent).toEqual([{ type: "taskVaultToolResult", commandId: "cmd-1", ok: true, text: "- Sentry API (token): hosts sentry.io; approval ask" }]);
  });

  it("answers what the model is to read when the tool refused or failed", async () => {
    const { handlers, sent } = harness({ call: async () => { throw new Error("That credential is not available to you."); } });
    await handlers.runTaskVaultTool(run());
    expect(sent).toEqual([{ type: "taskVaultToolResult", commandId: "cmd-1", ok: false, errorMessage: "That credential is not available to you." }]);
  });

  it("stops the call when the worker closes its connection, and no later", async () => {
    let signal!: AbortSignal;
    let finish!: (text: string) => void;
    const { handlers, socket, sent } = harness({ call: (_input, given) => { signal = given!; return new Promise((resolve) => { finish = resolve; }); } });
    const pending = handlers.runTaskVaultTool(run());
    expect(signal.aborted).toBe(false);

    (socket as unknown as EventEmitter).emit("close");
    expect(signal.aborted).toBe(true);
    finish("late");
    await pending;
    expect(sent).toHaveLength(1);
    expect((socket as unknown as EventEmitter).listenerCount("close")).toBe(0);
  });

  it("says so on a daemon that runs no Tasks", async () => {
    const { handlers, sent } = harness(undefined);
    await handlers.runTaskVaultTool(run());
    expect(sent).toMatchObject([{ type: "taskVaultToolResult", ok: false }]);
  });
});

describe("contracts/vault/task (a Task worker and the primary)", () => {
  const directory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../contracts/vault/task");
  const files = readdirSync(directory).filter((name) => name.endsWith(".json")).sort().map((name) => ({ name, data: JSON.parse(readFileSync(path.join(directory, name), "utf8")) as { type: string } }));

  it.each(files)("$name parses with the daemon's schema and keeps every field", ({ name, data }) => {
    const parsed = (name.endsWith(".command.json") ? CommandEnvelopeSchema : EventEnvelopeVariantSchema).safeParse(data);
    expect(parsed.success, name).toBe(true);
    expect(parsed.data, name).toMatchObject(data);
  });

  it("covers the command and its answer", () => {
    expect(new Set(files.map(({ data }) => data.type))).toEqual(new Set(["runTaskVaultTool", "taskVaultToolResult"]));
  });
});
