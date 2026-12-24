import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { BUNDLED_PI_BIN_ENV, bundledPiWrapperPath, installBundledPiCli, SUBAGENT_PI_BIN_ENV, useBundledPiForSubagents } from "./bundled-pi-cli.js";
import { homeVariables } from "../__tests__/test-home.js";
import { isExecutableFile } from "../platform/find-executable.js";
import { nodeLauncherCommand } from "../platform/node-launcher.js";
import { execFile } from "../platform/spawn.js";
import { PICKY_RUNTIME_SECTION_TEXT } from "./picky-system-prompt-extension.js";

// Vitest has no import.meta.resolve, so tests point at the installed SDK CLI directly.
const sdkCli = join(process.cwd(), "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js");
const piAiEntry = join(process.cwd(), "node_modules", "@earendil-works", "pi-ai", "dist", "index.js");

/** A provider that writes each request's system text to a file instead of calling a service. */
const recordingProvider = (recordPath: string) => `
import { appendFileSync } from "node:fs";
import { createAssistantMessageEventStream } from ${JSON.stringify(pathToFileURL(piAiEntry).href)};
export default function (pi) {
  pi.registerProvider("picky-recording", {
    baseUrl: "http://127.0.0.1:1", apiKey: "offline", api: "picky-recording-api",
    models: [{ id: "offline", name: "Offline", reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }],
    streamSimple(model, context) {
      const system = context.messages.filter((m) => m.role === "system").flatMap((m) => [
        typeof m.content === "string" ? m.content : m.content.map((part) => part.text ?? "").join(""),
        ...Object.values(m.sections ?? {}),
      ]).join("\\n");
      appendFileSync(${JSON.stringify(recordPath)}, JSON.stringify(system) + "\\n");
      const stream = createAssistantMessageEventStream();
      const message = { role: "assistant", content: [{ type: "text", text: "done" }], api: model.api, provider: model.provider, model: model.id,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "stop", timestamp: Date.now() };
      stream.push({ type: "start", partial: message });
      queueMicrotask(() => { stream.push({ type: "done", reason: "stop", message }); stream.end(); });
      return stream;
    },
  });
}
`;

const execFileAsync = promisify(execFile);
/** What a job or a subagent gets at least. Windows programs need `SystemRoot`. */
const baseEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) };

