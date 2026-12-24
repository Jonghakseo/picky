import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import type { PickyAgentSession, PickyToolActivity } from "@src/protocol";
import { setLocale } from "../i18n";
import { derivePresence, presenceTitle, writingTitleKey } from "./presence";

function running(tool: Partial<PickyToolActivity> & Pick<PickyToolActivity, "name">): PickyAgentSession {
  return {
    status: "running",
    updatedAt: "2026-10-05T06:00:00.000Z",
    tools: [{ toolCallId: "call-1", status: "running", startedAt: "2026-10-05T06:00:01.000Z", ...tool }],
  } as unknown as PickyAgentSession;
}

/** The two catalog strings the policy formats, read from the Mac catalog itself. */
function installCatalogStrings(): void {
  const catalog = JSON.parse(readFileSync(new URL("../../../../../Picky/Resources/Localizable.xcstrings", import.meta.url), "utf8")) as {
    strings: Record<string, { localizations: Record<string, { stringUnit: { value: string } }> }>;
  };
  const tables: Record<string, Record<string, string>> = { ko: {}, en: {} };
  for (const key of ["hud.presence.skill", "hud.presence.subagent", "hud.presence.retrying", "hud.presence.retryingIn", "hud.presence.waitingForNetwork"]) {
    for (const locale of ["ko", "en"]) {
      const table = tables[locale];
      const value = catalog.strings[key]?.localizations[locale]?.stringUnit.value;
      if (table && value) table[key] = value;
    }
  }
  (globalThis as { __STRINGS__?: unknown }).__STRINGS__ = tables;
}

describe("presence line detail (HUD parity)", () => {
  beforeAll(() => {
    installCatalogStrings();
    setLocale("ko");
  });

  it("never shows a tool's raw output or arguments", () => {
    // Seen on a real phone: an MCP-style tool whose preview is its JSON result.
    const presence = derivePresence(
      running({
        name: "picky_dock_layout",
        preview: '{"content":[{"type":"text","text":"[\\n {\\n \\"id\\": \\"3118F242"}]}',
        argsPreview: '{"action":"list"}',
      }),
    );
    expect(presence).toEqual({ phase: "working", detail: undefined, startedAt: "2026-10-05T06:00:01.000Z" });
  });

  // parity: P01-116
  it("shows a bash title, not the command", () => {
    const presence = derivePresence(
      running({ name: "bash", argsPreview: '{"command":"rm -rf build && make","title":"빌드 다시 하기"}', preview: "rm -rf build && make" }),
    );
    expect(presence?.detail).toBe("빌드 다시 하기");
    expect(derivePresence(running({ name: "bash", argsPreview: '{"command":"ls"}', preview: "ls" }))?.detail).toBeUndefined();
  });

  // parity: P01-115
  it("names the file for file tools, even from a cut-off argument preview", () => {
    const presence = derivePresence(running({ name: "edit", argsPreview: '{"path":"/repo/Picky/HUD/View.swift","oldText":"let a = \\"' }));
    expect(presence).toMatchObject({ phase: "editingFile", detail: "View.swift", detailHelp: "/repo/Picky/HUD/View.swift" });
  });

  it("reads a SKILL.md as a skill step", () => {
    const presence = derivePresence(running({ name: "read", argsPreview: '{"path":"/Users/me/.pi/agent/skills/picky-commit/SKILL.md"}' }));
    expect(presence).toMatchObject({ phase: "working", detail: "picky-commit 스킬 사용" });
  });

  // parity: P01-115, P01-116
  it("reads the paths of a Windows machine", () => {
    const read = (path: string) => derivePresence(running({ name: "read", argsPreview: JSON.stringify({ path }) }));
    expect(read("C:\\Users\\me\\.pi\\agent\\skills\\picky-commit\\SKILL.md")).toMatchObject({ phase: "working", detail: "picky-commit 스킬 사용" });
    expect(read("C:/Users/me\\skills/picky-commit\\SKILL.md")).toMatchObject({ detail: "picky-commit 스킬 사용" });
    expect(read("C:\\shop\\src\\cart.ts")).toMatchObject({ phase: "readingFile", detail: "cart.ts", detailHelp: "C:\\shop\\src\\cart.ts" });
    // On a Mac a backslash is part of a name.
    expect(read("/tmp/a\\b.txt")).toMatchObject({ detail: "a\\b.txt" });
  });

  it("names delegated subagents", () => {
    const presence = derivePresence(running({ name: "subagent", subagentSummary: { action: "batch", agents: ["worker", "reviewer"] } }));
    expect(presence?.detail).toBe("worker, reviewer에게 맡김");
  });
});

