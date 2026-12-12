import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream, getSystemMessageText, renderSystemMessageUpdate, type AssistantMessage } from "@earendil-works/pi-ai";
import { createAgentSessionFromServices, createAgentSessionServices, SettingsManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import type { VaultAccess, VaultListedItem } from "../domain/vault.js";
import { MemoryFileStore } from "../features/memory/memory-store.js";
import { PiSdkRuntime } from "./pi-sdk-runtime.js";
import { createPickyRuntimeContractExtension } from "./picky-runtime-contract-extension.js";
import type { RuntimeSessionHandle } from "./types.js";

// What a provider is sent by a real Pi agent session inside PiSdkRuntime, with everything Picky adds to the prompt
// (the main agent's rules, the Vault index, the memory index) and a section that another extension changes between
// turns, as Pi's MCP extension does when a server connects.
//
// The head of the request (the leading system message) is what a provider's prompt cache is keyed on. It must be
// the same text for as long as the conversation is not rewritten, whatever changes in the prompt. A change travels
// as a system message appended to the conversation. That only holds while no extension replaces the prompt: one
// handler returning `systemPrompt` makes Pi rebuild the head every turn (`picky-prompt-sections.ts`).

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
});

interface Request {
  head: string;
  /** System messages after the head, as the model reads them, oldest first. */
  updates: string[];
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "picky-prompt-sections-"));
  cleanups.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));
  const agentDir = join(root, "home/.pi/agent");
  await mkdir(agentDir, { recursive: true });
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("PI_OFFLINE", "1");
  const store = new MemoryFileStore({ baseDir: () => join(root, "memory") });
  const requests: Request[] = [];
  /** What changes between turns: another extension's section, the main agent's rules, and the Vault. */
  const world = {
    servers: "- docs (connecting)",
    rules: "Rules: answer in one line.",
    vault: [{ name: "Sentry API", kind: "token", hosts: ["sentry.io"], approval: "ask", note: "for error lookups" }] as VaultListedItem[],
    /** Set by a test to make one more extension replace the prompt, as Picky's own did before. */
    replacePrompt: false,
  };
  const vault = { list: async () => world.vault } as unknown as VaultAccess;
  const runtime = new PiSdkRuntime({
    agentDir,
    modelPattern: "sections-offline/finite",
    memory: { store, projectIdOf: async () => "github-com-x-y" },
    vault,
    createServices: (options) => createAgentSessionServices({ ...options, settingsManager: SettingsManager.inMemory({ packages: [], retry: { enabled: false }, compaction: { enabled: false, keepRecentTokens: 1, reserveTokens: 100 } }) }),
    createSessionFromServices: async (options) => createAgentSessionFromServices({ ...options, noTools: "builtin" }),
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: [
      createPickyRuntimeContractExtension(() => world.rules),
      (pi: ExtensionAPI) => {
        pi.on("before_agent_start", (event) => {
          event.systemPromptOptions.sections.servers = world.servers;
          return world.replacePrompt ? { systemPrompt: `${event.systemPrompt}\n\nOne more line.` } : undefined;
        });
        pi.registerProvider("sections-offline", { baseUrl: "http://127.0.0.1:1", apiKey: "offline", api: "sections-offline", models: ["finite", "steady"].map((id) => ({ id, name: id === "finite" ? "Finite" : "Steady", reasoning: false, input: ["text" as const], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 })), streamSimple(model, context) {
          const [head, ...later] = context.messages.filter((message) => message.role === "system");
          requests.push({ head: head ? getSystemMessageText(head) : "", updates: later.map(renderSystemMessageUpdate) });
          const stream = createAssistantMessageEventStream();
          const message: AssistantMessage = { role: "assistant", content: [{ type: "text", text: "Finite reply" }], api: model.api, provider: model.provider, model: model.id, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() };
          queueMicrotask(() => {
            stream.push({ type: "start", partial: message });
            stream.push({ type: "done", reason: "stop", message });
            stream.end();
          });
          return stream;
        } });
      },
    ] },
  });
  const open = async (handle: RuntimeSessionHandle) => {
    cleanups.push(async () => { await handle.dispose?.(); });
    return handle;
  };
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
  return { root, runtime, world, open, turn, save };
}

