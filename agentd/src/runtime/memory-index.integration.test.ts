import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream, getSystemMessageText, type AssistantMessage } from "@earendil-works/pi-ai";
import { createAgentSessionFromServices, createAgentSessionServices, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryFileStore } from "../features/memory/memory-store.js";
import { PiSdkRuntime } from "./pi-sdk-runtime.js";
import type { RuntimeEvent, RuntimeSessionHandle } from "./types.js";

// What the provider is sent, from a real Pi agent session inside PiSdkRuntime: the system prompt Pi builds from the
// `before_agent_start` handlers and the messages it keeps in context. A memory saved while a session runs must not
// change that system prompt, or the session pays for its whole conversation again (the prompt cache is keyed on it).

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
});

interface Request {
  system: string;
  /** The text of every message in the request, oldest first. */
  messages: string[];
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "picky-memory-index-"));
  cleanups.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));
  const agentDir = join(root, "home/.pi/agent");
  await mkdir(agentDir, { recursive: true });
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("PI_OFFLINE", "1");
  const store = new MemoryFileStore({ baseDir: () => join(root, "memory") });
  const requests: Request[] = [];
  const runtime = new PiSdkRuntime({
    agentDir,
    modelPattern: "memory-offline/finite",
    memory: { store, projectIdOf: async () => "github-com-x-y" },
    createServices: (options) => createAgentSessionServices({ ...options, settingsManager: SettingsManager.inMemory({ packages: [], retry: { enabled: false }, compaction: { enabled: false, keepRecentTokens: 1, reserveTokens: 100 } }) }),
    createSessionFromServices: async (options) => createAgentSessionFromServices({ ...options, noTools: "builtin" }),
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: [(pi) => {
      pi.registerProvider("memory-offline", { baseUrl: "http://127.0.0.1:1", apiKey: "offline", api: "memory-offline", models: [{ id: "finite", name: "Finite", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }], streamSimple(model, context) {
        // Pi sends the system prompt as the system messages of the transcript; a provider adapter renders them.
        requests.push({
          system: context.messages.flatMap((message) => (message.role === "system" ? [getSystemMessageText(message)] : [])).join("\n---\n"),
          messages: context.messages.flatMap((message) => (message.role === "system" ? [] : [typeof message.content === "string" ? message.content : message.content.map((part) => ("text" in part ? part.text : "")).join("\n")])),
        });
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
  const events: RuntimeEvent[] = [];
  const open = async (handle: RuntimeSessionHandle) => {
    cleanups.push(async () => { await handle.dispose?.(); });
    handle.subscribe((event) => events.push(event));
    return handle;
  };
  /** Sends one user message and returns the request of that turn. */
  const turn = async (handle: RuntimeSessionHandle, text: string): Promise<Request> => {
    const before = requests.length;
    await handle.followUp({ text, imagePaths: [] });
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(before));
    await vi.waitFor(() => expect(handle.isStreaming).toBe(false));
    return requests.at(-1)!;
  };
  const save = (title: string) => store.remember({ scope: "user", projectId: null, topic: "general", title, content: `${title} body`, tier: "profile" });
  // Enough memories that one more is told as an update, not as the whole list again.
  for (const title of ["commit rule", "reply language", "review rule"]) await save(title);
  return { root, runtime, store, events, open, turn, save };
}

const updates = (request: Request) => request.messages.filter((text) => text.startsWith("[Memory Layer] Memory index changed"));

it("sends the same system prompt after memories change and after a restart, and tells the change once in the conversation", async () => {
  const f = await fixture();
  const handle = await f.open(await f.runtime.prewarm({ cwd: f.root, sessionId: "pickle-1" }));

  const first = await f.turn(handle, "one");
  expect(first.system).toContain("# Memory Index\n- [user/profile] general/commit rule\n- [user/profile] general/reply language\n- [user/profile] general/review rule\n");
  expect(updates(first)).toEqual([]);

  // Another session saves a memory while this one is between turns.
  await f.save("deploy day");
  const second = await f.turn(handle, "two");
  expect(second.system).toBe(first.system);
  expect(updates(second)).toEqual([
    "[Memory Layer] Memory index changed since this session last saw it (1 added). For reference only; not a request.\nAdded:\n- [user/profile] general/deploy day",
  ]);
  // The update sits after the message that started the turn, so everything before it is the cached prefix.
  expect(second.messages.slice(0, first.messages.length)).toEqual(first.messages);
  expect(second.messages.at(-2)).toBe("two");

  const third = await f.turn(handle, "three");
  expect(third.system).toBe(first.system);
  expect(updates(third)).toHaveLength(1);

  // The update is Picky's note to the model: the conversation the user sees has no such message.
  expect(f.events.filter((event) => event.type === "input_message")).toEqual([]);

  // The daemon stops and the session file is opened again, as when a sleeping Pickle wakes.
  const sessionFile = handle.getSessionFilePath!()!;
  await handle.dispose?.();
  const resumed = await f.open(await f.runtime.resume(sessionFile, { cwd: f.root, sessionId: "pickle-1" }));
  const fourth = await f.turn(resumed, "four");
  expect(fourth.system).toBe(first.system);
  expect(updates(fourth)).toHaveLength(1);
  expect(fourth.messages.slice(0, third.messages.length)).toEqual(third.messages);
});

it("keeps the same system prompt across a compaction, and the reader still learns of the change exactly once", async () => {
  const f = await fixture();
  const handle = await f.open(await f.runtime.prewarm({ cwd: f.root, sessionId: "pickle-1" }));
  const first = await f.turn(handle, "one");
  await f.save("deploy day");
  await f.turn(handle, "two");

  await handle.compact!();
  const after = await f.turn(handle, "three");
  // One title of four differs: the list the session has stays, and the compaction stored it with the prompt.
  expect(after.system).toBe(first.system);
  // Whether the compaction kept the update or dropped it, the request names the new memory once.
  expect(updates(after)).toHaveLength(1);
  expect(updates(after)[0]).toContain("Added:\n- [user/profile] general/deploy day");
});

it("gives a session of the earlier build the list as it is now, after the updates it was already told", async () => {
  const f = await fixture();
  // The build of 2026-11-15 showed the list in a replaced prompt, so the session file has no memory section: only
  // the entry that held the frozen list (with a memory removed since) and the update that told of the removal.
  const manager = SessionManager.create(f.root, join(f.root, "sessions"));
  const line = (title: string) => `- [user/profile] general/${title}`;
  manager.appendCustomEntry("picky-memory-index", { schemaVersion: 1, ownerSessionId: manager.getSessionId(), lines: ["commit rule", "old rule", "reply language", "review rule"].map(line), text: "\n\n[Memory Layer]\n# Memory Index\n- [user/profile] general/old rule" });
  manager.appendMessage({ role: "system", content: "", sections: { preamble: "You are a coding assistant." }, timestamp: Date.now() });
  manager.appendMessage({ role: "user", content: "earlier question", timestamp: Date.now() });
  manager.appendCustomMessageEntry("picky-memory-index-update", "[Memory Layer] Memory index changed since this session last saw it (1 removed).\nRemoved:\n- [user/profile] general/old rule", false, { schemaVersion: 1, added: [], removed: [line("old rule")] });
  manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "earlier answer" }], api: "memory-offline", provider: "memory-offline", model: "finite", stopReason: "stop", timestamp: Date.now(), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } as never);

  const resumed = await f.open(await f.runtime.resume(manager.getSessionFile()!, { cwd: f.root, sessionId: "pickle-1" }));
  const first = await f.turn(resumed, "first turn on this build");
  // The list reaches the reader after the old update, so it must be the list of now: "old rule" does not come back.
  expect(first.system).toContain("# Memory Index\n- [user/profile] general/commit rule\n- [user/profile] general/reply language\n- [user/profile] general/review rule\n");
  expect(first.system).not.toContain("old rule");
  expect(updates(first)).toHaveLength(1);
  const second = await f.turn(resumed, "second turn");
  expect(second.system).toBe(first.system);
  expect(updates(second)).toHaveLength(1);
});
