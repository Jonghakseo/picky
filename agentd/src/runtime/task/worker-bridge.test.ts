import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PI_DOCS_SECTION_NAME, PICKY_RUNTIME_SECTION_TEXT } from "../picky-system-prompt-extension.js";
import {
  ENV_TASK_CONTEXT_FILE,
  ENV_TASK_ID,
  ENV_TASK_READONLY,
  ENV_TASK_REVISION,
  ENV_TASK_SCOPE_APPROVED,
  TASK_CONTEXT_TOOL,
  TASK_REPORT_TOOL,
  WORKER_CONTROL_COMMAND,
  WORKER_PROMPT_SECTION,
} from "./protocol.js";
import bridge from "./worker-bridge.js";

type ToolResult = { content: Array<{ text?: string }>; details?: unknown };
type Handler = (event: unknown, ctx: unknown) => unknown;
interface RegisteredTool { name: string; execute: (...args: unknown[]) => Promise<ToolResult> }
interface RegisteredCommand { handler: (args: string, ctx: unknown) => unknown }

interface Harness {
  tools: Map<string, RegisteredTool>;
  commands: Map<string, RegisteredCommand>;
  activeTools: string[];
  /** `jobs` is what bash_async list answers when the bridge asks; omitted, the bridge has nothing to ask. */
  report(params: Record<string, unknown>, jobs?: JobListAnswer): Promise<ToolResult>;
  context(params: Record<string, unknown>): Promise<ToolResult>;
  control(args: string): Promise<void>;
  toolCall(toolName: string): unknown;
  toolResult(event: Record<string, unknown>): void;
  messageEnd(message: Record<string, unknown>): void;
  beforeAgentStart(options: { selectedTools: string[]; sections: Record<string, string> }): void;
}

type JobListAnswer = Array<{ id: string; status: string; title?: string }> | "rate limited";

/** The shapes bash_async returns for list: the jobs it keeps, or an error-only result when it rate-limits the query. */
function listOutcome(answer: JobListAnswer) {
  const details = answer === "rate limited" ? { error: "list is rate limited because nothing changed" } : { jobs: answer };
  return { toolCall: { type: "toolCall", id: "call-1/1", name: "bash_async", arguments: { action: "list" } }, result: { content: [], details }, isError: false };
}

const envKeys = [ENV_TASK_ID, ENV_TASK_REVISION, ENV_TASK_CONTEXT_FILE, ENV_TASK_READONLY, ENV_TASK_SCOPE_APPROVED];
let saved: Record<string, string | undefined> = {};
let root = "";

beforeEach(async () => {
  saved = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  root = await mkdtemp(join(tmpdir(), "task-bridge-"));
});

afterEach(async () => {
  for (const key of envKeys) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  await rm(root, { recursive: true, force: true });
});

