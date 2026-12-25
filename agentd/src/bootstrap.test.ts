import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { describe, expect, it, vi } from "vitest";


import { composeAgentdServices as composeServices, createSingleUseSessionIdFactory, parseAgentdConfig, primeSessionIdFactoryForResume, type AgentdConfig, memoryCleanupModel } from "./bootstrap.js";
import { SessionStore } from "./session-store.js";
import { MockRuntime } from "./runtime/mock-runtime.js";
import { PiSdkRuntime, type PiSdkRuntimeOptions } from "./runtime/pi-sdk-runtime.js";
import { PROTOCOL_VERSION, type PickyAgentSession, type PickyContextPacket } from "./protocol.js";
import type { AgentRuntime, RuntimeCreateOptions } from "./runtime/types.js";

const piSdkRuntimeOptions: PiSdkRuntimeOptions[] = [];

/**
 * Records the options of every Pi SDK runtime the composition builds. Composition only
 * constructs runtimes and swaps their custom tools; any other call would start the real
 * Pi SDK, so the guard fails the test instead.
 */
function capturePiSdkRuntime(options: PiSdkRuntimeOptions): PiSdkRuntime {
  piSdkRuntimeOptions.push(options);
  return new Proxy(new PiSdkRuntime(options), {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value === "function" && property !== "setCustomTools") {
        throw new Error(`bootstrap tests must not call PiSdkRuntime.${String(property)}`);
      }
      return value;
    },
  });
}

const composeAgentdServices: typeof composeServices = (config, overrides = {}) => (
  composeServices(config, { createPiSdkRuntime: capturePiSdkRuntime, ...overrides })
);

type BeforeAgentStartHandler = (event: { systemPromptOptions: { sections: Record<string, string> } }) => unknown;

async function beforeAgentStartHandlerFrom(options: PiSdkRuntimeOptions): Promise<BeforeAgentStartHandler> {
  const extension = options.resourceLoaderOptions?.extensionFactories?.[0];
  if (!extension) throw new Error("Picky main runtime did not receive a contract extension");

  const factory = typeof extension === "function" ? extension : extension.factory;
  let handler: BeforeAgentStartHandler | undefined;
  await factory({
    on: (event: string, registered: BeforeAgentStartHandler) => {
      if (event === "before_agent_start") handler = registered;
    },
  } as never);
  if (!handler) throw new Error("Picky contract extension did not register before_agent_start");
  return handler;
}

/** The main agent's rules in the prompt of a run that starts now. */
function mainAgentRules(beforeAgentStart: BeforeAgentStartHandler): string {
  const event = { systemPromptOptions: { sections: {} as Record<string, string> } };
  beforeAgentStart(event);
  return event.systemPromptOptions.sections.picky_main_agent ?? "";
}

function canLinkFiles(folder: string): boolean {
  try {
    symlinkSync(join(folder, "link-probe-target"), join(folder, "link-probe"), "file");
    return true;
  } catch (error) {
    if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") return false;
    throw error;
  }
}

function tmpAppSupportDir(): string {
  return mkdtempSync(join(tmpdir(), "picky-agentd-bootstrap-"));
}

function envFor(partial: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    PICKY_AGENTD_TOKEN: "test-token",
    PICKY_AGENTD_RUNTIME: "mock",
    PICKY_APP_SUPPORT_DIR: tmpAppSupportDir(),
    ...partial,
  };
}

describe("whether a child resumes its session", () => {
  const child = { PICKY_AGENTD_MODE: "child", PICKY_AGENTD_SESSION_ID: "abc", PICKY_AGENTD_SESSION_CWD: "/tmp/work" };

  it("is read by a child from the Host's flag, and by no one else", () => {
    expect(parseAgentdConfig(envFor({ ...child, PICKY_AGENTD_RESUME: "1" })).resumesSession).toBe(true);
    expect(parseAgentdConfig(envFor(child)).resumesSession).toBe(false);
    expect(parseAgentdConfig(envFor({ ...child, PICKY_AGENTD_RESUME: "0" })).resumesSession).toBe(false);
    expect(parseAgentdConfig(envFor({ PICKY_AGENTD_RESUME: "1" })).resumesSession).toBe(false);
  });
});

