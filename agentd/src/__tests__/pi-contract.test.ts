//
// pi-contract.test.ts
//
// Smoke test that asserts every pi-coding-agent surface picky-agentd depends on
// is still present in the installed pi package. Runs on `pnpm test`, so a pi
// version bump that silently drops a symbol fails CI immediately instead of
// degrading the daemon at runtime.
//
// Two stability tiers (matches agentd/docs/pi-coupling.md):
//
//   - Hard contract (test fails on absence): the daemon literally cannot run
//     without these. Examples: `createAgentSessionServices`, `AgentSession.prompt`.
//   - Soft contract (console.warn on absence, test still passes): optional pi
//     capabilities the runtime sniffs for and falls back when missing. Soft
//     misses must remain non-fatal so a pi version that temporarily drops an
//     optional surface does not block the host build; pi-capabilities.ts logs
//     the absence per session as well.
//
// Adding a new pi-coupling? Add the symbol to the right list here and to
// docs/pi-coupling.md.
//

import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import * as pi from "@earendil-works/pi-coding-agent";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { getModel } from "@earendil-works/pi-ai/compat";
import { failedTurnPresentation } from "../domain/failed-turn-presentation.js";
import { cliModelCatalog, PI_DEFAULT_THINKING_LEVEL } from "../runtime/task/picky-task-runtime.js";

const HARD_PACKAGE_EXPORTS = [
  // Session factories that PiSdkRuntime calls in every path.
  "createAgentSessionServices",
  "createAgentSessionFromServices",
  "createAgentSessionRuntime",
  "getAgentDir",
  "SessionManager",
  "ModelRuntime",
  "ModelRegistry",
  // A scheduled job's `--model`, read the way `pi --model` reads it (`MainTaskEvaluationContext.selectionForModel`).
  "resolveCliModel",
  // Tool definition helper used by every application/*-tool.ts.
  "defineTool",
] as const;

// Reachable on `runtime.session` after createAgentSessionFromServices resolves.
// Listed in the order they appear in pi-sdk-runtime.ts so a future audit can grep one file.
const HARD_SESSION_MEMBERS = [
  "prompt",
  "abort",
  "subscribe",
  "bindExtensions",
  "isStreaming",
  "sessionFile",
  "setSessionName",
  "clearQueue",
  "getSteeringMessages",
  "getFollowUpMessages",
  "steeringMode",
  "followUpMode",
  "state",
  "messages",
  "setScopedModels",
  "sessionManager",
  "extensionRunner",
  "resourceLoader",
  "promptTemplates",
] as const;

// Optional pi surfaces accessed via pi-capabilities.ts. Each must remain safe to be
// missing — the runtime has a fallback path. The test only console.warns when they
// are missing so a pi bump that temporarily drops an optional surface does not
// block the host build.
const SOFT_SESSION_MEMBERS = [
  "setThinkingLevel",
  "cycleThinkingLevel",
  "cycleModel",
  "getContextUsage",
  "compact",
  "reload",
  "executeBash",
  "recordBashResult",
  "isBashRunning",
  "isCompacting",
  "getActiveToolNames",
  "setActiveToolsByName",
] as const;

