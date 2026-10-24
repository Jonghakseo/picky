import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PiSdkRuntime } from "./pi-sdk-runtime.js";
import { PICKY_RUNTIME_SECTION_TEXT } from "./picky-system-prompt-extension.js";
import type { RuntimeSessionHandle } from "./types.js";

/**
 * A new user's first run: the main agent is created when the app starts, before any account is
 * connected, and the first sign-in happens while that session is already live.
 */
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
});

/** Credentials from the developer's shell would make "no account yet" untrue. */
function isolateFromShellCredentials(agentDir: string): void {
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("PI_OFFLINE", "1");
  for (const name of Object.keys(process.env)) {
    if (/API_KEY|TOKEN|^AWS_|^AZURE_|^GOOGLE_|^GEMINI_|^ANTHROPIC_|^OPENAI_|COPILOT/.test(name)) vi.stubEnv(name, undefined);
  }
}

async function freshAgentDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "picky-first-sign-in-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  isolateFromShellCredentials(directory);
  return directory;
}

async function signIn(agentDir: string, provider: "anthropic" | "openai-codex"): Promise<void> {
  const credential = provider === "anthropic"
    ? { type: "oauth", access: "sk-ant-oat01-not-a-real-token", refresh: "not-a-real-refresh", expires: Date.now() + 3_600_000 }
    : { type: "oauth", access: "not-a-real-token", refresh: "not-a-real-refresh", expires: Date.now() + 3_600_000, accountId: "not-a-real-account" };
  await writeFile(join(agentDir, "auth.json"), JSON.stringify({ [provider]: credential }));
}

async function prewarm(runtime: PiSdkRuntime, cwd: string): Promise<RuntimeSessionHandle> {
  const handle = await runtime.prewarm({ cwd, sessionId: "picky" });
  cleanup.push(async () => { await handle.dispose?.(); });
  return handle;
}

/** The model id the next request would use. */
function selectedModel(handle: RuntimeSessionHandle): string | undefined {
  return handle.getAssistantRunMetadata?.()?.model;
}

describe("first sign-in on a session created before any account", () => {
  it("takes the configured model once that account is connected", async () => {
    const agentDir = await freshAgentDir();
    const runtime = new PiSdkRuntime({ agentDir, modelPattern: "anthropic/claude-opus-5-5", thinkingLevel: "medium" });
    const handle = await prewarm(runtime, agentDir);
    expect(selectedModel(handle)).not.toBe("claude-opus-5-5");

    await signIn(agentDir, "anthropic");
    await handle.reloadAuthentication?.();

    expect(handle.getAssistantRunMetadata?.()).toMatchObject({ model: "claude-opus-5-5", thinkingLevel: "medium" });
  });

  it("takes a pattern set after the session was created", async () => {
    const agentDir = await freshAgentDir();
    const runtime = new PiSdkRuntime({ agentDir });
    const handle = await prewarm(runtime, agentDir);

    runtime.setModelPattern("openai-codex/gpt-6-sol");
    await signIn(agentDir, "openai-codex");
    await handle.reloadAuthentication?.();

    expect(selectedModel(handle)).toBe("gpt-6-sol");
  });

  it("uses Pi's choice for the connected account when the configured model belongs to another", async () => {
    const agentDir = await freshAgentDir();
    const runtime = new PiSdkRuntime({ agentDir, modelPattern: "anthropic/claude-opus-5-5" });
    const handle = await prewarm(runtime, agentDir);

    await signIn(agentDir, "openai-codex");
    await handle.reloadAuthentication?.();

    expect((await handle.listRuntimeOptions?.())?.currentModel?.provider).toBe("openai-codex");
  });

  it("keeps a model the session already uses", async () => {
    const agentDir = await freshAgentDir();
    await signIn(agentDir, "openai-codex");
    const runtime = new PiSdkRuntime({ agentDir, modelPattern: "openai-codex/gpt-6-luna" });
    const handle = await prewarm(runtime, agentDir);
    expect(selectedModel(handle)).toBe("gpt-6-luna");

    runtime.setModelPattern("openai-codex/gpt-6-sol");
    await handle.reloadAuthentication?.();

    expect(selectedModel(handle)).toBe("gpt-6-luna");
  });
});

describe("Picky's system prompt", () => {
  /** A provider that records the system text of every request instead of calling a service. */
  function recordingProvider(systemTexts: string[]): InlineExtension {
    return {
      name: "recording-provider",
      factory: (pi) => {
        pi.registerProvider("picky-recording", {
          baseUrl: "http://127.0.0.1:1", apiKey: "offline", api: "picky-recording-api",
          models: [{ id: "offline", name: "Offline", reasoning: false, input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100_000, maxTokens: 1_000 }],
          streamSimple(model, context) {
            systemTexts.push([
              ...context.messages.filter((message) => message.role === "system").flatMap((message) => [
                typeof message.content === "string" ? message.content : message.content.map((part) => ("text" in part ? part.text : "")).join(""),
                ...Object.values(message.sections ?? {}),
              ]),
            ].join("\n"));
            const stream = createAssistantMessageEventStream();
            const reply = { role: "assistant" as const, content: [{ type: "text" as const, text: "done" }], api: model.api, provider: model.provider, model: model.id,
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
              stopReason: "stop" as const, timestamp: Date.now() };
            stream.push({ type: "start", partial: reply });
            queueMicrotask(() => { stream.push({ type: "done", reason: "stop", message: reply }); stream.end(); });
            return stream;
          },
        });
      },
    };
  }

  it("sends Picky's section in place of Pi's documentation list", async () => {
    const agentDir = await freshAgentDir();
    const systemTexts: string[] = [];
    const runtime = new PiSdkRuntime({
      agentDir,
      modelPattern: "picky-recording/offline",
      resourceLoaderOptions: { extensionFactories: [recordingProvider(systemTexts)] },
    });
    const handle = await prewarm(runtime, agentDir);

    await handle.followUp({ text: "hi", imagePaths: [] });
    await vi.waitFor(() => expect(systemTexts.length).toBeGreaterThan(0));

    const sent = systemTexts[0]!;
    expect(sent).toContain(PICKY_RUNTIME_SECTION_TEXT);
    expect(sent).not.toContain("docs/extensions.md");
    expect(sent).not.toContain("pi packages");
  });

  it("leaves a user's own SYSTEM.md untouched", async () => {
    const agentDir = await freshAgentDir();
    await writeFile(join(agentDir, "SYSTEM.md"), "You are a terse assistant.");
    const systemTexts: string[] = [];
    const runtime = new PiSdkRuntime({
      agentDir,
      modelPattern: "picky-recording/offline",
      resourceLoaderOptions: { extensionFactories: [recordingProvider(systemTexts)] },
    });
    const handle = await prewarm(runtime, agentDir);

    await handle.followUp({ text: "hi", imagePaths: [] });
    await vi.waitFor(() => expect(systemTexts.length).toBeGreaterThan(0));

    expect(systemTexts[0]).toContain("You are a terse assistant.");
    expect(systemTexts[0]).not.toContain(PICKY_RUNTIME_SECTION_TEXT);
  });
});