describe("presence while only background work runs", () => {
  // parity: P01-124
  it("drops the line once the agent has answered, even though the session is still running", () => {
    const base = { status: "running", updatedAt: "2026-10-05T06:00:00.000Z", tools: [] } as unknown as PickyAgentSession;
    const cycle = (phase: string) => ({ cycleId: "c", runtimeInstanceId: "r", phase, controlGeneration: 0 });
    expect(derivePresence({ ...base, agentCycle: cycle("responding") } as PickyAgentSession)?.phase).toBe("thinking");
    expect(derivePresence({ ...base, agentCycle: cycle("idle") } as PickyAgentSession)).toBeNull();
    expect(derivePresence({ ...base, agentCycle: cycle("settled") } as PickyAgentSession)).toBeNull();
  });
});

describe("presence while the model writes (HUD parity)", () => {
  const asked = "1970-01-12T13:46:42.000Z"; // 1,000,002 s, as in the Mac's test
  const session = (tools: unknown[] = []) => ({ status: "running", updatedAt: "2026-10-05T06:00:00.000Z", tools, messages: [{ id: "u", kind: "user_text", createdAt: asked }, { id: "a", kind: "agent_text", createdAt: "2026-10-05T06:00:00.000Z" }] }) as unknown as PickyAgentSession;
  const phase = (streaming: { writing: boolean; preparingTool: boolean }, tools?: unknown[]) => derivePresence(session(tools), Date.now(), undefined, streaming)?.phase;

  // parity: P01-113, P01-114
  it("says so when the page knows it, and a running tool comes first", () => {
    expect(phase({ writing: true, preparingTool: false })).toBe("writing");
    expect(phase({ writing: true, preparingTool: true })).toBe("preparing");
    expect(phase({ writing: false, preparingTool: false })).toBe("thinking");
    expect(phase({ writing: true, preparingTool: true }, [{ toolCallId: "b", name: "bash", status: "running" }])).toBe("working");
  });

  // parity: P01-113
  it("keeps one wording for a turn, chosen by the second it began", () => {
    const presence = derivePresence(session(), Date.now(), undefined, { writing: true, preparingTool: false })!;
    expect(presenceTitle(presence)).toBe(presenceTitle({ phase: "writing", turnStartedAt: "1970-01-12T13:46:42.400Z" }));
    expect(writingTitleKey(asked)).toBe("hud.presence.writing.polishing");
    expect(new Set([0, 1, 2, 3].map((second) => writingTitleKey(new Date(1_000_000_000 + second * 1000).toISOString()))).size).toBe(4);
    expect(writingTitleKey(undefined)).toBe("hud.presence.writing.choosingWords");
  });
});

describe("presence right after a step finishes (HUD parity)", () => {
  const ended = "2026-10-05T06:00:10.000Z";
  const at = (seconds: number) => Date.parse(ended) + seconds * 1000;
  const finished = (name: string, status: string): PickyAgentSession =>
    running({ name, status, argsPreview: '{"command":"x","title":"빈도 측정 재실행"}', endedAt: ended } as Partial<PickyToolActivity> & { name: string });

  // parity: P01-117
  it("reads done or failed with the step title for five seconds, then thinking", () => {
    expect(derivePresence(finished("bash", "succeeded"), at(0.5))).toMatchObject({ phase: "workCompleted", detail: "빈도 측정 재실행" });
    expect(derivePresence(finished("bash", "failed"), at(4.9))).toMatchObject({ phase: "workFailed", detail: "빈도 측정 재실행" });
    expect(derivePresence(finished("bash", "succeeded"), at(5))?.phase).toBe("thinking");
  });

  // parity: P01-118
  it("gives way to a running tool and skips tools that only launch background work", () => {
    const session = finished("bash", "succeeded");
    const next = { toolCallId: "call-2", name: "read", status: "running", argsPreview: '{"path":"/a/b.ts"}' } as PickyToolActivity;
    expect(derivePresence({ ...session, tools: [...(session.tools ?? []), next] }, at(1))?.phase).toBe("readingFile");
    expect(derivePresence(finished("bash_async", "succeeded"), at(1))?.phase).toBe("thinking");
    expect(derivePresence(finished("subagent", "succeeded"), at(1))?.phase).toBe("thinking");
    // The real wire shape: `resultPreview` is the JSON-serialized tool result.
    const wire = (text: string, details: Record<string, unknown>) => JSON.stringify({ content: [{ type: "text", text }], details });
    const background = (resultPreview: string) => running({ name: "bash", status: "succeeded", argsPreview: '{"command":"x","title":"빌드"}', resultPreview, endedAt: ended } as Partial<PickyToolActivity> & { name: string });
    const jobId = "00000000-0000-4000-8000-000000000010";
    expect(derivePresence(background(wire(`Started background job ${jobId} (running): 빌드`, { jobId, status: "running", title: "빌드" })), at(1))?.phase).toBe("thinking");
    expect(derivePresence(background(wire(`Command is still running after 300s and moved to background job ${jobId}: 빌드`, { jobId, status: "running", title: "빌드" })), at(1))?.phase).toBe("thinking");
    expect(derivePresence(background(wire(`Command finished while bash was waiting`, { jobId, title: "빌드" })), at(1))?.phase).toBe("thinking");
    expect(derivePresence(background(wire(`[${jobId}] succeeded (exit 0) in 1.2s`, { jobId, status: "succeeded", exitCode: 0, title: "빌드" })), at(1))?.phase).toBe("workCompleted");
    expect(derivePresence(background(wire("plain output", { exitCode: 0 })), at(1))?.phase).toBe("workCompleted");
  });
});

