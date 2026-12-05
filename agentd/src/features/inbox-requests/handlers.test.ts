import { EventEmitter } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { WebSocket } from "ws";
import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "../../protocol-base.js";
import { CommandEnvelopeSchema, EventEnvelopeVariantSchema } from "../../protocol.js";
import type { EventPayload } from "../slice-contract.js";
import { taskInboxCommandHandlers, type TaskInboxPort } from "./handlers.js";

function run(overrides: Record<string, unknown> = {}) {
  const parsed = CommandEnvelopeSchema.parse({ protocolVersion: PROTOCOL_VERSION, id: "cmd-1", type: "runTaskInboxTool", taskId: "task-1", key: "key-1", callId: "call-1", tool: "inbox", ...overrides });
  if (parsed.type !== "runTaskInboxTool") throw new Error("Expected runTaskInboxTool");
  return parsed;
}

function harness(taskInbox: TaskInboxPort | undefined) {
  const socket = new EventEmitter() as unknown as WebSocket;
  const sent: EventPayload[] = [];
  const handlers = taskInboxCommandHandlers({ socket, taskInbox, send: (_socket, event) => { sent.push(event); } });
  return { handlers, sent };
}

describe("a scheduled job's inbox tool call", () => {
  it("is run by the primary and answered with the tool's text, or with why it failed", async () => {
    const ok = harness({ call: async (input) => `ran ${input.tool} for ${input.taskId}` });
    await ok.handlers.runTaskInboxTool(run({ params: { action: "list" } }));
    expect(ok.sent).toEqual([{ type: "taskInboxToolResult", commandId: "cmd-1", ok: true, text: "ran inbox for task-1" }]);

    const refused = harness({ call: async () => { throw new Error("This run cannot use the Picky inbox right now."); } });
    await refused.handlers.runTaskInboxTool(run());
    expect(refused.sent).toEqual([{ type: "taskInboxToolResult", commandId: "cmd-1", ok: false, errorMessage: "This run cannot use the Picky inbox right now." }]);
  });

  it("says so on a daemon that runs no scheduled jobs", async () => {
    const { handlers, sent } = harness(undefined);
    await handlers.runTaskInboxTool(run());
    expect(sent).toMatchObject([{ type: "taskInboxToolResult", ok: false }]);
  });
});

describe("contracts/inbox-task (a scheduled job's worker and the primary)", () => {
  const directory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../contracts/inbox-task");
  const files = readdirSync(directory).filter((name) => name.endsWith(".json")).sort().map((name) => ({ name, data: JSON.parse(readFileSync(path.join(directory, name), "utf8")) as { type: string } }));

  it.each(files)("$name parses with the daemon's schema and keeps every field", ({ name, data }) => {
    const parsed = (name.endsWith(".command.json") ? CommandEnvelopeSchema : EventEnvelopeVariantSchema).safeParse(data);
    expect(parsed.success, name).toBe(true);
    expect(parsed.data, name).toMatchObject(data);
  });

  it("covers the command and its answer", () => {
    expect(new Set(files.map(({ data }) => data.type))).toEqual(new Set(["runTaskInboxTool", "taskInboxToolResult"]));
  });
});
