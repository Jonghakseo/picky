import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MockRuntime } from "./runtime/mock-runtime.js";
import { AgentdServer } from "./server.js";
import { SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";
import { RemotePickleTitles } from "./features/pickle-titles/access.js";
import { pickleTitleModel } from "./features/pickle-titles/model.js";
import { PickleTitleService, type PickleTitleCompleter } from "./features/pickle-titles/service.js";

const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function completer(reply: string | Error, prompts: string[] = []): PickleTitleCompleter {
  return {
    complete: async (input) => {
      prompts.push(input.prompt);
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
}

/** A primary daemon with the naming service, and a Pickle daemon's client for it, over a real socket. */
async function primaryWith(service: PickleTitleService | undefined): Promise<RemotePickleTitles> {
  const root = await mkdtemp(join(tmpdir(), "picky-pickle-titles-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(join(root, "sessions")));
  await supervisor.load();
  const server = new AgentdServer({ port: 0, token: "test-token", supervisor, ...(service ? { pickleTitles: service } : {}) });
  const port = await server.start();
  cleanups.push(() => server.stop());
  return new RemotePickleTitles({
    loadConnection: async () => ({ url: `ws://127.0.0.1:${port}`, token: "test-token", port, appSupportDir: root }),
  });
}

describe("naming a Pickle from its first message", () => {
  it("answers a Pickle daemon with the model's name, cleaned to one short line", async () => {
    const prompts: string[] = [];
    const titles = await primaryWith(new PickleTitleService({ completer: completer('Title: "로그인 리다이렉트 수정".\nBecause the user asked…', prompts), enabled: () => true }));

    await expect(titles.suggest("로그인하면 홈 대신 빈 화면으로 가요. 고쳐 주세요")).resolves.toEqual({ title: "로그인 리다이렉트 수정" });
    expect(prompts[0]).toContain("로그인하면 홈 대신 빈 화면으로 가요");
  });

  it("asks no model and says so while naming is off", async () => {
    const prompts: string[] = [];
    const titles = await primaryWith(new PickleTitleService({ completer: completer("Unused", prompts), enabled: () => false }));

    await expect(titles.suggest("Fix the flaky vitest run")).resolves.toEqual({ skipped: "disabled" });
    expect(prompts).toEqual([]);
  });

  it("fails with the reason when the model fails or leaves no name, so the daemon tries again later", async () => {
    await expect((await primaryWith(new PickleTitleService({ completer: completer(new Error("The model openai-codex/gpt-6-luna is not available.")), enabled: () => true })))
      .suggest("hello")).rejects.toThrow("not available");
    await expect((await primaryWith(new PickleTitleService({ completer: completer('  ""  '), enabled: () => true }))).suggest("hello")).rejects.toThrow("without a name");
    await expect((await primaryWith(undefined)).suggest("hello")).rejects.toThrow("not available on this daemon");
  });

  it("cuts a long name and sends only the start of a long message", async () => {
    const prompts: string[] = [];
    const titles = await primaryWith(new PickleTitleService({ completer: completer("A".repeat(200), prompts), enabled: () => true }));

    const { title } = await titles.suggest(`Fix this. ${"log line\n".repeat(2_000)}`) as { title: string };
    expect(Array.from(title).length).toBeLessThanOrEqual(60);
    expect(title.endsWith("…")).toBe(true);
    expect(prompts[0]!.length).toBeLessThan(2_200);
  });
});

describe("the model that names Pickles", () => {
  const fastTier = { evaluation: { fastSelection: () => ({ provider: "openai-codex", model: "gpt-6-luna", thinking: "low" as const }) } };
  const settings = (model: string) => ({ snapshot: () => ({ settings: { "pickleAgent.autoNameModel": model } }) }) as never;

  it("follows the Task fast tier's model until the user chooses one, with the least thinking", () => {
    expect(pickleTitleModel(settings(""), fastTier)).toEqual({ pattern: "openai-codex/gpt-6-luna", thinking: "minimal" });
    expect(pickleTitleModel(settings(" anthropic/claude-haiku-5-5 "), fastTier)).toEqual({ pattern: "anthropic/claude-haiku-5-5", thinking: "minimal" });
  });

  it("refuses rather than guess while the main agent has not reported its model", () => {
    expect(() => pickleTitleModel(settings(""), { evaluation: { fastSelection: () => undefined } })).toThrow("not ready");
  });
});