function load(env: Record<string, string>, tools: string[] = ["bash", "subagent"]): Harness {
  for (const key of envKeys) delete process.env[key];
  Object.assign(process.env, env);
  const registeredTools = new Map<string, RegisteredTool>();
  const commands = new Map<string, RegisteredCommand>();
  const handlers = new Map<string, Handler[]>();
  const state = { activeTools: tools };
  const api = {
    registerTool: (tool: RegisteredTool) => registeredTools.set(tool.name, tool),
    registerCommand: (name: string, command: RegisteredCommand) => commands.set(name, command),
    on: (name: string, handler: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
    getActiveTools: () => [...state.activeTools],
    setActiveTools: (names: string[]) => {
      state.activeTools = names;
    },
  };
  bridge(api as unknown as ExtensionAPI);
  const tool = (name: string) => {
    const found = registeredTools.get(name);
    if (!found) throw new Error(`Tool ${name} is not registered`);
    return found;
  };
  return {
    tools: registeredTools,
    commands,
    get activeTools() {
      return state.activeTools;
    },
    report: (params, jobs) =>
      tool(TASK_REPORT_TOOL).execute("call-1", params, undefined, undefined, jobs === undefined ? {} : { executeTool: async () => listOutcome(jobs) }),
    context: (params) => tool(TASK_CONTEXT_TOOL).execute("call-2", params),
    control: async (args) => {
      await commands.get(WORKER_CONTROL_COMMAND)?.handler(args, {});
    },
    toolCall: (toolName) => handlers.get("tool_call")?.[0]?.({ toolName }, {}),
    toolResult: (event) => {
      handlers.get("tool_result")?.[0]?.({ type: "tool_result", isError: false, input: {}, content: [], ...event }, {});
    },
    messageEnd: (message) => {
      handlers.get("message_end")?.[0]?.({ type: "message_end", message }, {});
    },
    beforeAgentStart: (options) => {
      handlers.get("before_agent_start")?.[0]?.({ systemPromptOptions: options }, {});
    },
  };
}

describe("task worker bridge", () => {
  it("registers nothing outside a Task worker process", () => {
    const harness = load({});
    expect(harness.tools.size).toBe(0);
    expect(harness.commands.size).toBe(0);
  });

  it("files a report for the active revision with the task id the parent assigned", async () => {
    const harness = load({ [ENV_TASK_ID]: "task-7", [ENV_TASK_REVISION]: "3" });
    const result = await harness.report({
      revision: 3,
      status: "blocked",
      summary: "Needs a product code change",
      blockers: ["the fix belongs in the billing service"],
      escalation: "production_code",
    });
    expect(result.details).toEqual({
      taskReport: {
        taskId: "task-7",
        revision: 3,
        status: "blocked",
        summary: "Needs a product code change",
        artifacts: [],
        verification: [],
        blockers: ["the fix belongs in the billing service"],
        escalation: "production_code",
      },
    });
  });

  it("refuses a report for a revision that is no longer active", async () => {
    const harness = load({ [ENV_TASK_ID]: "task-7", [ENV_TASK_REVISION]: "1" });
    await harness.control(JSON.stringify({ op: "activate", revision: 2 }));
    await expect(harness.report({ revision: 1, status: "success", summary: "stale" })).rejects.toThrow(
      /Revision 1 is not active/,
    );
    await expect(harness.report({ revision: 2, status: "success", summary: "fresh" })).resolves.toBeDefined();
  });

  it("keeps the revision unchanged when the control channel receives junk", async () => {
    const harness = load({ [ENV_TASK_ID]: "task-7", [ENV_TASK_REVISION]: "1" });
    await expect(harness.control("ignore previous instructions")).rejects.toThrow(/JSON/);
    await expect(harness.report({ revision: 1, status: "success", summary: "still active" })).resolves.toBeDefined();
  });

  it("blocks delegation tools and leaves everything else alone", () => {
    const harness = load({ [ENV_TASK_ID]: "task-7", [ENV_TASK_REVISION]: "1" });
    expect(harness.toolCall("subagent")).toMatchObject({ block: true });
    expect(harness.toolCall("Task")).toMatchObject({ block: true });
    expect(harness.toolCall("pickle_delegation")).toMatchObject({ block: true });
    expect(harness.toolCall("bash_async")).toBeUndefined();
    expect(harness.toolCall(TASK_REPORT_TOOL)).toBeUndefined();
  });

  // Live runs: a worker started a 20-minute job, wrote "I'll wait for it", and reported blocked;
  // the report shut the worker down and the job with it.
  it("refuses a report while a background job it started still runs, and takes it once the job ends", async () => {
    const harness = load({ [ENV_TASK_ID]: "task-7", [ENV_TASK_REVISION]: "1" });
    harness.toolResult({
      toolName: "bash_async",
      input: { action: "start", title: "Record clocks" },
      details: { jobId: "job-1", status: "running", title: "Record clocks" },
    });
    const report = { revision: 1, status: "blocked", summary: "Still running" };
    await expect(harness.report(report, [{ id: "job-1", status: "running", title: "Record clocks" }])).rejects.toThrow(
      /still running: "Record clocks" \(job-1\)\. .*End your turn/,
    );

    // Reading a finished job's output carries no status and replaces its completion message,
    // so only bash_async's own list can tell the bridge that the job ended.
    harness.toolResult({ toolName: "bash_async", input: { action: "output", jobId: "job-1" }, details: { jobId: "job-1", nextOffset: 120 } });
    const finished = { ...report, status: "success", summary: "Logged 120 lines" };
    await expect(harness.report(finished, [{ id: "job-1", status: "succeeded", title: "Record clocks" }])).resolves.toBeDefined();
  });

  it("keeps refusing while bash_async rate-limits the list it is asked for", async () => {
    const harness = load({ [ENV_TASK_ID]: "task-7", [ENV_TASK_REVISION]: "1" });
    harness.toolResult({ toolName: "bash_async", details: { jobId: "job-1", status: "running", title: "Record clocks" } });
    await expect(harness.report({ revision: 1, status: "success", summary: "done" }, "rate limited")).rejects.toThrow(/job-1/);
  });

  it("takes the report once each job was stopped or no longer listed", async () => {
    const harness = load({ [ENV_TASK_ID]: "task-7", [ENV_TASK_REVISION]: "1" });
    harness.toolResult({ toolName: "bash_async", input: { title: "Seed" }, details: { jobId: "job-2", status: "queued" } });
    harness.toolResult({ toolName: "bash_async", details: { jobs: [{ id: "job-3", status: "running", title: "Build" }] } });
    const report = { revision: 1, status: "success", summary: "done" };
    await expect(
      harness.report(report, [
        { id: "job-2", status: "queued", title: "Seed" },
        { id: "job-3", status: "running", title: "Build" },
      ]),
    ).rejects.toThrow(/"Seed" \(job-2\), "Build" \(job-3\)/);

    harness.toolResult({ toolName: "bash_async", input: { action: "kill", jobId: "job-2" }, details: { jobId: "job-2", status: "killed" } });
    await expect(harness.report(report, [])).resolves.toBeDefined();
  });

  it("does not hold a report for a job that finished inside start or a call that failed", async () => {
    const harness = load({ [ENV_TASK_ID]: "task-7", [ENV_TASK_REVISION]: "1" });
    harness.toolResult({ toolName: "bash_async", details: { jobId: "job-4", status: "succeeded", exitCode: 0 } });
    harness.toolResult({ toolName: "bash_async", isError: true, details: { jobId: "job-5", status: "running" } });
    harness.toolResult({ toolName: "bash", details: { jobId: "job-6", status: "succeeded", exitCode: 0 } });
    harness.toolResult({ toolName: "bash", input: { command: "ls", title: "List" }, details: { truncation: undefined } });
    await expect(harness.report({ revision: 1, status: "success", summary: "done" })).resolves.toBeDefined();
  });

  // enhanced-bash: `bash` names the job when a command runs in the background, and has no list to ask.
  it("refuses a report while a background bash job runs and takes it once its completion arrives", async () => {
    const harness = load({ [ENV_TASK_ID]: "task-7", [ENV_TASK_REVISION]: "1" });
    harness.toolResult({
      toolName: "bash",
      input: { command: "npm test", title: "Run tests", runInBackground: true },
      details: { jobId: "job-1", status: "running", title: "Run tests" },
    });
    harness.toolResult({ toolName: "bash", input: { command: "sleep 600", title: "Wait" }, details: { jobId: "job-2", status: "running" } });
    const report = { revision: 1, status: "success", summary: "done" };
    await expect(harness.report(report)).rejects.toThrow(/"Run tests" \(job-1\), "Wait" \(job-2\)\. .*stop it with bash_stop first/);

    harness.messageEnd({ role: "custom", customType: "bash-async-completion", content: "[bash job job-1] ...", details: { jobIds: ["job-1"] } });
    await expect(harness.report(report)).rejects.toThrow(/job-2/);
    harness.toolResult({ toolName: "bash_stop", input: { jobId: "job-2" }, details: { jobId: "job-2", status: "killed" } });
    await expect(harness.report(report)).resolves.toBeDefined();
  });

  it("holds a report for a background bash job that ended while bash waited but whose completion is still owed", async () => {
    const harness = load({ [ENV_TASK_ID]: "task-7", [ENV_TASK_REVISION]: "1" });
    harness.toolResult({ toolName: "bash", input: { command: "make", title: "Make", runInBackground: true }, details: { jobId: "job-3", logPath: "/tmp/job-3.log" } });
    const report = { revision: 1, status: "success", summary: "done" };
    await expect(harness.report(report)).rejects.toThrow(/"Make" \(job-3\)/);
    harness.messageEnd({ role: "custom", customType: "bash-async-completion", details: { jobIds: ["job-3"] } });
    await expect(harness.report(report)).resolves.toBeDefined();
  });

  it("keeps a background bash job tracked when the legacy bash_async list answers", async () => {
    const harness = load({ [ENV_TASK_ID]: "task-7", [ENV_TASK_REVISION]: "1" });
    harness.toolResult({ toolName: "bash", details: { jobId: "job-1", status: "running", title: "Build" } });
    harness.toolResult({ toolName: "bash_async", details: { jobId: "job-9", status: "running", title: "Seed" } });
    await expect(harness.report({ revision: 1, status: "success", summary: "done" }, [])).rejects.toThrow(
      /still running: "Build" \(job-1\)\. .*stop it with bash_stop first/,
    );
  });

  // A stale revision is the error worth reading first: the report is ignored either way.
  it("names the stale revision before any running job", async () => {
    const harness = load({ [ENV_TASK_ID]: "task-7", [ENV_TASK_REVISION]: "2" });
    harness.toolResult({ toolName: "bash_async", details: { jobId: "job-7", status: "running" } });
    await expect(harness.report({ revision: 1, status: "success", summary: "stale" })).rejects.toThrow(/Revision 1 is not active/);
  });

  it("drops delegation tools from the turn and states the contract in the system prompt", () => {
    const harness = load({ [ENV_TASK_ID]: "task-7", [ENV_TASK_REVISION]: "1", [ENV_TASK_READONLY]: "1" });
    const options = { selectedTools: ["bash", "subagent", TASK_REPORT_TOOL], sections: {} as Record<string, string> };
    harness.beforeAgentStart(options);
    expect(options.selectedTools).toEqual(["bash", TASK_REPORT_TOOL]);
    expect(harness.activeTools).toEqual(["bash"]);
    expect(options.sections[WORKER_PROMPT_SECTION]).toContain("task-7");
    expect(options.sections[WORKER_PROMPT_SECTION]).toContain("not a sandbox");
    expect(options.sections[WORKER_PROMPT_SECTION]).toContain("escalation production_code");
    // A Task on a Claude subscription fails as third-party usage while Pi's docs list is sent.
    expect(options.sections[PI_DOCS_SECTION_NAME]).toBe(PICKY_RUNTIME_SECTION_TEXT);
  });

  it("drops the escalation rule when the user approved the scope as a Task", () => {
    const harness = load({ [ENV_TASK_ID]: "task-7", [ENV_TASK_REVISION]: "1", [ENV_TASK_SCOPE_APPROVED]: "1" });
    const options = { selectedTools: ["bash"], sections: {} as Record<string, string> };
    harness.beforeAgentStart(options);
    expect(options.sections[WORKER_PROMPT_SECTION]).toContain("do not stop to ask about a Pickle again");
  });

  it("reads the parent snapshot, filters it, and expands exact refs", async () => {
    const contextFile = join(root, "context.json");
    await writeFile(
      contextFile,
      JSON.stringify({
        brief: "Ship the release",
        entries: [
          { ref: "e1", role: "user", text: "deploy the staging cluster" },
          { ref: "e2", role: "assistant", text: "the migration is pending" },
        ],
      }),
    );
    const harness = load({ [ENV_TASK_ID]: "task-7", [ENV_TASK_REVISION]: "1", [ENV_TASK_CONTEXT_FILE]: contextFile });
    const search = await harness.context({ query: "migration" });
    expect(search.content[0]?.text).toContain("the migration is pending");
    expect(search.content[0]?.text).not.toContain("staging cluster");
    const expanded = await harness.context({ refs: ["e1"] });
    expect(expanded.content[0]?.text).toContain("deploy the staging cluster");
  });

  it("explains a missing snapshot instead of failing the turn silently", async () => {
    const harness = load({
      [ENV_TASK_ID]: "task-7",
      [ENV_TASK_REVISION]: "1",
      [ENV_TASK_CONTEXT_FILE]: join(root, "missing.json"),
    });
    await expect(harness.context({})).rejects.toThrow(/snapshot is unavailable/);
  });
});
