import { describe, expect, it } from "vitest";
import { TOOL_DISPLAY_DETAILS_MAX_LENGTH, toolDisplayDetails } from "./tool-display-details.js";

const parsed = (toolName: string, details: unknown) => {
  const encoded = toolDisplayDetails(toolName, details);
  return encoded === undefined ? undefined : JSON.parse(encoded);
};

describe("toolDisplayDetails", () => {
  it("keeps a background command's outcome but not the command Picky prefixed with its context", () => {
    expect(parsed("bash", {
      command: "export PICKY_CLI_CONTEXT='{\"bindingId\":\"x\"}'; ./setup.sh",
      cwd: "/Users/me/work", exitCode: 1, runtimeMs: 7523, fullOutputPath: "/tmp/pi-bash.log",
      truncation: { content: "copy of the output" },
    })).toEqual({ exitCode: 1, runtimeMs: 7523, fullOutputPath: "/tmp/pi-bash.log" });
  });

  it("keeps only the listed fields of each list item", () => {
    expect(parsed("todo_write", {
      tasks: [{ id: "task-1", content: "Ship", status: "completed", activeForm: "Shipping", notes: { private: true } }],
      summary: "남은 항목 (0개)",
    })).toEqual({ tasks: [{ id: "task-1", content: "Ship", status: "completed" }] });
    expect(parsed("subagent", { launches: [{ agent: "worker", runId: 3, batchId: "b1" }], projectAgentsDir: "/Users/me/.claude/agents" }))
      .toEqual({ launches: [{ agent: "worker", runId: 3 }] });
    expect(parsed("codemode", { calls: [{ id: "t/1", name: "mcp__slack__send", args: "{\"text\":\"hi\"}" }] }))
      .toEqual({ calls: [{ name: "mcp__slack__send" }] });
  });

  it("drops an edit diff that would pass the size bound and keeps the rest", () => {
    const diff = "+".repeat(TOOL_DISPLAY_DETAILS_MAX_LENGTH);
    expect(parsed("edit", { diff, firstChangedLine: 12 })).toEqual({ firstChangedLine: 12 });
    expect(parsed("edit", { diff })).toBeUndefined();
  });

  it("sends nothing for tools without listed fields or without details", () => {
    expect(toolDisplayDetails("read", { truncation: { content: "x" } })).toBeUndefined();
    expect(toolDisplayDetails("ask_user_question", { value: "answer" })).toBeUndefined();
    expect(toolDisplayDetails("bash", undefined)).toBeUndefined();
    expect(toolDisplayDetails(undefined, { exitCode: 1 })).toBeUndefined();
  });
});
