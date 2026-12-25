/** How the Pi CLI, a program of its own, ends a command: its own bundled bash tool in its own process, with Picky's extension loaded. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { isPidAlive } from "../platform/process-control.js";
import { spawn } from "../platform/spawn.js";
import { resolveBundledPiCliEntry } from "./bundled-pi-cli.js";
import { pickySystemPromptExtensionPath } from "./picky-system-prompt-extension.js";
import { resolveBridgePath } from "./task/rpc-worker.js";

let folder: string;
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), "picky-cli-shell-")); });
afterEach(async () => { await rm(folder, { recursive: true, force: true, maxRetries: 5 }); });

it.each([["subagents and headless runs", pickySystemPromptExtensionPath], ["Tasks", resolveBridgePath]])("ends what a command started in a shell of its own, for %s", async (_name, extension) => {
  const node = process.execPath.replaceAll("\\", "/");
  const command = `bash -c '"${node}" -e "console.log(\\"pid=\\" + process.pid + \\";\\"); setInterval(() => {}, 1000)"; true'`;
  const program = join(folder, "run.mjs");
  await writeFile(program, `
    const { createBashToolDefinition } = await import(${JSON.stringify(pathToFileURL(join(resolveBundledPiCliEntry(), "..", "index.js")).href)});
    const { default: extension } = await import(${JSON.stringify(pathToFileURL(extension()).href)});
    const pi = new Proxy(() => pi, { get: (_target, name) => (name === "then" ? undefined : pi) });
    try { extension(pi); } catch {}
    const abort = new AbortController();
    const tool = createBashToolDefinition(process.cwd());
    const update = (value) => { const pid = /pid=(\\d+);/.exec(JSON.stringify(value))?.[1]; if (pid) { console.log("pid", pid); abort.abort(); } };
    await tool.execute("call", { command: ${JSON.stringify(command)} }, abort.signal, update, undefined).catch((error) => console.log(error.message));
  `);
  const child = spawn(process.execPath, ["--import", "tsx", program], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout!.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr!.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  await new Promise((resolve) => child.once("close", resolve));
  expect(output).toMatch(/pid \d+[\s\S]*aborted/i);
  await expect.poll(() => isPidAlive(Number(/pid (\d+)/.exec(output)![1])), { timeout: 10_000 }).toBe(false);
}, 60_000);