describe("the notification defaults a child gets for a creation command that names none", () => {
  const child = { PICKY_AGENTD_MODE: "child", PICKY_AGENTD_SESSION_ID: "abc", PICKY_AGENTD_SESSION_CWD: "/tmp/work" };

  it("are read by a child from the Host's flags, and are unset when the Host sent none", () => {
    const flags = { PICKY_NEW_PICKLE_NOTIFY_MAIN_ON_COMPLETION: "1", PICKY_NEW_PICKLE_NOTIFY_MACOS_ON_COMPLETION: "0" };
    expect(parseAgentdConfig(envFor({ ...child, ...flags })).newPickleNotificationDefaults).toEqual({ main: true, macOS: false });
    expect(parseAgentdConfig(envFor(child)).newPickleNotificationDefaults).toBeUndefined();
    expect(parseAgentdConfig(envFor(flags)).newPickleNotificationDefaults).toBeUndefined();
  });
});

describe("parseAgentdConfig", () => {
  it("requires the auth token", () => {
    expect(() => parseAgentdConfig({})).toThrow(/PICKY_AGENTD_TOKEN/);
  });

  it("defaults to primary mode and port 17631", () => {
    const config = parseAgentdConfig(envFor());
    expect(config.mode).toBe("primary");
    expect(config.port).toBe(17631);
    expect(config.sessionId).toBeUndefined();
    expect(config.sessionCwd).toBeUndefined();
  });

  it("reads the launch-time main agent display name and falls back to Picky for an unusable value", () => {
    expect(parseAgentdConfig(envFor()).mainAgentDisplayName).toBe("Picky");
    expect(parseAgentdConfig(envFor({ PICKY_MAIN_AGENT_DISPLAY_NAME: " 루미 " })).mainAgentDisplayName).toBe("루미");
    expect(parseAgentdConfig(envFor({ PICKY_MAIN_AGENT_DISPLAY_NAME: "a\nb" })).mainAgentDisplayName).toBe("Picky");
    expect(parseAgentdConfig(envFor({ PICKY_MAIN_AGENT_DISPLAY_NAME: "   " })).mainAgentDisplayName).toBe("Picky");
  });

  // parity: P20-036
  it("enables archived Pickle auto-delete unless the app passes PICKY_ARCHIVED_PICKLE_AUTO_DELETE=0", () => {
    expect(parseAgentdConfig(envFor()).purgeStaleArchivedSessions).toBe(true);
    expect(parseAgentdConfig(envFor({ PICKY_ARCHIVED_PICKLE_AUTO_DELETE: "1" })).purgeStaleArchivedSessions).toBe(true);
    expect(parseAgentdConfig(envFor({ PICKY_ARCHIVED_PICKLE_AUTO_DELETE: "0" })).purgeStaleArchivedSessions).toBe(false);
  });

  it("requires sessionId and sessionCwd in child mode", () => {
    expect(() => parseAgentdConfig(envFor({ PICKY_AGENTD_MODE: "child" }))).toThrow(/PICKY_AGENTD_SESSION_ID/);
    expect(() => parseAgentdConfig(envFor({ PICKY_AGENTD_MODE: "child", PICKY_AGENTD_SESSION_ID: "abc" }))).toThrow(/PICKY_AGENTD_SESSION_CWD/);
  });

  it("derives child config and defaults port to 0", () => {
    const config = parseAgentdConfig(envFor({
      PICKY_AGENTD_MODE: "child",
      PICKY_AGENTD_SESSION_ID: "pickle-123",
      PICKY_AGENTD_SESSION_CWD: "/tmp/workspace",
      PICKY_AGENTD_PRIMARY_URL: "ws://127.0.0.1:17631",
    }));
    expect(config.mode).toBe("child");
    expect(config.sessionId).toBe("pickle-123");
    expect(config.sessionCwd).toBe("/tmp/workspace");
    expect(config.defaultCwd).toBe("/tmp/workspace");
    expect(config.port).toBe(0);
    expect(config.primaryUrl).toBe("ws://127.0.0.1:17631");
    expect(config.asyncTaskRollout).toBe("on");
  });

  it("ignores an inherited PICKY_AGENTD_PORT in child mode so children never reuse a primary's pinned port", () => {
    const config = parseAgentdConfig(envFor({
      PICKY_AGENTD_MODE: "child",
      PICKY_AGENTD_SESSION_ID: "pickle-123",
      PICKY_AGENTD_SESSION_CWD: "/tmp/workspace",
      PICKY_AGENTD_PORT: "12345",
    }));
    expect(config.port).toBe(0);
  });

  it("accepts the drain rollout and rejects an unsafe all-tracking-off flag", () => {
    expect(parseAgentdConfig(envFor({ PICKY_ASYNC_TASK_ROLLOUT: "drain" })).asyncTaskRollout).toBe("drain");
    expect(() => parseAgentdConfig(envFor({ PICKY_ASYNC_TASK_ROLLOUT: "off" }))).toThrow(/PICKY_ASYNC_TASK_ROLLOUT/);
  });

  it("rejects unknown PICKY_AGENTD_MODE values", () => {
    expect(() => parseAgentdConfig(envFor({ PICKY_AGENTD_MODE: "worker" }))).toThrow(/Unknown PICKY_AGENTD_MODE/);
    expect(() => parseAgentdConfig(envFor({ PICKY_AGENTD_MODE: "Child" }))).toThrow(/Unknown PICKY_AGENTD_MODE/);
  });

  it("rejects malformed PICKY_AGENTD_PORT in primary mode", () => {
    expect(() => parseAgentdConfig(envFor({ PICKY_AGENTD_PORT: "abc" }))).toThrow(/Invalid PICKY_AGENTD_PORT/);
    expect(() => parseAgentdConfig(envFor({ PICKY_AGENTD_PORT: "999999" }))).toThrow(/Invalid PICKY_AGENTD_PORT/);
  });

  it("reads the Host's list of live child sessions for a primary, and stops on a value it cannot read", () => {
    expect(parseAgentdConfig(envFor()).liveChildSessionIds).toBeUndefined();
    expect([...parseAgentdConfig(envFor({ PICKY_AGENTD_LIVE_CHILD_SESSION_IDS: "[]" })).liveChildSessionIds!]).toEqual([]);
    expect([...parseAgentdConfig(envFor({ PICKY_AGENTD_LIVE_CHILD_SESSION_IDS: '["pickle-a","pickle-b"]' })).liveChildSessionIds!]).toEqual(["pickle-a", "pickle-b"]);
    // Starting without the list would let the primary overwrite a live child's files.
    for (const bad of ["pickle-a", "{}", '["a",1]', "[", '"a"']) {
      expect(() => parseAgentdConfig(envFor({ PICKY_AGENTD_LIVE_CHILD_SESSION_IDS: bad }))).toThrow(/Invalid PICKY_AGENTD_LIVE_CHILD_SESSION_IDS/);
    }
    // A child never looks at it.
    const child = parseAgentdConfig(envFor({ PICKY_AGENTD_MODE: "child", PICKY_AGENTD_SESSION_ID: "abc", PICKY_AGENTD_SESSION_CWD: "/tmp", PICKY_AGENTD_LIVE_CHILD_SESSION_IDS: "not json" }));
    expect(child.liveChildSessionIds).toBeUndefined();
  });

  it("parses optional Pickle model and thinking overrides", () => {
    const config = parseAgentdConfig(envFor({
      PICKY_PICKLE_MODEL: " anthropic/claude-sonnet-4-5 ",
      PICKY_PICKLE_THINKING_LEVEL: "high",
    }));
    expect(config.pickleModelPattern).toBe("anthropic/claude-sonnet-4-5");
    expect(config.pickleThinkingLevel).toBe("high");
  });

  it("falls back to global Pickle defaults when Pickle thinking is absent or invalid", () => {
    expect(parseAgentdConfig(envFor()).pickleThinkingLevel).toBeUndefined();
    expect(parseAgentdConfig(envFor({ PICKY_PICKLE_THINKING_LEVEL: "invalid" })).pickleThinkingLevel).toBeUndefined();
  });
});

