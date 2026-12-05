import { afterEach, describe, expect, it } from "vitest";
import { ENV_TASK_ID, ENV_TASK_INBOX_KEY } from "./protocol.js";
import pickyTaskWorkerInbox, { registerWorkerInboxTools } from "./worker-inbox.js";

type Tool = { name: string; execute(id: string, params: unknown, signal: AbortSignal | undefined, onUpdate: undefined, ctx: unknown): Promise<{ content: Array<{ text: string }> }> };

describe("a scheduled job's inbox tools in its worker", () => {
  const saved = { id: process.env[ENV_TASK_ID], key: process.env[ENV_TASK_INBOX_KEY] };
  afterEach(() => {
    for (const [name, value] of [[ENV_TASK_ID, saved.id], [ENV_TASK_INBOX_KEY, saved.key]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("hand the call to the primary as the model made it and return its text", async () => {
    const calls: unknown[] = [];
    const tools = new Map<string, Tool>();
    registerWorkerInboxTools({ registerTool: (tool: Tool) => { tools.set(tool.name, tool); } } as never, { call: async (tool, callId, params) => { calls.push([tool, callId, params]); return "Left an inbox item inbox-9."; } });
    const result = await tools.get("inbox_post")!.execute("toolu_1", { title: "메일 특이사항 1건", key: "mail-watch" }, undefined, undefined, {});
    expect(calls).toEqual([["inbox_post", "toolu_1", { title: "메일 특이사항 1건", key: "mail-watch" }]]);
    expect(result.content).toEqual([{ type: "text", text: "Left an inbox item inbox-9." }]);
  });

  it("are none in a worker the primary gave no inbox key (the main agent's and meetings' Tasks), and both in a scheduled run", () => {
    const names: string[] = [];
    const pi = { registerTool: (tool: Tool) => { names.push(tool.name); } } as never;
    process.env[ENV_TASK_ID] = "task-1";
    delete process.env[ENV_TASK_INBOX_KEY];
    pickyTaskWorkerInbox(pi);
    expect(names).toEqual([]);

    process.env[ENV_TASK_INBOX_KEY] = "key-1";
    pickyTaskWorkerInbox(pi);
    expect(names.sort()).toEqual(["inbox", "inbox_post"]);
  });
});
