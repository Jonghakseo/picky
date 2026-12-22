import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { createAgentSessionServices, type AgentSessionServices, type InlineExtension } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { PiSdkRuntime } from "./pi-sdk-runtime.js";
import type { RuntimeEvent, RuntimeSessionHandle } from "./types.js";

/**
 * Pi re-enters Picky's session factory for /new, resume and fork, and Picky makes a new model runtime there. Since Pi
 * 1.11 the replacement retires the old runtime (`ModelRuntime.dispose()`). Picky's request wrappers (prompt cache
 * diagnostics, stream timing, the offline wait) must sit on the runtime the new session uses, and the old one must be
 * the one disposed.
 */
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
});

function offlineProvider(requests: string[]): InlineExtension {
  return {
    name: "offline-provider",
    factory: (pi) => {
      pi.registerProvider("picky-offline", {
        baseUrl: "http://127.0.0.1:1", apiKey: "offline", api: "picky-offline-api",
        models: [{ id: "offline", name: "Offline", reasoning: false, input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100_000, maxTokens: 1_000 }],
        streamSimple(model, context) {
          const last = context.messages.at(-1);
          requests.push(last?.role === "user" && typeof last.content !== "string" ? last.content.map((part) => ("text" in part ? part.text : "")).join("") : String(last?.content ?? ""));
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

it("retires the replaced model runtime on /new and wraps the requests of the new one", async () => {
  const agentDir = await mkdtemp(join(tmpdir(), "picky-runtime-replacement-"));
  cleanup.push(() => rm(agentDir, { recursive: true, force: true }));
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("PI_OFFLINE", "1");

  const runtimes: Array<{ runtime: AgentSessionServices["modelRuntime"]; dispose: ReturnType<typeof vi.spyOn> }> = [];
  const requests: string[] = [];
  const runtime = new PiSdkRuntime({
    agentDir,
    modelPattern: "picky-offline/offline",
    resourceLoaderOptions: { extensionFactories: [offlineProvider(requests)] },
    createServices: async (options) => {
      const services = await createAgentSessionServices(options);
      runtimes.push({ runtime: services.modelRuntime, dispose: vi.spyOn(services.modelRuntime, "dispose") });
      return services;
    },
  });
  const handle: RuntimeSessionHandle = await runtime.prewarm({ cwd: agentDir, sessionId: "picky" });
  cleanup.push(async () => { await handle.dispose?.(); });
  const modelRequests: RuntimeEvent[] = [];
  handle.subscribe((event) => { if (event.type === "model_request") modelRequests.push(event); });

  await handle.followUp({ text: "first", imagePaths: [] });
  await vi.waitFor(() => expect(requests).toEqual(["first"]));
  await vi.waitFor(() => expect(modelRequests.length).toBeGreaterThan(0));
  expect(runtimes).toHaveLength(1);

  await handle.newSession!();
  expect(runtimes).toHaveLength(2);
  expect(runtimes[0]!.dispose).toHaveBeenCalledTimes(1);
  expect(runtimes[1]!.dispose).not.toHaveBeenCalled();

  const before = modelRequests.length;
  await handle.followUp({ text: "second", imagePaths: [] });
  await vi.waitFor(() => expect(requests).toEqual(["first", "second"]));
  // The new runtime carries Picky's stream timing: the second request reports its phases too.
  await vi.waitFor(() => expect(modelRequests.length).toBeGreaterThan(before));
  // The new session can still resolve credentials and list its models on its own runtime.
  await handle.reloadAuthentication?.();
  expect((await handle.listRuntimeOptions?.())?.currentModel).toMatchObject({ provider: "picky-offline", modelId: "offline" });
});