describe("pi-coding-agent contract", () => {
  it("exports every symbol picky-agentd depends on", () => {
    const missing: string[] = [];
    for (const name of HARD_PACKAGE_EXPORTS) {
      if (!(name in pi)) missing.push(name);
    }
    expect(missing, `Missing pi exports: ${missing.join(", ")}`).toEqual([]);
  });

  it("AgentSession exposes every hard-contract member after createAgentSessionFromServices", async () => {
    const session = await createTestSession();
    const missing = HARD_SESSION_MEMBERS.filter((name) => !memberPresent(session, name));
    expect(missing, `Missing AgentSession members: ${missing.join(", ")}`).toEqual([]);
  });

  it("AgentSession soft-contract surfaces are present (warn-only)", async () => {
    const session = await createTestSession();
    const missing = SOFT_SESSION_MEMBERS.filter((name) => !memberPresent(session, name));
    if (missing.length > 0) {
      // Backward-compat: do not fail. Log once so the next test run captures it and
      // the operator can decide whether to bump pi-coupling.md, pin pi, or push.
      console.warn(`[pi-contract] optional AgentSession surfaces missing in installed pi: ${missing.join(", ")}. Picky will fall back via pi-capabilities.ts; review agentd/docs/pi-coupling.md before relying on these.`);
    }
  });

  it("extensionRunner exposes emitUserBash (soft, warn-only)", async () => {
    const session = await createTestSession();
    const runner = session.extensionRunner;
    if (!runner || typeof runner.emitUserBash !== "function") {
      console.warn("[pi-contract] extensionRunner.emitUserBash missing in installed pi; user-bash hooks fall back to direct executeBash.");
    }
  });

  it("an offline ModelRuntime refresh sees credentials written to auth.json after it was created", async () => {
    // A live session's runtime must pick up a sign-in, account switch, or sign-out that Picky writes to the file
    // (`reloadAuthentication`); Picky only calls the public refresh for it.
    const agentDir = await mkdtemp(join(tmpdir(), "picky-pi-contract-auth-"));
    const authPath = join(agentDir, "auth.json");
    await writeFile(authPath, "{}");
    const modelRuntime = await pi.ModelRuntime.create({ authPath, modelsPath: join(agentDir, "models.json"), allowModelNetwork: false });
    const oauth = { type: "oauth", access: "not-a-real-token", refresh: "not-a-real-refresh", expires: Date.now() + 3_600_000, accountId: "contract" };
    try {
      expect(modelRuntime.getProviderAuthStatus("openai-codex")).not.toMatchObject({ source: "stored" });
      await writeFile(authPath, JSON.stringify({ "openai-codex": oauth }));
      await modelRuntime.refresh({ allowNetwork: false });
      expect(modelRuntime.getProviderAuthStatus("openai-codex")).toEqual({ configured: true, source: "stored" });
      await writeFile(authPath, "{}");
      await modelRuntime.refresh({ allowNetwork: false });
      expect(modelRuntime.getProviderAuthStatus("openai-codex")).not.toMatchObject({ source: "stored" });
    } finally {
      await modelRuntime.dispose();
    }
  });

  it("AgentSession.state exposes the message array shape pi-sdk-runtime mutates", async () => {
    // Picky's transcript repair and bootstrap injector read/write session.state.messages
    // directly. If pi reshapes the state container, those code paths break silently.
    const session = await createTestSession();
    const state = session.state;
    expect(state, "AgentSession.state must exist").toBeDefined();
    expect(Array.isArray(state.messages), "AgentSession.state.messages must be an array").toBe(true);
  });
});

describe("a model named the way `pi --model` names it", () => {
  // A scheduled job's `--model` runs in a Task worker (`MainTaskEvaluationContext.selectionForModel`), which reads it with
  // `resolveCliModel` over the main agent's registry instead of a whole runtime. It must mean what the headless Pi run means.
  it("resolves the same over the registry adapter as over the runtime, reading only what the adapter has", async () => {
    const agentDir = await mkdtemp(join(tmpdir(), "picky-pi-contract-models-"));
    await writeFile(join(agentDir, "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "sk-ant-contract" } }));
    const modelRuntime = await pi.ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, allowModelNetwork: false });
    const catalog = cliModelCatalog(new pi.ModelRegistry(modelRuntime));
    const read = new Set<PropertyKey>();
    const watched = new Proxy(catalog, { get: (target, key, receiver) => { read.add(key); return Reflect.get(target, key, receiver); } });
    const outcome = (result: pi.ResolveCliModelResult) => ({
      model: result.model ? `${result.model.provider}/${result.model.id}` : undefined,
      thinkingLevel: result.thinkingLevel,
      warning: result.warning,
      error: result.error,
    });

    for (const cliModel of ["anthropic/claude-haiku-5-5:low", "claude-opus-5-5", "haiku", "gpt-6.2-sol:high", "anthropic/claude-sonnet-9", "nope-9"]) {
      expect(outcome(pi.resolveCliModel({ cliModel, modelRuntime: watched })), cliModel).toEqual(outcome(pi.resolveCliModel({ cliModel, modelRuntime })));
    }
    expect([...read].filter((key) => typeof key === "string").sort(), "resolveCliModel reads more of a model runtime; extend cliModelCatalog").toEqual(["getModels", "hasConfiguredAuth"]);
  });

  it("thinks at the level Picky gives a job's model that names none", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "picky-pi-contract-cwd-"));
    const agentDir = await mkdtemp(join(tmpdir(), "picky-pi-contract-agent-"));
    const { session } = await pi.createAgentSession({ cwd, agentDir, model: getModel("anthropic", "claude-opus-5-5"), sessionManager: pi.SessionManager.inMemory(cwd) });
    expect(session.thinkingLevel, "Pi's default thinking level changed; update PI_DEFAULT_THINKING_LEVEL").toBe(PI_DEFAULT_THINKING_LEVEL);
    session.dispose();
  });
});