describe("retry and network wait (HUD parity)", () => {
  const retry = { attempt: 2, maxAttempts: 5, errorCode: "429", errorMessage: "Usage credits are required.\nSecond line" };
  const base = (status: string, extra: Record<string, unknown> = {}) => ({ status, updatedAt: "2026-10-05T06:00:00.000Z", tools: [], ...extra }) as unknown as PickyAgentSession;

  beforeAll(() => {
    installCatalogStrings();
    setLocale("ko");
  });

  // parity: P01-119
  it("outranks a running tool and names the attempt and the provider's reason", () => {
    const session = running({ name: "edit", argsPreview: '{"path":"/repo/View.swift"}' });
    const presence = derivePresence(session, Date.parse("2026-10-05T06:00:02.000Z"), retry);
    expect(presence).toMatchObject({ phase: "retrying", detail: "429 · Usage credits are required.", startedAt: "2026-10-05T06:00:00.000Z" });
    expect(presence && presenceTitle(presence)).toBe("다시 시도하는 중 2/5");
  });

  // parity: P01-119
  it("counts down to the retry the way the HUD does, then goes back to \"retrying\" once the request went out", () => {
    const session = running({ name: "edit", argsPreview: '{"path":"/repo/View.swift"}' });
    const retryAt = Date.parse("2026-10-05T06:00:12.000Z");
    const title = (now: number) => {
      const presence = derivePresence(session, now, { ...retry, retryAt });
      return presence && presenceTitle(presence);
    };
    expect(title(retryAt - 11_400)).toBe("12초 뒤 다시 시도 2/5");
    expect(title(retryAt - 200)).toBe("1초 뒤 다시 시도 2/5");
    expect(title(retryAt)).toBe("다시 시도하는 중 2/5");
    setLocale("en");
    expect(title(retryAt - 3_000)).toBe("Retrying 2/5 in 3s");
    setLocale("ko");
  });

  // parity: P01-120
  it("shows the network wait without an attempt count", () => {
    const presence = derivePresence(base("running"), 0, { attempt: 0, maxAttempts: 0, errorMessage: "fetch failed", waitingForNetwork: true });
    expect(presence).toMatchObject({ phase: "waitingForNetwork" });
    expect(presence?.detail).toBeUndefined();
    expect(presence && presenceTitle(presence)).toBe("인터넷 연결을 기다리는 중");
  });

  it("says nothing once the Pickle is not running, so a stale retry cannot linger", () => {
    expect(derivePresence(base("completed"), 0, retry)).toBeNull();
    expect(derivePresence(base("failed"), 0, retry)).toBeNull();
    expect(derivePresence(base("waiting_for_input"), 0, retry)).toMatchObject({ phase: "waitingForInput" });
  });

  it("keeps showing a retry while the agent cycle reads idle, as the HUD does", () => {
    const session = base("running", { agentCycle: { phase: "idle" } });
    expect(derivePresence(session, 0, retry)?.phase).toBe("retrying");
    expect(derivePresence(session, 0)).toBeNull();
  });
});
