import { describe, expect, it } from "vitest";
import { createMainDirectWorkExtension } from "./main-direct-work-extension.js";

type ToolResult = { toolName: string; input: Record<string, unknown>; content: { type: "text"; text: string }[]; isError: boolean; parentToolCallId?: string };
type Handler = (event: ToolResult) => { content: { type: "text"; text: string }[] } | undefined;

/** One main session as Pi drives it: `startRun` is `agent_start`, `finish` a tool call's `tool_result`. */
async function mainSession(taskAvailable: () => boolean = () => true) {
  const extension = createMainDirectWorkExtension(taskAvailable);
  const handlers = new Map<string, Handler>();
  const factory = typeof extension === "function" ? extension : extension.factory;
  await factory({ on: (event: string, handler: Handler) => handlers.set(event, handler) } as never);
  const finish = (toolName: string, input: Record<string, unknown> = {}, parentToolCallId?: string, isError = false): string => {
    const event: ToolResult = { toolName, input, content: [{ type: "text", text: "output" }], isError, ...(parentToolCallId ? { parentToolCallId } : {}) };
    const content = handlers.get("tool_result")?.(event)?.content ?? event.content;
    return content.map((part) => part.text).join("\n");
  };
  return { startRun: () => handlers.get("agent_start")?.({} as never), finish };
}

const bash = (command: string) => ["bash", { command }] as const;

describe("main direct work reminder", () => {
  it("keeps the tool output and adds the hand-off reminder to the fourth call of the main agent's own", async () => {
    const main = await mainSession();
    main.startRun();

    const first = [main.finish(...bash("ls /Applications")), main.finish("read", { path: "a" }), main.finish(...bash("grep -r x ."))];
    const fourth = main.finish(...bash("grep -r y ."));

    expect(first).toEqual(["output", "output", "output"]);
    expect(fourth).toContain("output\n");
    expect(fourth).toContain("create a Task");
    expect(main.finish(...bash("grep -r z ."))).toBe("output");
  });

  it("does not count calls a Task could not make: the picky CLI, questions, memory, Vault", async () => {
    const main = await mainSession();
    main.startRun();
    for (let call = 0; call < 3; call += 1) main.finish(...bash("ls"));

    const others = [
      main.finish(...bash("sleep 60; picky chrome take_snapshot 108 | head")),
      main.finish(...bash("picky device click 12")),
      main.finish("ask_user_question"),
      main.finish("memory_remember"),
      main.finish("vault_browser_fill"),
      main.finish("read", { path: "nested" }, "parent-call"),
    ];

    expect(others).toEqual(Array(6).fill("output"));
    expect(main.finish(...bash("ls"))).toContain("create a Task");
  });

  it("starts the count again with each run and after the work was handed to a Task", async () => {
    const main = await mainSession();
    main.startRun();
    for (let call = 0; call < 3; call += 1) main.finish(...bash("ls"));
    main.startRun();
    for (let call = 0; call < 3; call += 1) expect(main.finish(...bash("ls"))).toBe("output");
    main.finish("Task", { action: "create" });
    for (let call = 0; call < 3; call += 1) expect(main.finish(...bash("ls"))).toBe("output");

    expect(main.finish(...bash("ls"))).toContain("create a Task");
  });

  it("keeps the count when the Task call handed nothing over: list, detail, stop, or a create that failed", async () => {
    const main = await mainSession();
    main.startRun();
    for (let call = 0; call < 3; call += 1) main.finish(...bash("ls"));

    main.finish("Task", { action: "list" });
    main.finish("Task", { action: "detail", taskId: "t1" });
    main.finish("Task", { action: "stop", taskId: "t1" });
    main.finish("Task", { task: "" }, undefined, true);

    expect(main.finish(...bash("ls"))).toContain("create a Task");
  });

  it("starts the count again when work is added to a Task with revise or resume", async () => {
    const main = await mainSession();
    main.startRun();
    for (let call = 0; call < 3; call += 1) main.finish(...bash("ls"));
    main.finish("Task", { action: "revise", taskId: "t1", task: "also check y" });
    for (let call = 0; call < 3; call += 1) main.finish(...bash("ls"));
    main.finish("Task", { action: "resume", taskId: "t1" });

    expect(main.finish(...bash("ls"))).toBe("output");
  });

  it("says nothing while the Task tool is turned off", async () => {
    const main = await mainSession(() => false);
    main.startRun();

    const results = Array.from({ length: 8 }, () => main.finish(...bash("ls")));

    expect(results).toEqual(Array(8).fill("output"));
  });
});
