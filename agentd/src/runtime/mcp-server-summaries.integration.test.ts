import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAssistantMessageEventStream, getSystemMessageText, type AssistantMessage } from "@earendil-works/pi-ai";
import { createAgentSessionFromServices, createAgentSessionServices, SettingsManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { mcpServerSummariesPath } from "./mcp-server-summaries.js";
import { PiSdkRuntime } from "./pi-sdk-runtime.js";
import type { RuntimeSessionHandle } from "./types.js";

// Real Pi sessions in PiSdkRuntime with a real stdio MCP server that is slow to connect, as a remote server is
// after a daemon starts. The head of what the provider is sent must not depend on whether the server has connected
// yet. Since Pi 1.10.0 a connecting server is a pending namespace, listed as connecting in the `codemode` section; once
// it has connected the line loses that mark, and Pi appends the changed section to the conversation once. The summary
// it carries is the one the head already had.

const echoServer = fileURLToPath(new URL("./fixtures/mcp-echo-server.mjs", import.meta.url));
const INSTRUCTIONS = "Docs server: search and read the team handbook.\nSecond line the summary leaves out.";
const CONNECTING = "(connecting: its tools are not listed yet; a call to one by name waits for it)";
const BARE = `- mcp__docs ${CONNECTING}\n`;
const SUMMARIZED = `- mcp__docs ${CONNECTING}: Docs server: search and read the team handbook.\n`;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
});

/** A file the echo server waits for before it answers `initialize`: the test decides when it connects. */
async function connectGate(name: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "picky-mcp-gate-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return join(dir, name);
}

async function home(servers: Record<string, unknown>) {
  const root = await mkdtemp(join(tmpdir(), "picky-mcp-summaries-"));
  cleanups.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));
  const agentDir = join(root, "home/.pi/agent");
  await mkdir(agentDir, { recursive: true });
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("PI_OFFLINE", "1");
  await writeFile(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: servers }));
  return { root, agentDir };
}

/** One Pickle on its own daemon: a new runtime, as after Picky restarts or a sleeping Pickle wakes. */
async function pickle(at: { root: string; agentDir: string }, sessionId: string) {
  /** The system prompt at the head of each request, and the later system messages that followed it. */
  const requests: Array<{ head: string; later: string[] }> = [];
  let session!: AgentSession;
  const runtime = new PiSdkRuntime({
    agentDir: at.agentDir,
    mcpTarget: "pickle",
    asyncProviderPaths: [],
    asyncProvidersQualified: false,
    modelPattern: "mcp-offline/finite",
    createServices: (options) => createAgentSessionServices({ ...options, settingsManager: SettingsManager.inMemory({ packages: [], retry: { enabled: false }, compaction: { enabled: false, keepRecentTokens: 1, reserveTokens: 100 } }) }),
    createSessionFromServices: async (options) => { const result = await createAgentSessionFromServices({ ...options, noTools: "builtin" }); session = result.session; return result; },
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: [(pi) => {
      pi.registerProvider("mcp-offline", { baseUrl: "http://127.0.0.1:1", apiKey: "offline", api: "mcp-offline", models: [{ id: "finite", name: "Finite", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }], streamSimple(model, context) {
        const system = context.messages.flatMap((message) => (message.role === "system" ? [getSystemMessageText(message)] : []));
        requests.push({ head: system[0] ?? "", later: system.slice(1) });
        const stream = createAssistantMessageEventStream();
        const message: AssistantMessage = { role: "assistant", content: [{ type: "text", text: "Finite reply" }], api: model.api, provider: model.provider, model: model.id, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() };
        queueMicrotask(() => {
          stream.push({ type: "start", partial: message });
          stream.push({ type: "done", reason: "stop", message });
          stream.end();
        });
        return stream;
      } });
    }] },
  });
  const handle: RuntimeSessionHandle = await runtime.prewarm({ cwd: at.root, sessionId });
  cleanups.push(async () => { await handle.dispose?.(); });
  return {
    handle,
    requests,
    turn: async (text: string) => {
      const before = requests.length;
      await handle.followUp({ text, imagePaths: [] });
      await vi.waitFor(() => expect(requests.length).toBeGreaterThan(before));
      await vi.waitFor(() => expect(handle.isStreaming).toBe(false));
      return requests.at(-1)!;
    },
    connected: (tool: string) => vi.waitFor(() => expect(session.getAllTools().map((info) => info.name)).toContain(tool), { timeout: 15_000 }),
  };
}

it("gives a later session the same system prompt before and after a slow MCP server connects", async () => {
  const gate = await connectGate("docs");
  const at = await home({ docs: { command: process.execPath, args: [echoServer, "docs", INSTRUCTIONS, gate] } });

  // The first session ever has nothing remembered: its line gains the summary once the server has connected.
  const first = await pickle(at, "pickle-1");
  const early = await first.turn("one");
  expect(early.head).toContain(BARE);
  await writeFile(gate, "");
  await first.connected("mcp__docs__echo");
  await first.turn("two");
  expect(JSON.parse(await readFile(mcpServerSummariesPath(at.agentDir), "utf8"))).toMatchObject({ servers: { docs: { summary: "Docs server: search and read the team handbook." } } });
  await first.handle.dispose?.();
  await rm(gate, { force: true });

  // Every session after it starts with the summary, while the server is still connecting.
  const second = await pickle(at, "pickle-2");
  const beforeConnect = await second.turn("one");
  expect(beforeConnect.head).toContain(SUMMARIZED);
  await writeFile(gate, "");
  await second.connected("mcp__docs__echo");
  const afterConnect = await second.turn("two");
  expect(afterConnect.head).toBe(beforeConnect.head);
  // The one appended update lists the connected server, no longer connecting, with the same summary.
  expect(afterConnect.later).toHaveLength(1);
  expect(afterConnect.later[0]).toContain("- mcp__docs: Docs server: search and read the team handbook.\n");
}, 60_000);

it("leaves an entry with its own description alone, and forgets a summary when the entry points elsewhere", async () => {
  const at = await home({
    docs: { command: process.execPath, args: [echoServer, "docs", INSTRUCTIONS, "0"], description: "The handbook, in my words." },
    wiki: { command: process.execPath, args: [echoServer, "wiki", "Wiki server: pages and history.", "0"] },
  });
  const first = await pickle(at, "pickle-1");
  await first.connected("mcp__docs__echo");
  await first.connected("mcp__wiki__echo");
  const listed = await first.turn("one");
  // Both servers connected before the first turn, so the codemode section lists them.
  expect(listed.head).toContain("- mcp__docs: The handbook, in my words.\n");
  expect(listed.head).toContain("- mcp__wiki: Wiki server: pages and history.\n");
  const remembered = JSON.parse(await readFile(mcpServerSummariesPath(at.agentDir), "utf8")) as { servers: Record<string, unknown> };
  expect(Object.keys(remembered.servers)).toEqual(["wiki"]);
  await first.handle.dispose?.();

  // The same name now starts another server, slow to connect: the old summary must not describe it.
  const wikiGate = await connectGate("wiki");
  await writeFile(join(at.agentDir, "mcp.json"), JSON.stringify({ mcpServers: { wiki: { command: process.execPath, args: [echoServer, "wiki", "Another server altogether.", wikiGate] } } }));
  const second = await pickle(at, "pickle-2");
  expect((await second.turn("one")).head).toContain(`- mcp__wiki ${CONNECTING}\n`);
}, 60_000);
