import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { createAgentSessionFromServices, createAgentSessionServices, SettingsManager, type AgentSession, type AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { PiSdkRuntime } from "./pi-sdk-runtime.js";
import type { ThinkingLevel } from "./types.js";

// The user's global Pi settings: a long idle timeout and a slow, persistent retry policy.
const USER_SETTINGS = { packages: [], httpIdleTimeoutMs: 180_000, retry: { enabled: true, baseDelayMs: 3_000, maxRetries: 15 }, compaction: { enabled: false } };

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.unstubAllEnvs(); });

/** Runs one prompt through a real Pi session and records what Pi handed the provider and its retry events. */
async function fixture(options: { mainAgent: boolean; thinkingLevel?: ThinkingLevel; failFirst?: boolean }) {
  const root = await mkdtemp(join(tmpdir(), "picky-net-policy-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const agentDir = join(root, "home/.pi/agent"); await mkdir(agentDir, { recursive: true });
  const settingsPath = join(agentDir, "settings.json");
  await writeFile(settingsPath, JSON.stringify(USER_SETTINGS));
  vi.stubEnv("HOME", join(root, "home")); vi.stubEnv("PI_CODING_AGENT_DIR", agentDir); vi.stubEnv("PI_OFFLINE", "1");
  const timeouts: Array<number | undefined> = [];
  const cacheRetentions: Array<string | undefined> = [];
  const retries: Array<Extract<AgentSessionEvent, { type: "auto_retry_start" }>> = [];
  let session!: AgentSession;
  const runtime = new PiSdkRuntime({
    agentDir, modelPattern: "net-offline/reasoner", thinkingLevel: options.thinkingLevel ?? "medium",
    ...(options.mainAgent ? { mainAgentNetworkPolicy: true, longPromptCacheRetention: true } : {}),
    createServices: (serviceOptions) => createAgentSessionServices({ ...serviceOptions, settingsManager: SettingsManager.create(root, agentDir) }),
    createSessionFromServices: async (sessionOptions) => {
      const result = await createAgentSessionFromServices({ ...sessionOptions, noTools: "builtin" });
      session = result.session;
      session.subscribe((event) => {
        if (event.type !== "auto_retry_start") return;
        retries.push(event);
        setTimeout(() => session.abortRetry(), 0);
      });
      return result;
    },
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: [(pi) => {
      pi.registerProvider("net-offline", { baseUrl: "http://127.0.0.1:1", apiKey: "offline", api: "net-offline", models: [{ id: "reasoner", name: "Reasoner", reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }], streamSimple(model, _context, streamOptions) {
        timeouts.push(streamOptions?.timeoutMs);
        cacheRetentions.push(streamOptions?.cacheRetention);
        const failed = options.failFirst === true && timeouts.length === 1;
        const stream = createAssistantMessageEventStream();
        const message: AssistantMessage = { role: "assistant", content: [{ type: "text", text: "ok" }], api: model.api, provider: model.provider, model: model.id, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: failed ? "error" : "stop", ...(failed ? { errorMessage: "WebSocket error" } : {}), timestamp: Date.now() };
        stream.push({ type: "start", partial: message });
        if (failed) stream.push({ type: "error", reason: "error", error: message });
        else stream.push({ type: "done", reason: "stop", message });
        stream.end(); return stream;
      } });
    }] },
  });
  const handle = await runtime.prewarm({ sessionId: options.mainAgent ? "picky" : "session-pickle", cwd: root });
  cleanups.push(async () => { await handle.dispose?.(); });
  const prompt = async () => { await session.prompt("hello"); };
  return { session, timeouts, retries, cacheRetentions, prompt, userSettingsFile: () => readFile(settingsPath, "utf8") };
}

it("gives the main agent a 30 s stream idle timeout and a short retry policy without editing the user's Pi settings", async () => {
  const main = await fixture({ mainAgent: true, failFirst: true });
  await main.prompt();

  expect(main.timeouts[0]).toBe(30_000);
  expect(main.retries).toEqual([expect.objectContaining({ attempt: 1, maxAttempts: 3, delayMs: 1_000 })]);
  expect(JSON.parse(await main.userSettingsFile())).toEqual(USER_SETTINGS);
});

it("keeps the user's timeout once the main agent's reasoning level goes above medium", async () => {
  const main = await fixture({ mainAgent: true });
  await main.prompt();
  main.session.setThinkingLevel("high");
  await main.prompt();

  expect(main.timeouts).toEqual([30_000, 180_000]);
});

it("asks the provider for the long prompt-cache lifetime on main-agent requests", async () => {
  const main = await fixture({ mainAgent: true });
  await main.prompt();

  expect(main.cacheRetentions).toEqual(["long"]);
});

it("leaves Pickles on the user's Pi timeout, retry policy, and cache lifetime", async () => {
  const pickle = await fixture({ mainAgent: false, failFirst: true });
  await pickle.prompt();

  expect(pickle.timeouts[0]).toBe(180_000);
  expect(pickle.cacheRetentions[0]).toBeUndefined();
  expect(pickle.retries).toEqual([expect.objectContaining({ maxAttempts: 15, delayMs: 3_000 })]);
});
