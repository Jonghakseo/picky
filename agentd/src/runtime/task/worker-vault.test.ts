import { afterEach, describe, expect, it } from "vitest";
import { PickyCliAbortedError, type sendCommand } from "../../cli/ws-client.js";
import { createPickyVaultTools } from "../picky-vault-extension.js";
import { ENV_TASK_ID, ENV_TASK_VAULT_KEY } from "./protocol.js";
import pickyTaskWorkerVault, { registerWorkerVaultTools, RemoteTaskVault, type TaskVaultRemote } from "./worker-vault.js";

type Tool = { name: string; description: string; parameters: unknown; execute(id: string, params: unknown, signal: AbortSignal | undefined, onUpdate: undefined, ctx: unknown): Promise<{ content: Array<{ text: string }> }> };

function register(remote: TaskVaultRemote) {
  const tools = new Map<string, Tool>();
  registerWorkerVaultTools({ registerTool: (tool: Tool) => { tools.set(tool.name, tool); } } as never, remote);
  return tools;
}

const connection = { url: "ws://127.0.0.1:1", token: "session-token" } as never;

describe("a Task worker's Vault tools", () => {
  const saved = { id: process.env[ENV_TASK_ID], key: process.env[ENV_TASK_VAULT_KEY] };
  afterEach(() => {
    for (const [name, value] of [[ENV_TASK_ID, saved.id], [ENV_TASK_VAULT_KEY, saved.key]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("are the three that need no browser tab, described and shaped as the main agent's own", () => {
    const tools = register({ call: async () => "" });
    expect([...tools.keys()].sort()).toEqual(["vault_http_request", "vault_list", "vault_run_command"]);
    const real = new Map(createPickyVaultTools({} as never, "picky").map((tool) => [tool.name, tool]));
    for (const [name, tool] of tools) {
      expect(tool.description).toBe(real.get(name)!.description);
      expect(tool.parameters).toEqual(real.get(name)!.parameters);
    }
  });

  it("hand the call to the primary as the model made it and return its text", async () => {
    const calls: unknown[] = [];
    const tools = register({ call: async (tool, callId, params, signal) => { calls.push([tool, callId, params, signal?.aborted]); return "Exit code 0."; } });
    const params = { item: "ElevenLabs", env: "ELEVENLABS_API_KEY", command: "python3 narrate.py" };
    const stop = new AbortController();
    const result = await tools.get("vault_run_command")!.execute("toolu_1", params, stop.signal, undefined, { hasUI: false });
    expect(calls).toEqual([["vault_run_command", "toolu_1", params, false]]);
    expect(result.content).toEqual([{ type: "text", text: "Exit code 0." }]);
  });

  it("register nothing in a worker the primary gave no key, and the three in one it did", () => {
    const names: string[] = [];
    const pi = { registerTool: (tool: Tool) => { names.push(tool.name); } } as never;
    process.env[ENV_TASK_ID] = "task-1";
    delete process.env[ENV_TASK_VAULT_KEY];
    pickyTaskWorkerVault(pi);
    expect(names).toEqual([]);

    process.env[ENV_TASK_VAULT_KEY] = "key-1";
    pickyTaskWorkerVault(pi);
    expect(names.sort()).toEqual(["vault_http_request", "vault_list", "vault_run_command"]);
  });
});

describe("the worker's call to the primary", () => {
  function remote(send: (command: Record<string, unknown>, options: { signal?: AbortSignal; timeoutMs?: number }) => unknown) {
    const sent: Array<{ command: Record<string, unknown>; timeoutMs?: number | undefined }> = [];
    const fake = (async (_connection: unknown, command: Record<string, unknown>, options: { matchEvent: (event: never, commandId: string) => unknown; signal?: AbortSignal; timeoutMs?: number }) => {
      sent.push({ command, timeoutMs: options.timeoutMs });
      const event = await send(command, options);
      // The real client only resolves with what `matchEvent` accepts for this command's id.
      expect(options.matchEvent({ type: "connectorAccess", commandId: "cmd" } as never, "cmd")).toBeNull();
      expect(options.matchEvent({ type: "taskVaultToolResult", commandId: "other" } as never, "cmd")).toBeNull();
      return options.matchEvent(event as never, (event as { commandId: string }).commandId);
    }) as unknown as typeof sendCommand;
    const vault = new RemoteTaskVault({ taskId: "task-1", key: "key-1", appSupportDir: "/support", loadConnection: async (dir) => { expect(dir).toBe("/support"); return connection; }, send: fake });
    return { vault, sent };
  }

  it("names the Task, its key, the call, the tool, and the arguments, and waits as long as a person may take to answer", async () => {
    const { vault, sent } = remote(() => ({ type: "taskVaultToolResult", commandId: "cmd", ok: true, text: "- Sentry API (token)" }));
    await expect(vault.call("vault_list", "toolu_1", {})).resolves.toBe("- Sentry API (token)");
    expect(sent[0]!.command).toEqual({ type: "runTaskVaultTool", taskId: "task-1", key: "key-1", callId: "toolu_1", tool: "vault_list", params: {} });
    expect(sent[0]!.timeoutMs).toBeGreaterThanOrEqual(60 * 60 * 1000);
  });

  it("fails with the primary's words when the tool refused", async () => {
    const { vault } = remote(() => ({ type: "taskVaultToolResult", commandId: "cmd", ok: false, errorMessage: "That credential is not available to you." }));
    await expect(vault.call("vault_http_request", "toolu_1", {})).rejects.toThrow("That credential is not available to you.");
  });

  it("gives up with the turn, and says the outcome is not known", async () => {
    const stop = new AbortController();
    let waiting!: () => void;
    const reached = new Promise<void>((resolve) => { waiting = resolve; });
    const { vault } = remote((_command, options) => new Promise((_resolve, reject) => {
      options.signal!.addEventListener("abort", () => reject(new PickyCliAbortedError("runTaskVaultTool")));
      waiting();
    }));
    const pending = vault.call("vault_run_command", "toolu_1", {}, stop.signal);
    await reached;
    stop.abort();
    await expect(pending).rejects.toThrow(/turn was stopped/);
  });
});
