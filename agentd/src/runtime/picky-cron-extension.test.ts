import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPickyCronExtension, cronExtensions } from "./picky-cron-extension.js";
import { isReplacedExtensionPath } from "./replaced-extensions.js";

let agentDir: string;
beforeEach(async () => { agentDir = await mkdtemp(path.join(tmpdir(), "picky-cron-tool-")); });
afterEach(async () => { await rm(agentDir, { recursive: true, force: true, maxRetries: 5 }); });

async function tool(): Promise<ToolDefinition> {
  const tools: ToolDefinition[] = [];
  const [extension] = cronExtensions(agentDir, "win32");
  const { factory } = extension as { factory: (pi: ExtensionAPI) => void | Promise<void> };
  await factory({ registerTool: (registered: ToolDefinition) => tools.push(registered), registerCommand: () => undefined, on: () => undefined } as unknown as ExtensionAPI);
  return tools[0]!;
}

describe("the cron tool", () => {
  it("is Picky's own on Windows and the package's elsewhere, never both", () => {
    expect([cronExtensions(agentDir, "win32").length, cronExtensions(agentDir, "darwin").length]).toEqual([1, 0]);
    const entry = "C:\\Users\\me\\.pi\\agent\\npm\\node_modules\\@ryan_nookpi\\pi-extension-cron\\index.ts";
    expect([isReplacedExtensionPath(entry, "win32"), isReplacedExtensionPath(entry, "darwin")]).toEqual([true, false]);
  });

  it("puts a job into the store the Host schedules, and fails for a command it cannot do", async () => {
    const cron = await tool();
    const ctx = { cwd: agentDir, sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined } };
    const call = (command: string) => cron.execute("1", { command }, undefined, undefined, ctx as never);
    expect(cron.name).toBe("cron");
    await call('cron upsert --name a --kind cron --schedule "0 9 * * *" -- Text');
    expect(JSON.parse(await readFile(path.join(agentDir, "cron", "jobs.json"), "utf8"))).toMatchObject({ version: 2, jobs: [{ id: "a" }] });
    await expect(call("cron bogus")).rejects.toThrow("Unknown subcommand");
    await expect(call("cron remove b")).rejects.toThrow("not found");
  });

  it("says in the app's language at a new session which jobs keep failing, and not again after a reload", async () => {
    await mkdir(path.join(agentDir, "cron"), { recursive: true });
    await writeFile(path.join(agentDir, "cron", "jobs.json"), JSON.stringify({ version: 2, jobs: [{ id: "a", name: "a", enabled: true, kind: "cron", promptFile: "x", lastExitCode: 2 }], history: [] }));
    let started: ((event: { reason: string }, ctx: unknown) => Promise<void>) | undefined;
    const { factory } = createPickyCronExtension(agentDir, () => "ko") as unknown as { factory: (pi: unknown) => void };
    factory({ registerTool: () => undefined, registerCommand: () => undefined, on: (_name: string, handler: typeof started) => { started = handler; } });
    const notify = vi.fn();
    const ctx = { cwd: agentDir, hasUI: true, ui: { notify }, sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined } };
    await started!({ reason: "startup" }, ctx);
    await started!({ reason: "reload" }, ctx);
    expect(notify.mock.calls).toEqual([["확인이 필요한 예약 작업 1건\n- a: 실행 실패 (exit 2)\n자세히 보기: cron list · cron history", "warning"]]);
  });
});
