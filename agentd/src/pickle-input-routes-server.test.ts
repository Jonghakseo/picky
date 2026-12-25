import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GatedPickleInputRoutes, pickleAutoRouteEnabled, RemotePickleInputRoutes } from "./features/pickle-input-routes/access.js";
import { pickleInputRouteModel } from "./features/pickle-input-routes/model.js";
import { PickleInputRouteService, type PickleInputRouteCompleter } from "./features/pickle-input-routes/service.js";
import { MockRuntime } from "./runtime/mock-runtime.js";
import { AgentdServer } from "./server.js";
import { SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";

const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function completer(reply: string | Error, prompts: string[] = []): PickleInputRouteCompleter {
  return {
    complete: async (input) => {
      prompts.push(input.prompt);
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
}

/** A primary daemon with the deciding service, and a Pickle daemon's client for it, over a real socket. */
async function primaryWith(service: PickleInputRouteService | undefined): Promise<{ routes: RemotePickleInputRoutes; root: string }> {
  const root = await mkdtemp(join(tmpdir(), "picky-pickle-input-routes-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(join(root, "sessions")));
  await supervisor.load();
  const server = new AgentdServer({ port: 0, token: "test-token", supervisor, ...(service ? { pickleInputRoutes: service } : {}) });
  const port = await server.start();
  cleanups.push(() => server.stop());
  return { root, routes: new RemotePickleInputRoutes({ loadConnection: async () => ({ url: `ws://127.0.0.1:${port}`, token: "test-token", port, appSupportDir: root }) }) };
}

describe("deciding how a message reaches a working Pickle", () => {
  it("answers a Pickle daemon with the model's route, shown the message and the work in progress", async () => {
    const prompts: string[] = [];
    const { routes } = await primaryWith(new PickleInputRouteService({ completer: completer("interrupt", prompts), enabled: () => true }));

    await expect(routes.suggest("그거 말고 예전 API로 해줘", "Running tool (42s so far): bash pnpm test")).resolves.toEqual({ route: "interrupt" });
    expect(prompts[0]).toContain("그거 말고 예전 API로 해줘");
    expect(prompts[0]).toContain("pnpm test");
  });

  it("asks no model and says so while the plugin is off", async () => {
    const prompts: string[] = [];
    const { routes } = await primaryWith(new PickleInputRouteService({ completer: completer("urgent", prompts), enabled: () => false }));

    await expect(routes.suggest("stop", "")).resolves.toEqual({ skipped: "disabled" });
    expect(prompts).toEqual([]);
  });

  it("fails with the reason when the model fails or the daemon cannot decide, so the message goes as a plain steer", async () => {
    await expect((await primaryWith(new PickleInputRouteService({ completer: completer(new Error("The model is not available.")), enabled: () => true }))).routes
      .suggest("stop", "")).rejects.toThrow("not available");
    await expect((await primaryWith(undefined)).routes.suggest("stop", "")).rejects.toThrow("not available on this daemon");
  });

  it("does not ask the primary from a Pickle's daemon until the primary's settings file says the plugin is on", async () => {
    const prompts: string[] = [];
    const { routes, root } = await primaryWith(new PickleInputRouteService({ completer: completer("interrupt", prompts), enabled: () => true }));
    const gated = new GatedPickleInputRoutes(() => pickleAutoRouteEnabled(root), routes);

    await expect(gated.suggest("later, add docs", "")).resolves.toEqual({ skipped: "disabled" });
    expect(prompts).toEqual([]);

    await mkdir(join(root, "Core"), { recursive: true });
    await writeFile(join(root, "Core", "settings.json"), JSON.stringify({ schemaVersion: 1, revision: 1, settings: { "pickleAgent.autoRoute": true } }));
    await expect(gated.suggest("later, add docs", "")).resolves.toEqual({ route: "interrupt" });
  });
});

describe("the model that decides auto delivery", () => {
  const fastTier = { evaluation: { fastSelection: () => ({ provider: "openai-codex", model: "gpt-6-luna", thinking: "low" as const }) } };
  const settings = (values: Record<string, string>) => ({ snapshot: () => ({ settings: values }) }) as never;

  // parity: P20-026
  it("uses its own setting and never the model that names Pickles", () => {
    const namingOnly = settings({ "pickleAgent.autoNameModel": "anthropic/claude-haiku-5-5", "pickleAgent.autoRouteModel": "" });
    expect(pickleInputRouteModel(namingOnly, fastTier)).toEqual({ pattern: "openai-codex/gpt-6-luna", thinking: "minimal" });
    const chosen = settings({ "pickleAgent.autoNameModel": "", "pickleAgent.autoRouteModel": " anthropic/claude-sonnet-5 " });
    expect(pickleInputRouteModel(chosen, fastTier)).toEqual({ pattern: "anthropic/claude-sonnet-5", thinking: "minimal" });
  });
});