describe("createSingleUseSessionIdFactory", () => {
  it("returns the configured id once and then throws", () => {
    const factory = createSingleUseSessionIdFactory("pickle-xyz");
    expect(factory()).toBe("pickle-xyz");
    expect(() => factory()).toThrow(/already issued/);
  });
});

describe("composeAgentdServices", () => {
  function qualifiedCapsule() {
    const root = tmpAppSupportDir();
    const lock: { packages: Record<string, { name: string; version: string; files: Record<string, string> }> } = { packages: {} };
    for (const [id, version] of [["enhanced-bash", "0.1.0"], ["subagent", "0.5.7"]]) {
      const dir = join(root, "packages", id!);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "index.ts"), "export default function () {};");
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: `@ryan_nookpi/pi-extension-${id}`, version, pi: { extensions: ["./index.ts"] } }));
      lock.packages[id!] = { name: `@ryan_nookpi/pi-extension-${id}`, version: version!, files: Object.fromEntries(["index.ts", "package.json"].map((name) => [name, createHash("sha256").update(readFileSync(join(dir, name))).digest("hex")])) };
    }
    for (const name of ["yaml"]) {
      const dir = join(root, "node_modules", name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name, main: "index.js" }));
      writeFileSync(join(dir, "index.js"), "module.exports = {};");
    }
    const lockPath = join(root, "lock.json"); writeFileSync(lockPath, JSON.stringify(lock));
    return { root, lockPath };
  }

  function baseConfig(overrides: Partial<AgentdConfig> = {}): AgentdConfig {
    return {
      mode: "primary",
      port: 0,
      token: "test-token",
      appSupportDir: tmpAppSupportDir(),
      defaultCwd: "/tmp",
      mainAgentCwd: "/tmp",
      mainAgentThinkingLevel: "medium",
      useMockRuntime: true,
      ...overrides,
    };
  }

  it("enables only a qualified Pickle capsule and keeps main, mock, and legacy handles unhosted", async () => {
    piSdkRuntimeOptions.length = 0;
    const capsule = qualifiedCapsule();
    const config = baseConfig({ mode: "child", sessionId: "pickle-async", sessionCwd: "/tmp", useMockRuntime: false });
    const real = composeAgentdServices(config, { asyncProviderCapsule: capsule, stabilizeCwd: () => ({ ok: true, cwd: "/tmp" }) });
    expect(piSdkRuntimeOptions.at(-1)).toMatchObject({ asyncProvidersQualified: true, asyncProviderPaths: [expect.stringContaining(join("enhanced-bash", "index.ts")), expect.stringContaining(join("subagent", "index.ts"))] });
    const legacy = composeAgentdServices(config, { stabilizeCwd: () => ({ ok: true, cwd: "/tmp" }) });
    expect(piSdkRuntimeOptions.at(-1)).toMatchObject({ asyncProvidersQualified: false });
    expect(piSdkRuntimeOptions.at(-1)?.asyncProviderPaths).toEqual([]);
    writeFileSync(join(capsule.root, "packages", "enhanced-bash", "index.ts"), "tampered");
    composeAgentdServices(config, { asyncProviderCapsule: capsule, stabilizeCwd: () => ({ ok: true, cwd: "/tmp" }) });
    expect(piSdkRuntimeOptions.at(-1)).toMatchObject({ asyncProvidersQualified: false, asyncProviderPaths: [] });
    composeAgentdServices(baseConfig({ useMockRuntime: true }), { asyncProviderCapsule: capsule });
    expect(piSdkRuntimeOptions).toHaveLength(3);
    expect(real.mainRuntime).toBeUndefined();
    expect(legacy.mainRuntime).toBeUndefined();
  });

  it("passes the host only through the real Pickle prewarm boundary, never for legacy or mock sessions", async () => {
    const context: PickyContextPacket = { id: "context", source: "text", capturedAt: new Date().toISOString(), cwd: "/tmp", screenshots: [], inkMarks: [], warnings: [] };
    const options: RuntimeCreateOptions[] = [];
    const setup = (qualified: boolean) => {
      const mock = new MockRuntime();
      const runtime: AgentRuntime = { create: mock.create.bind(mock), prewarm: async (value) => { options.push(value); return mock.prewarm(); } };
      return composeAgentdServices(baseConfig({ mode: "child", sessionId: qualified ? "qualified" : "legacy", sessionCwd: "/tmp", useMockRuntime: false }), {
        runtimeFactory: () => runtime, stabilizeCwd: () => ({ ok: true, cwd: "/tmp" }),
        ...(qualified ? { asyncProviderCapsule: qualifiedCapsule() } : {}),
      });
    };
    await setup(true).supervisor.createEmptyPickleSession(context);
    await setup(false).supervisor.createEmptyPickleSession(context);
    expect(options[0]?.asyncTaskHost).toBeDefined();
    expect(options[1]?.asyncTaskHost).toBeUndefined();
  });

  it("switches live qualified Pickle admission between drain and on without dropping its host or changing main", () => {
    piSdkRuntimeOptions.length = 0;
    const config = baseConfig({ useMockRuntime: false, asyncTaskRollout: "drain" });
    const result = composeAgentdServices(config, { asyncProviderCapsule: qualifiedCapsule() });
    const draining = piSdkRuntimeOptions[0]?.asyncAdmissionDrain;
    expect(typeof draining).toBe("function");
    if (typeof draining !== "function") throw new Error("Qualified Pickle must have a live drain gate");
    expect(draining()).toBe(true);
    writeFileSync(join(config.appSupportDir, "async-task-rollout"), "on\n");
    expect(draining()).toBe(false);
    writeFileSync(join(config.appSupportDir, "async-task-rollout"), "invalid\n");
    expect(draining()).toBe(true);
    expect(piSdkRuntimeOptions[0]?.asyncProvidersQualified).toBe(true);
    expect(piSdkRuntimeOptions[1]?.asyncProviderPaths).toBeUndefined();
    expect(result.mainRuntime).toBeDefined();
  });

  it("lets only Pickles report existing output files within their allowed folders", async () => {
    piSdkRuntimeOptions.length = 0;
    const root = tmpAppSupportDir();
    const cwd = join(root, "project");
    mkdirSync(cwd);
    composeAgentdServices(baseConfig({ useMockRuntime: false }), { stabilizeCwd: () => ({ ok: true, cwd }) });
    const [pickles, main] = piSdkRuntimeOptions;
    expect(main?.customTools?.some((tool) => tool.name === "report_artifact")).toBe(false);
    const tool = pickles?.customTools?.find((item) => item.name === "report_artifact");
    expect(tool).toBeDefined();
    const report = (path: string) => tool!.execute("report", { path }, undefined, undefined, { cwd } as never);

    writeFileSync(join(cwd, "report.md"), "For the user");
    await expect(report("report.md")).resolves.toMatchObject({ details: { reportedArtifactPath: join(cwd, "report.md") } });
    for (const file of ["draft.ts", ".hidden.md", "temporary.pdf"]) writeFileSync(join(cwd, file), "Scratch");
    mkdirSync(join(cwd, "folder.md"));
    writeFileSync(join(root, "outside.md"), "Outside");
    // Windows lets a normal user make a link to a folder (a junction), and one to a file only in developer mode.
    const fileLinks = canLinkFiles(root);
    if (fileLinks) symlinkSync(join(root, "outside.md"), join(cwd, "file-link.md"));
    symlinkSync(root, join(cwd, "folder-link"), "junction");
    symlinkSync(cwd, join(cwd, "internal-link"), "junction");
    mkdirSync(join(cwd, ".private"));
    writeFileSync(join(cwd, ".private", "secret.md"), "Private");
    for (const path of ["internal-link/report.md", ".private/secret.md", "draft.ts", ".hidden.md", "temporary.pdf", "folder.md", "missing.md", "../outside.md", ...(fileLinks ? ["file-link.md"] : []), "folder-link/outside.md"]) {
      await expect(report(path), path).rejects.toThrow("regular file");
    }
  });

  it("gives the Vault tools to the main agent and to Pickles, a child's Pickle included, and has each ask the Host in its own name", async () => {
    const begin = { hasUI: true, action: { route: "http" as const, item: "Sentry API", method: "GET", url: "https://sentry.io/api/0/", callId: "call-1" } };
    const denied = { outcome: { status: "denied" as const, reason: "user" as const } };

    piSdkRuntimeOptions.length = 0;
    const primary = composeAgentdServices(baseConfig({ useMockRuntime: false }), { stabilizeCwd: () => ({ ok: true, cwd: "/tmp" }) });
    const [pickles, main] = piSdkRuntimeOptions;
    expect(pickles?.vault).toBeDefined();
    expect(main?.vault).toBeDefined();
    const request = vi.spyOn(primary.server.vaultRequests, "request").mockResolvedValue(denied);
    const external = vi.spyOn(primary.supervisor, "isMainTurnExternal").mockReturnValue(true);

    await main!.vault!.begin("picky", begin);
    await pickles!.vault!.begin("session-42", begin);

    expect(request).toHaveBeenNthCalledWith(1, "picky", { op: "begin", requester: expect.objectContaining({ externalTurn: true, hasUI: true }), action: begin.action });
    // Only the main agent's turn can begin from outside text; a Pickle's own never does.
    expect(request).toHaveBeenNthCalledWith(2, "session-42", { op: "begin", requester: { externalTurn: false, hasUI: true }, action: begin.action });
    expect(external).toHaveBeenCalledTimes(1);

    piSdkRuntimeOptions.length = 0;
    const child = composeAgentdServices(baseConfig({ mode: "child", sessionId: "child-pickle", sessionCwd: "/tmp", useMockRuntime: false }), { stabilizeCwd: () => ({ ok: true, cwd: "/tmp" }) });
    expect(piSdkRuntimeOptions).toHaveLength(1);
    const childRequest = vi.spyOn(child.server.vaultRequests, "request").mockResolvedValue(denied);
    await piSdkRuntimeOptions[0]!.vault!.begin("child-pickle", begin);
    expect(childRequest).toHaveBeenCalledWith("child-pickle", expect.objectContaining({ op: "begin" }));
  });

  it("constructs a main runtime in primary mode (non-mock)", () => {
    const mainFactory = vi.fn(() => new MockRuntime());
    const result = composeAgentdServices(baseConfig({ useMockRuntime: false }), {
      runtimeFactory: () => new MockRuntime(),
      mainRuntimeFactory: mainFactory,
    });
    expect(result.mainRuntime).toBeDefined();
    expect(mainFactory).toHaveBeenCalledOnce();
    expect(result.cwdStabilization).toBeUndefined();
  });

  it("wires the main runtime contract extension and refreshes its prompt-only overlay rule", async () => {
    piSdkRuntimeOptions.length = 0;
    const result = composeAgentdServices(baseConfig({ useMockRuntime: false }));
    const mainOptions = piSdkRuntimeOptions.find((options) => options.resourceLoaderOptions?.extensionFactories?.length);
    expect(mainOptions).toBeDefined();

    const beforeAgentStart = await beforeAgentStartHandlerFrom(mainOptions!);
    const enabledPrompt = mainAgentRules(beforeAgentStart);
    expect(enabledPrompt).toContain("[RECT: x=<number>");
    expect(enabledPrompt).toContain("[LINE: x1=<number>");
    expect(enabledPrompt).toContain("[PATH: d=\"M <x> <y>");
    expect(enabledPrompt).toContain("`pickle_delegation` is your only way to create a Pickle");
    expect(enabledPrompt).toContain("Never call `picky submit`");

    await result.supervisor.setDisabledBuiltinTools(["picky_screen_overlay"]);

    const disabledPrompt = mainAgentRules(beforeAgentStart);
    expect(disabledPrompt).not.toContain("[RECT: x=<number>");
    expect(disabledPrompt).not.toContain("[LINE: x1=<number>");
    expect(disabledPrompt).not.toContain("[PATH: d=\"M <x> <y>");
    expect(disabledPrompt).toContain("Never emit `[RECT:`, `[LINE:`, `[PATH:`, `[TARGET:`, `[HOVER:`, `[STEP:`, or `[SCREEN:` tags");
    expect(disabledPrompt).not.toContain("[TARGET: x=<number>");
  });

  it("starts the first main turn with the launch-time name and applies a command rename to the next turn only", async () => {
    piSdkRuntimeOptions.length = 0;
    const result = composeAgentdServices(baseConfig({ useMockRuntime: false, mainAgentDisplayName: "루미" }), {
      runtimeFactory: () => new MockRuntime(),
    });
    const mainOptions = piSdkRuntimeOptions.find((options) => options.resourceLoaderOptions?.extensionFactories?.length);
    const beforeAgentStart = await beforeAgentStartHandlerFrom(mainOptions!);
    const nameLine = (prompt: string) => prompt.split("\n").find((line) => line.startsWith("Main agent display name"));

    const firstTurn = mainAgentRules(beforeAgentStart);
    expect(nameLine(firstTurn)).toBe('Main agent display name (JSON string): "루미"');

    const port = await result.server.start();
    const socket = new WebSocket(`ws://127.0.0.1:${port}?token=test-token`);
    try {
      const messages: Array<{ type?: string; commandId?: string; code?: string }> = [];
      socket.on("message", (data) => messages.push(JSON.parse(data.toString())));
      await once(socket, "open");
      socket.send(JSON.stringify({
        id: "cmd-rename",
        protocolVersion: PROTOCOL_VERSION,
        type: "setMainAgentDisplayName",
        mainAgentDisplayName: "  새 이름 ",
      }));
      await vi.waitFor(() => expect(messages.some((message) => message.commandId === "cmd-rename")).toBe(true));
      expect(messages.find((message) => message.commandId === "cmd-rename")).toMatchObject({ type: "ack" });
    } finally {
      socket.close();
      await result.server.stop();
    }

    // The turn that already started keeps the prompt it was built with.
    expect(nameLine(firstTurn)).toBe('Main agent display name (JSON string): "루미"');
    const nextTurn = mainAgentRules(beforeAgentStart);
    expect(nameLine(nextTurn)).toBe('Main agent display name (JSON string): "새 이름"');
    expect(result.supervisor.mainAgentDisplayName()).toBe("새 이름");
  });

  it("refuses a rename the shared name policy rejects and keeps the current name", async () => {
    const result = composeAgentdServices(baseConfig({ mainAgentDisplayName: "루미" }));
    const port = await result.server.start();
    const socket = new WebSocket(`ws://127.0.0.1:${port}?token=test-token`);
    try {
      const messages: Array<{ type?: string; commandId?: string }> = [];
      socket.on("message", (data) => messages.push(JSON.parse(data.toString())));
      await once(socket, "open");
      socket.send(JSON.stringify({ id: "cmd-bad-name", protocolVersion: PROTOCOL_VERSION, type: "setMainAgentDisplayName", mainAgentDisplayName: "두\n줄" }));
      await vi.waitFor(() => expect(messages.some((message) => message.type === "error")).toBe(true));
      expect(messages.some((message) => message.type === "ack" && message.commandId === "cmd-bad-name")).toBe(false);
    } finally {
      socket.close();
      await result.server.stop();
    }
    expect(result.supervisor.mainAgentDisplayName()).toBe("루미");
  });

  describe("archived Pickle auto-delete at startup", () => {
    const retentionBreaker = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    const archivedSession = (id: string): PickyAgentSession => ({
      id,
      title: "t",
      status: "completed",
      archived: true,
      archivedAt: retentionBreaker,
      createdAt: retentionBreaker,
      updatedAt: retentionBreaker,
      logs: [], tools: [], artifacts: [], changedFiles: [],
      queuedSteers: [], queuedFollowUps: [],
      steeringMode: "one-at-a-time", followUpMode: "one-at-a-time",
      activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    });

    it("never deletes in a child, even when its launch values still say on", async () => {
      const appSupportDir = tmpAppSupportDir();
      await new SessionStore(appSupportDir, { scopeSessionId: "old-pickle" }).save(archivedSession("old-pickle"));
      const child = composeAgentdServices(
        baseConfig({ appSupportDir, mode: "child", sessionId: "old-pickle", sessionCwd: "/tmp", purgeStaleArchivedSessions: true }),
        { stabilizeCwd: () => ({ ok: true, cwd: "/tmp" }) },
      );
      await child.supervisor.load();
      expect(child.supervisor.get("old-pickle")).toBeDefined();
      expect(existsSync(join(appSupportDir, "sessions", "old-pickle", "old-pickle.json"))).toBe(true);
    });

    it("still deletes in the primary", async () => {
      const appSupportDir = tmpAppSupportDir();
      await new SessionStore(appSupportDir).save(archivedSession("old-pickle"));
      const primary = composeAgentdServices(baseConfig({ appSupportDir, purgeStaleArchivedSessions: true }));
      await primary.supervisor.load();
      expect(primary.supervisor.get("old-pickle")).toBeUndefined();
    });
  });

  it("does not stabilize cwd or build a main runtime in primary mode", () => {
    const stabilizeCwd = vi.fn();
    const mainFactory = vi.fn();
    const result = composeAgentdServices(baseConfig({ useMockRuntime: true }), { stabilizeCwd, mainRuntimeFactory: mainFactory });
    expect(result.mainRuntime).toBeUndefined();
    expect(stabilizeCwd).not.toHaveBeenCalled();
    expect(mainFactory).not.toHaveBeenCalled();
  });

  it("skips main runtime and registers stabilizeProcessCwd in child mode", () => {
    const stabilizeCwd = vi.fn(() => ({ ok: true, cwd: "/tmp/workspace" }));
    const mainFactory = vi.fn(() => new MockRuntime());
    const result = composeAgentdServices(
      baseConfig({
        mode: "child",
        sessionId: "pickle-xyz",
        sessionCwd: "/tmp/workspace",
        useMockRuntime: false,
      }),
      {
        runtimeFactory: () => new MockRuntime(),
        mainRuntimeFactory: mainFactory,
        stabilizeCwd,
      },
    );
    expect(stabilizeCwd).toHaveBeenCalledWith("/tmp/workspace");
    expect(result.cwdStabilization).toEqual({ ok: true, cwd: "/tmp/workspace" });
    expect(result.mainRuntime).toBeUndefined();
    expect(mainFactory).not.toHaveBeenCalled();
  });

  it("supervisor in child mode has no mainRuntime wired", () => {
    const stabilizeCwd = vi.fn(() => ({ ok: true, cwd: "/tmp/workspace" }));
    const result = composeAgentdServices(
      baseConfig({
        mode: "child",
        sessionId: "pickle-xyz",
        sessionCwd: "/tmp/workspace",
        useMockRuntime: true,
      }),
      { stabilizeCwd },
    );
    // supervisor.prewarmMainAgent is a no-op when mainRuntime is absent — exercise that path.
    return result.supervisor.prewarmMainAgent("/tmp").then(() => {
      expect(result.mainRuntime).toBeUndefined();
    });
  });

  it("throws when child cwd stabilization fails", () => {
    const stabilizeCwd = vi.fn(() => ({ ok: false, cwd: "/tmp/workspace", error: new Error("permission denied") }));
    expect(() => composeAgentdServices(
      baseConfig({
        mode: "child",
        sessionId: "pickle-xyz",
        sessionCwd: "/tmp/workspace",
        useMockRuntime: true,
      }),
      { stabilizeCwd },
    )).toThrow(/Failed to stabilize child cwd/);
  });

  it("primes the single-use factory when a scoped session is rehydrated on restart", async () => {
    const appSupportDir = tmpAppSupportDir();
    // Boot a child once, create a session, persist it, then re-compose to simulate restart.
    const first = composeAgentdServices(
      baseConfig({
        mode: "child",
        sessionId: "pickle-resume",
        sessionCwd: appSupportDir,
        appSupportDir,
        useMockRuntime: true,
      }),
      { stabilizeCwd: () => ({ ok: true, cwd: appSupportDir }) },
    );
    const context: PickyContextPacket = {
      id: "ctx-1", source: "text", capturedAt: new Date().toISOString(),
      screenshots: [], inkMarks: [], warnings: [], browser: undefined,
      transcript: "persist me", cwd: appSupportDir,
    };
    await first.supervisor.create(context);

    const second = composeAgentdServices(
      baseConfig({
        mode: "child",
        sessionId: "pickle-resume",
        sessionCwd: appSupportDir,
        appSupportDir,
        useMockRuntime: true,
      }),
      { stabilizeCwd: () => ({ ok: true, cwd: appSupportDir }) },
    );
    await second.supervisor.load();
    expect(primeSessionIdFactoryForResume(second)).toBe("consumed");
    // A second createTask after restart must fail loudly rather than overwrite the persisted session.
    await expect(second.supervisor.create(context)).rejects.toThrow(/already issued/);
  });

  it("in child mode the supervisor uses PICKY_AGENTD_SESSION_ID for the first session", async () => {
    const appSupportDir = tmpAppSupportDir();
    const result = composeAgentdServices(
      baseConfig({
        mode: "child",
        sessionId: "pickle-fixed",
        sessionCwd: appSupportDir,
        appSupportDir,
        useMockRuntime: true,
      }),
      { stabilizeCwd: () => ({ ok: true, cwd: appSupportDir }) },
    );
    const context: PickyContextPacket = {
      id: "ctx-1",
      source: "text",
      capturedAt: new Date().toISOString(),
      screenshots: [],
      inkMarks: [],
      warnings: [],
      browser: undefined,
      transcript: "hello child",
      cwd: appSupportDir,
    };
    const session = await result.supervisor.create(context);
    expect(session.id).toBe("pickle-fixed");
    // The scoped store should have written under sessions/<sessionId>/<sessionId>.json.
    expect(existsSync(join(appSupportDir, "sessions", "pickle-fixed", "pickle-fixed.json"))).toBe(true);
  });
});