describe("installBundledPiCli", () => {
  it("writes an executable wrapper that runs the bundled Pi CLI with the given Node", async () => {
    const appSupportDir = await mkdtemp(join(tmpdir(), "picky-pi-cli-"));
    try {
      const env: NodeJS.ProcessEnv = {};
      const wrapper = await installBundledPiCli({ appSupportDir: join(appSupportDir, "with ' quote"), env, cliEntry: sdkCli });

      expect(env[BUNDLED_PI_BIN_ENV]).toBe(wrapper);
      expect(isExecutableFile(wrapper)).toBe(true);
      // Cron runs exactly this: the wrapper path with Pi CLI arguments.
      const { stdout } = await execFileAsync(wrapper, ["--version"]);
      expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    } finally {
      await rm(appSupportDir, { recursive: true, force: true });
    }
  });

  // Cron's LaunchAgent and subagents run outside agentd's own credential setup; the wrapper has to name the file.
  it("runs with Picky's credential file instead of the agent directory's", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-pi-cli-"));
    try {
      const appSupportDir = join(root, "support");
      const agentDir = join(root, "agent");
      await mkdir(join(appSupportDir, "Auth"), { recursive: true });
      await mkdir(agentDir, { recursive: true });
      await writeFile(join(appSupportDir, "Auth", "auth.json"), JSON.stringify({ groq: { type: "api_key", key: "gsk-picky" } }));
      const wrapper = await installBundledPiCli({ appSupportDir, env: {}, cliEntry: sdkCli, extensionPaths: [] });

      // The agent directory has no credentials at all, so any listed model came from Picky's file.
      const { stdout } = await execFileAsync(wrapper, ["--list-models"], {
        env: { ...baseEnv, ...homeVariables(root), PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
      });

      expect(stdout).toMatch(/^groq\s/m);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Cron jobs and subagents run Pi through this wrapper; a Claude subscription rejects Pi's own docs list.
  it("runs every request with Picky's prompt section instead of Pi's documentation list", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-pi-cli-"));
    try {
      const agentDir = join(root, "agent");
      await mkdir(agentDir, { recursive: true });
      const recordPath = join(root, "requests.jsonl");
      const providerPath = join(root, "recording-provider.mjs");
      await writeFile(providerPath, recordingProvider(recordPath));
      const wrapper = await installBundledPiCli({ appSupportDir: join(root, "support"), env: {}, cliEntry: sdkCli });

      const run = execFileAsync(wrapper, ["-p", "--no-session", "--extension", providerPath, "--model", "picky-recording/offline", "hi"], {
        cwd: root,
        env: { ...baseEnv, ...homeVariables(root), PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
        timeout: 60_000,
      });
      // Print mode also reads piped stdin; Cron and subagents give it none.
      run.child.stdin?.end();
      await run;

      const sent = (await readFile(recordPath, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as string);
      expect(sent.length).toBeGreaterThan(0);
      expect(sent[0]).toContain(PICKY_RUNTIME_SECTION_TEXT);
      expect(sent[0]).not.toContain("docs/extensions.md");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 90_000);

  // The Cron daemon starts one fixed command for a user or project job. That one goes to a Task worker; nothing else does.
  it.each([...new Set([process.platform, "win32" as const])])("hands the Cron daemon's headless job run to the job runner, and runs Pi for every other call (%s wrapper)", async (platform) => {
    const root = await mkdtemp(join(tmpdir(), "picky-pi-cli-"));
    try {
      const appSupportDir = join(root, "support with ' quote");
      const fakeCli = join(root, "cli.js");
      const fakeRunner = join(root, "runner.js");
      await writeFile(fakeCli, "console.log(JSON.stringify({ ran: 'pi', args: process.argv.slice(2) }))\n");
      await writeFile(fakeRunner, "console.log(JSON.stringify({ ran: 'runner', args: process.argv.slice(2), appSupportDir: process.env.PICKY_APP_SUPPORT_DIR, fallback: process.env.PICKY_CRON_FALLBACK_BIN }))\n");
      const wrapper = await installBundledPiCli({ appSupportDir, env: {}, cliEntry: fakeCli, cronRunnerEntry: fakeRunner, extensionPaths: [], platform });
      const [program, ...programArgs] = nodeLauncherCommand(wrapper) ?? [wrapper];
      const env = baseEnv;
      const run = async (args: string[], extraEnv: NodeJS.ProcessEnv = {}) => JSON.parse((await execFileAsync(program!, [...programArgs, ...args], { env: { ...env, ...extraEnv } })).stdout) as Record<string, unknown>;
      const jobRun = ["-p", "--session", "/Users/me/.pi/agent/cron/runs/daily-backup/2026-11-16T01-31-50-943Z.session.jsonl", "@/Users/me/.pi/agent/cron/runs/daily-backup/run.prompt.md"];

      expect(await run(jobRun)).toEqual({ ran: "runner", args: jobRun, appSupportDir, fallback: wrapper });
      // A job with a model of its own (cron 0.8.0+) puts `--model <id>` before the prompt.
      const modelJobRun = [...jobRun.slice(0, 3), "--model", "anthropic/claude-haiku-5-5:low", jobRun[3]!];
      expect(await run(modelJobRun)).toEqual({ ran: "runner", args: modelJobRun, appSupportDir, fallback: wrapper });
      // The runner's own way back to a plain Pi.
      expect(await run(jobRun, { PICKY_CRON_DIRECT: "1" })).toEqual({ ran: "pi", args: jobRun });
      expect(await run(modelJobRun, { PICKY_CRON_DIRECT: "1" })).toEqual({ ran: "pi", args: modelJobRun });
      // Any other flag in that place, or an empty model, is not the daemon's call.
      for (const other of [
        [...jobRun.slice(0, 3), "--thinking", "high", jobRun[3]!],
        [...jobRun.slice(0, 3), "--model", "", jobRun[3]!],
        [...jobRun.slice(0, 3), "--model", jobRun[3]!],
        [...jobRun, "--model", "anthropic/claude-haiku-5-5"],
      ]) expect(await run(other)).toEqual({ ran: "pi", args: other });
      // A session job the daemon reopens, and a subagent's print run with a transcript of its own.
      const sessionJob = ["--mode", "rpc", "--session", "/Users/me/.pi/agent/sessions/a.jsonl"];
      expect(await run(sessionJob)).toEqual({ ran: "pi", args: sessionJob });
      const subagent = ["-p", "--session", "/Users/me/.pi/agent/sessions/subagent.jsonl", "@/tmp/prompt.md"];
      expect(await run(subagent)).toEqual({ ran: "pi", args: subagent });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rewrites the wrapper in place so the LaunchAgent path survives an app update", async () => {
    const appSupportDir = await mkdtemp(join(tmpdir(), "picky-pi-cli-"));
    try {
      const fakeCli = join(appSupportDir, "cli.js");
      await writeFile(fakeCli, "console.log('new build')\n");
      const first = await installBundledPiCli({ appSupportDir, env: {}, cliEntry: sdkCli });
      const second = await installBundledPiCli({ appSupportDir, env: {}, cliEntry: fakeCli });

      expect(second).toBe(first);
      const { stdout } = await execFileAsync(second, []);
      expect(stdout.trim()).toBe("new build");
    } finally {
      await rm(appSupportDir, { recursive: true, force: true });
    }
  });

  it("fails without writing a wrapper when the CLI entry is missing", async () => {
    const appSupportDir = await mkdtemp(join(tmpdir(), "picky-pi-cli-"));
    try {
      await expect(installBundledPiCli({ appSupportDir, env: {}, cliEntry: join(appSupportDir, "missing.js") })).rejects.toThrow();
      await expect(stat(bundledPiWrapperPath(appSupportDir))).rejects.toThrow();
    } finally {
      await rm(appSupportDir, { recursive: true, force: true });
    }
  });
});

describe("useBundledPiForSubagents", () => {
  it("points subagents at the wrapper once it exists", () => {
    const env: NodeJS.ProcessEnv = { [BUNDLED_PI_BIN_ENV]: "/support/bin/picky-pi" };
    useBundledPiForSubagents(env, () => false);
    expect(env[SUBAGENT_PI_BIN_ENV]).toBeUndefined();

    useBundledPiForSubagents(env, () => true);
    expect(env[SUBAGENT_PI_BIN_ENV]).toBe("/support/bin/picky-pi");
  });

  it("keeps a Pi the user chose for subagents", () => {
    const env: NodeJS.ProcessEnv = { [BUNDLED_PI_BIN_ENV]: "/support/bin/picky-pi", [SUBAGENT_PI_BIN_ENV]: "/opt/pi/bin/pi" };
    useBundledPiForSubagents(env, () => true);
    expect(env[SUBAGENT_PI_BIN_ENV]).toBe("/opt/pi/bin/pi");
  });
});