describe("thinking off on a model that cannot turn it off", () => {
  // The main agent's reasoning stays `off` in the model bundles (`model-bundles.ts`), and Picky relies on Pi to raise it to the
  // model's lowest level. GPT-6.3 Astra rejects reasoning effort none and minimal, so `off` must never reach its request.
  it("raises the main agent's off to the lowest level GPT-6.3 Astra has, on start and on a later change", async () => {
    const astra = getModel("openai-codex", "gpt-6.3-astra");
    expect(astra.thinkingLevelMap?.off, "Pi now lets GPT-6.3 Astra turn thinking off; revisit reasoningFor in pi-text-completer.ts").toBeNull();
    const cwd = await mkdtemp(join(tmpdir(), "picky-pi-contract-cwd-"));
    const agentDir = await mkdtemp(join(tmpdir(), "picky-pi-contract-agent-"));
    const { session } = await pi.createAgentSession({ cwd, agentDir, model: astra, thinkingLevel: "off", sessionManager: pi.SessionManager.inMemory(cwd) });
    expect(session.getAvailableThinkingLevels()).not.toContain("off");
    expect(session.thinkingLevel).toBe("minimal");
    session.setThinkingLevel("off");
    expect(session.thinkingLevel).toBe("minimal");
    session.dispose();
  });
});

describe("pi-ai Google AI Ultra wording", () => {
  const piAiDist = fileURLToPath(new URL("../../node_modules/@earendil-works/pi-ai/dist", import.meta.url));

  // `failed-turn-presentation.ts` reads these phrases from a failed turn's summary, so Pi must still write them.
  it("still writes the phrases Picky classifies", async () => {
    const files = (await readdir(piAiDist, { recursive: true })).filter((file) => file.endsWith(".js"));
    const sources = await Promise.all(files.map((file) => readFile(join(piAiDist, file), "utf8")));
    for (const phrase of [
      "Please sign in again.",
      "does not have an eligible Google AI Ultra plan",
      "Google AI Ultra plan is currently unavailable in Pi",
      "Google AI Ultra plan sign-in is no longer valid",
      "Monthly Google AI Ultra allowance reached",
    ]) {
      expect(sources.some((text) => text.includes(phrase)), `pi-ai no longer writes "${phrase}"`).toBe(true);
    }
  });

  it.each([
    [401, "Request had invalid authentication credentials."],
    [403, "Request had insufficient authentication scopes."],
  ])("turns Pi's own message for a rejected sign-in (%i) into Picky's", async (status, message) => {
    const { classifyGoogleInteractionsError } = await import(pathToFileURL(join(piAiDist, "api/google-interactions-errors.js")).href) as {
      classifyGoogleInteractionsError(input: { status: number; headers: Headers; body: string; modelId: string }): { message: string };
    };
    const error = classifyGoogleInteractionsError({ status, headers: new Headers(), body: JSON.stringify({ error: { message } }), modelId: "gemini-4-hydrogen" });
    expect(failedTurnPresentation(error.message, { provider: "google-ai-ultra" })).toEqual({ code: "googleAiUltraSignInRequired", params: { detail: error.message } });
  });
});

async function createTestSession(): Promise<AgentSession> {
  const cwd = await mkdtemp(join(tmpdir(), "picky-pi-contract-cwd-"));
  const agentDir = await mkdtemp(join(tmpdir(), "picky-pi-contract-agent-"));
  // Use the high-level createAgentSession entry point with isolated cwd and agentDir
  // values so the contract test never loads the user's installed Pi extensions.
  // Pi auto-resolves SessionManager/SettingsManager/ResourceLoader from these paths,
  // keeping the test focused on the surface Picky touches without duplicating the
  // runtime wiring.
  const result = await pi.createAgentSession({ cwd, agentDir });
  return result.session;
}

function memberPresent(value: unknown, name: string): boolean {
  if (!value || typeof value !== "object") return false;
  return name in (value as Record<string, unknown>);
}