describe("memoryCleanupModel", () => {
  const settings = (model: string) => ({ snapshot: () => ({ settings: { "memory.cleanupModel": model } }) }) as never;
  type Selection = { provider: string; model: string; thinking: "low" | "medium" };
  const tasks = (tiers?: { fast: Selection; balanced: Selection; powerful: Selection }) => ({ evaluation: { tierSelections: () => tiers } }) as never;

  // parity: P20-026
  it("follows the Task balanced tier until a model is chosen in settings", () => {
    const tiers = {
      fast: { provider: "openai", model: "gpt-fast", thinking: "low" as const },
      balanced: { provider: "openai", model: "gpt-balanced", thinking: "medium" as const },
      powerful: { provider: "openai", model: "gpt-powerful", thinking: "medium" as const },
    };
    expect(memoryCleanupModel(settings(""), tasks(tiers))).toEqual({ pattern: "openai/gpt-balanced", thinking: "medium" });
    expect(memoryCleanupModel(settings(" anthropic/claude-x "), tasks(tiers))).toEqual({ pattern: "anthropic/claude-x" });
  });

  it("names no model at all, rather than Pi's default, before the main agent has a model", () => {
    expect(() => memoryCleanupModel(settings(""), tasks(undefined))).toThrow("main model is not ready");
  });
});