it("keeps the head of the request the same while the prompt changes, and appends each change to the conversation", async () => {
  const f = await fixture();
  const handle = await f.open(await f.runtime.prewarm({ cwd: f.root, sessionId: "picky" }));

  const first = await f.turn(handle, "one");
  // Everything Picky adds is in the head, each part as a section of its own.
  expect(first.head).toContain("<picky_main_agent>\nRules: answer in one line.\n</picky_main_agent>");
  expect(first.head).toContain('<vault>\n[Vault]\n');
  expect(first.head).toContain('- "Sentry API" (token, sentry.io): for error lookups\n</vault>');
  expect(first.head).toContain("<memory_layer>\n[Memory Layer]\n# Memory Index\n- [user/profile] general/commit rule\n- [user/profile] general/reply language\n");
  expect(first.head).toContain("<servers>\n- docs (connecting)\n</servers>");
  expect(first.updates).toEqual([]);

  // A server connects, the user turns a setting off, edits a Vault item, and another session saves a memory.
  f.world.servers = "- docs: the team handbook";
  f.world.rules = "Rules: answer in one line. Never draw on the screen.";
  f.world.vault = [{ ...f.world.vault[0]!, note: "for error lookups and releases" }];
  await f.save("deploy day");
  const second = await f.turn(handle, "two");
  expect(second.head).toBe(first.head);
  expect(second.updates).toHaveLength(1);
  expect(second.updates[0]).toContain('Updated system prompt section "servers":\n\n<servers>\n- docs: the team handbook\n</servers>');
  expect(second.updates[0]).toContain('Updated system prompt section "picky_main_agent":\n\n<picky_main_agent>\nRules: answer in one line. Never draw on the screen.\n</picky_main_agent>');
  expect(second.updates[0]).toContain("for error lookups and releases");
  // The memory index stays the list the session has; its change is told in a message of its own, not as a section.
  expect(second.updates[0]).not.toContain("memory_layer");

  // Nothing changed: nothing is appended, and what was appended stays where it is.
  const third = await f.turn(handle, "three");
  expect(third).toEqual(second);

  // The daemon stops and the session file is opened again, as when a sleeping Pickle wakes.
  const sessionFile = handle.getSessionFilePath!()!;
  await handle.dispose?.();
  const resumed = await f.open(await f.runtime.resume(sessionFile, { cwd: f.root, sessionId: "picky" }));
  expect(await f.turn(resumed, "four")).toEqual(second);

  // A section that goes away is told too, and the head still stands.
  f.world.vault = [];
  const fifth = await f.turn(resumed, "five");
  expect(fifth.head).toBe(first.head);
  expect(fifth.updates).toEqual([second.updates[0], 'Removed system prompt section "vault".']);
});

it("tells a model switch as a change of Pi's model section, leaving the head and Picky's sections as they were", async () => {
  // Since Pi 1.9.1 the prompt names the model it is sent to, in a `model` section that follows model switches.
  const f = await fixture();
  const handle = await f.open(await f.runtime.prewarm({ cwd: f.root, sessionId: "picky" }));
  const first = await f.turn(handle, "one");
  expect(first.head).toContain("<model>\nYou are powered by the model Finite (id: finite, provider: sections-offline).\n</model>");
  expect(first.head).toContain("<picky_main_agent>\nRules: answer in one line.\n</picky_main_agent>");

  await handle.setModel!("sections-offline/steady");
  const second = await f.turn(handle, "two");
  expect(second.head).toBe(first.head);
  expect(second.updates).toEqual(['Updated system prompt section "model":\n\n<model>\nYou are powered by the model Steady (id: steady, provider: sections-offline).\n</model>']);
});

it("names the new model after a switch when a user's extension replaces the prompt", async () => {
  // Until Pi 1.10.0 `before_agent_start` saw the model of the last reload, so a replaced prompt sent the old name to the new model.
  const f = await fixture();
  f.world.replacePrompt = true;
  const handle = await f.open(await f.runtime.prewarm({ cwd: f.root, sessionId: "picky" }));
  await f.turn(handle, "one");

  await handle.setModel!("sections-offline/steady");
  const second = await f.turn(handle, "two");
  expect(second.head).toContain("You are powered by the model Steady (id: steady, provider: sections-offline).");
  expect(second.head).not.toContain("model Finite");
  expect(second.head).toContain("<picky_main_agent>\nRules: answer in one line.\n</picky_main_agent>");
});

it("starts from the current prompt after a compaction, with nothing left to append", async () => {
  const f = await fixture();
  const handle = await f.open(await f.runtime.prewarm({ cwd: f.root, sessionId: "picky" }));
  await f.turn(handle, "one");
  f.world.servers = "- docs: the team handbook";
  f.world.rules = "Rules: answer in one line. Never draw on the screen.";
  await f.turn(handle, "two");

  await handle.compact!();
  const after = await f.turn(handle, "three");
  // The rules are not lost with the messages the compaction dropped: the head holds every section as it is now.
  expect(after.head).toContain("<picky_main_agent>\nRules: answer in one line. Never draw on the screen.\n</picky_main_agent>");
  expect(after.head).toContain("<servers>\n- docs: the team handbook\n</servers>");
  expect(after.head).not.toContain("docs (connecting)");
  expect(after.updates).toEqual([]);
});

it("keeps what Picky adds when a user's extension replaces the prompt, at the price that extension chose", async () => {
  const f = await fixture();
  // The replacing extension runs after the main agent's rules and before the Vault and the memory index.
  f.world.replacePrompt = true;
  const handle = await f.open(await f.runtime.prewarm({ cwd: f.root, sessionId: "picky" }));
  const first = await f.turn(handle, "one");
  expect(first.head).toContain("One more line.");
  expect(first.head).toContain("<picky_main_agent>\nRules: answer in one line.\n</picky_main_agent>");
  expect(first.head).toContain("for error lookups\n</vault>");
  expect(first.head).toContain("<memory_layer>\n[Memory Layer]\n# Memory Index\n- [user/profile] general/commit rule\n- [user/profile] general/reply language\n");

  // This is why none of Picky's own may replace it: every section change then rewrites the head.
  f.world.servers = "- docs: the team handbook";
  const second = await f.turn(handle, "two");
  expect(second.head).not.toBe(first.head);
  expect(second.updates).toEqual([]);
});
