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

interface Asked { system: string; prompt: string; tool?: string }

/** A model that answers through the naming tool with these arguments. */
function completer(reply: Record<string, unknown> | Error, asked: Asked[] = []): PickleTitleCompleter {
  return {
    complete: async (input) => {
      asked.push({ system: input.system, prompt: input.prompt, ...(input.tool ? { tool: input.tool.name } : {}) });
      if (reply instanceof Error) throw reply;
      return JSON.stringify(reply);
    },
  };
}

function service(reply: Record<string, unknown> | Error, asked: Asked[] = [], options: { enabled?: boolean; language?: "en" | "ko" } = {}): PickleTitleService {
  return new PickleTitleService({ completer: completer(reply, asked), enabled: () => options.enabled ?? true, language: () => options.language ?? "en" });
}

/** A primary daemon with the naming service, and a Pickle daemon's client for it, over a real socket. */
async function primaryWith(titleService: PickleTitleService | undefined): Promise<RemotePickleTitles> {
  const root = await mkdtemp(join(tmpdir(), "picky-pickle-titles-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(join(root, "sessions")));
  await supervisor.load();
  const server = new AgentdServer({ port: 0, token: "test-token", supervisor, ...(titleService ? { pickleTitles: titleService } : {}) });
  const port = await server.start();
  cleanups.push(() => server.stop());
  return new RemotePickleTitles({
    loadConnection: async () => ({ url: `ws://127.0.0.1:${port}`, token: "test-token", port, appSupportDir: root }),
  });
}

describe("naming a Pickle from what the user asked", () => {
  it("answers a Pickle daemon with the name the model set through the naming tool, cleaned to one short line", async () => {
    const asked: Asked[] = [];
    const titles = await primaryWith(service({ title: ' "로그인 리다이렉트 수정". ' }, asked));

    await expect(titles.suggest("로그인하면 홈 대신 빈 화면으로 가요. 고쳐 주세요")).resolves.toEqual({ title: "로그인 리다이렉트 수정" });
    expect(asked[0]).toMatchObject({ tool: "set_pickle_name" });
    expect(asked[0]!.prompt).toContain("로그인하면 홈 대신 빈 화면으로 가요");
  });

  it("gives no name while the messages do not say the work yet, and names it from the earlier messages with the next one", async () => {
    const asked: Asked[] = [];
    await expect((await primaryWith(service({ title: null }, asked))).suggest("헤르메스 에이전트 알지?")).resolves.toEqual({ skipped: "unclear" });

    const titles = await primaryWith(service({ title: "헤르메스식 메신저 어댑터 검토" }, asked));
    await expect(titles.suggest("텔레그램 어댑터 붙이는 거 검토해봐", undefined, ["헤르메스 에이전트 알지?"])).resolves.toEqual({ title: "헤르메스식 메신저 어댑터 검토" });
    expect(asked[1]!.prompt).toContain("헤르메스 에이전트 알지?");
    expect(asked[1]!.prompt).toContain("텔레그램 어댑터 붙이는 거 검토해봐");
  });

  it("names a message that loads a skill from the request, not from the skill's instructions", async () => {
    const asked: Asked[] = [];
    const titles = await primaryWith(service({ title: "모바일 사용성 개선안" }, asked));
    const skill = `<skill name="dynamic-workflow" location="/skills/dynamic-workflow/SKILL.md">\n# dynamic-workflow\n${"Design and run a workflow.\n".repeat(400)}</skill>`;

    await titles.suggest(`${skill}\n\n피키 모바일 모드 사용성 개선 아이디어 도출해봐`);
    expect(asked[0]!.prompt).toContain("피키 모바일 모드 사용성 개선 아이디어 도출해봐");
    expect(asked[0]!.prompt).toContain("dynamic-workflow");
    expect(asked[0]!.prompt).not.toContain("Design and run a workflow");
  });

  it("falls back to the app's language for a name the user's words cannot tell", async () => {
    const asked: Asked[] = [];
    await (await primaryWith(service({ title: "PR #55 리뷰" }, asked, { language: "ko" }))).suggest("https://github.com/Jonghakseo/picky/pull/55");
    expect(asked[0]!.system).toContain("Korean");
  });

  // parity: P20-027
  it("asks no model and says so while naming is off", async () => {
    const asked: Asked[] = [];
    const titles = await primaryWith(service({ title: "Unused" }, asked, { enabled: false }));

    await expect(titles.suggest("Fix the flaky vitest run")).resolves.toEqual({ skipped: "disabled" });
    expect(asked).toEqual([]);
  });

  it("fails with the reason when the model fails or leaves no name, so the daemon tries again later", async () => {
    await expect((await primaryWith(service(new Error("The model openai-codex/gpt-6-luna is not available.")))).suggest("hello")).rejects.toThrow("not available");
    await expect((await primaryWith(service({ title: '  ""  ' }))).suggest("hello")).rejects.toThrow("without a name");
    await expect((await primaryWith(undefined)).suggest("hello")).rejects.toThrow("not available on this daemon");
  });

  it("cuts a long name and sends only the start of a long message", async () => {
    const asked: Asked[] = [];
    const titles = await primaryWith(service({ title: "A".repeat(200) }, asked));

    const { title } = await titles.suggest(`Fix this. ${"log line\n".repeat(2_000)}`) as { title: string };
    expect(Array.from(title).length).toBeLessThanOrEqual(60);
    expect(title.endsWith("…")).toBe(true);
    expect(asked[0]!.prompt.length).toBeLessThan(2_200);
  });
});

describe("the model that names Pickles", () => {
  const fastTier = { evaluation: { fastSelection: () => ({ provider: "openai-codex", model: "gpt-6-luna", thinking: "low" as const }) } };
  const settings = (model: string) => ({ snapshot: () => ({ settings: { "pickleAgent.autoNameModel": model } }) }) as never;

  // parity: P20-026
  it("follows the Task fast tier's model until the user chooses one, with the least thinking", () => {
    expect(pickleTitleModel(settings(""), fastTier)).toEqual({ pattern: "openai-codex/gpt-6-luna", thinking: "minimal" });
    expect(pickleTitleModel(settings(" anthropic/claude-haiku-5-5 "), fastTier)).toEqual({ pattern: "anthropic/claude-haiku-5-5", thinking: "minimal" });
  });

  it("refuses rather than guess while the main agent has not reported its model", () => {
    expect(() => pickleTitleModel(settings(""), { evaluation: { fastSelection: () => undefined } })).toThrow("not ready");
  });
});
