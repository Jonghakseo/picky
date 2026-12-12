/**
 * The phone's tool history (`session.toolHistory`, `session.toolDetail`): the list comes from the projection the gateway
 * holds, cut to the phone's limits; one call's input or output is asked of the session's owner through the Host, with the
 * session file the gateway knows, and cut too. The audit log names the query and the room, never what the call read or wrote.
 */
import { describe, expect, it } from "vitest";
import type { AuditEvent, AuditLog } from "./audit.js";
import { executeQuery, type CommandContext } from "./command-executor.js";
import type { DaemonCommandInput, DaemonEvent, DaemonLink } from "./daemon-link.js";
import type { PickyAgentSession, PickyToolActivity } from "../protocol.js";
import { REMOTE_LIMITS } from "../remote/constants.js";
import { RemoteQuerySchema, type RemoteToolDetail, type RemoteToolHistory } from "../remote/protocol.js";
import { RemoteCommandError } from "./command-executor.js";
import { TOOL_LIST_AUDIT_QUIET_MS, ToolListAuditThrottle } from "./tool-history.js";

const FILE = "/Users/you/.pi/sessions/pickle.jsonl";

function tool(id: string, startedAt: string, extra: Partial<PickyToolActivity> = {}): PickyToolActivity {
  return { toolCallId: id, name: "bash", status: "succeeded", argsPreview: `{"command":"echo ${id}"}`, resultPreview: id, startedAt, ...extra };
}

function pickle(tools: PickyToolActivity[], extra: Partial<PickyAgentSession> = {}): PickyAgentSession {
  return { id: "room1", title: "Pickle", status: "running", cwd: "/Users/you/project", tools, messages: [], logs: [], piSessionFilePath: FILE, ...extra } as unknown as PickyAgentSession;
}

function harness(sessions: Record<string, PickyAgentSession>, reply?: (command: Record<string, unknown>, id: string) => DaemonEvent[], connected = true) {
  const sent: Array<Record<string, unknown>> = [];
  const audit: AuditEvent[] = [];
  const daemon = {
    connected,
    request: async (input: DaemonCommandInput, match: (event: DaemonEvent) => boolean) => {
      const command = (typeof input === "function" ? input("cmd-7") : input) as Record<string, unknown>;
      sent.push(command);
      const found = (reply?.(command, "cmd-7") ?? []).find(match);
      if (!found) throw new Error("daemon returned no reply");
      return found;
    },
  } as unknown as DaemonLink;
  const context: CommandContext = {
    hubConnected: true,
    hubRequest: async () => undefined,
    daemon: () => daemon,
    resolveUploads: async () => [],
    waitForSession: async () => true,
    sessionFolder: () => undefined,
    sessionProjection: (id) => sessions[id],
    queryRepository: async () => ({ document: {}, fingerprint: "f" }),
    audit: { record: (event: AuditEvent) => void audit.push(event) } as unknown as AuditLog,
    onMainSend: () => {},
    onMainSettled: () => {},
  };
  return { context, sent, audit };
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RemoteCommandError) return error.code;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("session.toolHistory", () => {
  it("lists the calls that started in the range, in the order they ran", async () => {
    const { context } = harness({
      room1: pickle([
        tool("before", "2026-12-12T10:00:00Z"),
        tool("first", "2026-12-12T10:05:00Z"),
        tool("second", "2026-12-12T10:06:00Z", { status: "running", resultPreview: undefined, preview: "partial" }),
        tool("undated", "", { startedAt: undefined }),
      ]),
    });
    const answer = (await executeQuery(context, { type: "session.toolHistory", sessionId: "room1", start: "2026-12-12T10:05:00Z" }, "device1")) as RemoteToolHistory;
    expect(answer.entries.map((entry) => entry.toolCallId)).toEqual(["first", "second"]);
    expect(answer.entries[0]).toMatchObject({ name: "bash", status: "succeeded", argsPreview: '{"command":"echo first"}', resultPreview: "first" });
    // A running call's partial output is not a result yet.
    expect(answer.entries[1]?.resultPreview).toBeUndefined();
    expect(answer.cwd).toBe("/Users/you/project");
    expect(answer.omitted).toBeUndefined();
  });

  it("keeps the newest calls and says how many older ones it left out", async () => {
    const many = Array.from({ length: REMOTE_LIMITS.toolHistoryEntries + 15 }, (_, index) =>
      tool(`t${index}`, new Date(Date.UTC(2026, 11, 12, 10, 0, index)).toISOString()));
    const { context } = harness({ room1: pickle(many) });
    const answer = (await executeQuery(context, { type: "session.toolHistory", sessionId: "room1" })) as RemoteToolHistory;
    expect(answer.entries).toHaveLength(REMOTE_LIMITS.toolHistoryEntries);
    expect(answer.entries.at(-1)?.toolCallId).toBe(`t${many.length - 1}`);
    expect(answer.omitted).toBe(15);
  });

  it("cuts long previews and keeps the whole answer under its byte budget", async () => {
    const long = "가".repeat(5_000);
    const tools = Array.from({ length: REMOTE_LIMITS.toolHistoryEntries }, (_, index) =>
      tool(`t${index}`, new Date(Date.UTC(2026, 11, 12, 10, 0, index)).toISOString(), { argsPreview: long, resultPreview: long }));
    const { context } = harness({ room1: pickle(tools) });
    const answer = (await executeQuery(context, { type: "session.toolHistory", sessionId: "room1" })) as RemoteToolHistory;
    const first = answer.entries[0]!;
    expect(first.argsPreview).toHaveLength(REMOTE_LIMITS.toolHistoryPreviewChars);
    expect(first.previewTruncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(answer), "utf8")).toBeLessThanOrEqual(REMOTE_LIMITS.toolHistoryBytes + 200);
    expect(answer.entries.at(-1)?.toolCallId).toBe(`t${tools.length - 1}`);
    expect((answer.omitted ?? 0) + answer.entries.length).toBe(tools.length);
  });

  it("answers an unknown room and the Picky room as not found", async () => {
    const { context } = harness({ room1: pickle([]) });
    expect(await refusal(executeQuery(context, { type: "session.toolHistory", sessionId: "other" }))).toBe("notFound");
    expect(await refusal(executeQuery(context, { type: "session.toolHistory", sessionId: "main" }))).toBe("notFound");
  });

  it("says the history is incomplete when the gateway does not hold the whole list, and still lists what it holds", async () => {
    const { context } = harness({ room1: pickle([tool("late", "2026-12-12T10:00:00Z")]) });
    context.sessionToolsComplete = () => false;
    const answer = (await executeQuery(context, { type: "session.toolHistory", sessionId: "room1" })) as RemoteToolHistory;
    expect(answer).toMatchObject({ toolsIncomplete: true });
    expect(answer.entries.map((entry) => entry.toolCallId)).toEqual(["late"]);
    context.sessionToolsComplete = () => true;
    expect(await executeQuery(context, { type: "session.toolHistory", sessionId: "room1" })).not.toHaveProperty("toolsIncomplete");
  });

  it("logs a sheet that keeps asking once a minute per device and room, and every detail read", async () => {
    let now = 1_000_000;
    const throttle = new ToolListAuditThrottle(() => now);
    const { context, audit } = harness({ room1: pickle([tool("call1", "2026-12-12T10:00:00Z")]), room2: pickle([]) }, (_command, id) => [
      { type: "toolHistoryDetailResult", sessionId: "room1", requestId: id, toolCallId: "call1", status: "ready", text: "x" },
    ]);
    context.recordsToolListQuery = (device, room) => throttle.shouldRecord(device, room);
    const list = (room: string, device = "device1") => executeQuery(context, { type: "session.toolHistory", sessionId: room }, device);
    for (let tick = 0; tick < 41; tick += 1) {
      await list("room1");
      now += 1_500;
    }
    await list("room2");
    await list("room1", "device2");
    await executeQuery(context, { type: "session.toolDetail", sessionId: "room1", toolCallId: "call1", part: "result" }, "device1");
    await executeQuery(context, { type: "session.toolDetail", sessionId: "room1", toolCallId: "call1", part: "result" }, "device1");
    now += TOOL_LIST_AUDIT_QUIET_MS;
    await list("room1");
    expect(audit.map((entry) => `${(entry as { deviceId: string }).deviceId}:${(entry as { type: string }).type}:${(entry as { sessionId: string }).sessionId}`)).toEqual([
      "device1:session.toolHistory:room1",
      // 41 questions 1.5 s apart span 60 s: only the one a full minute after the first is logged again.
      "device1:session.toolHistory:room1",
      "device1:session.toolHistory:room2",
      "device2:session.toolHistory:room1",
      "device1:session.toolDetail:room1",
      "device1:session.toolDetail:room1",
      "device1:session.toolHistory:room1",
    ]);
  });

  it("answers from what the gateway holds while the Mac is away, without asking the Host", async () => {
    const { context, sent } = harness({ room1: pickle([tool("a", "2026-12-12T10:00:00Z")]) }, undefined, false);
    const answer = (await executeQuery(context, { type: "session.toolHistory", sessionId: "room1" })) as RemoteToolHistory;
    expect(answer.entries).toHaveLength(1);
    expect(sent).toEqual([]);
  });
});

describe("session.toolDetail", () => {
  it("asks the owner for the part with the session file the gateway holds, and cuts the text", async () => {
    const big = "x".repeat(REMOTE_LIMITS.toolDetailChars + 10);
    const { context, sent } = harness({ room1: pickle([tool("call1", "2026-12-12T10:00:00Z")]) }, (_command, id) => [
      // Another reader's answer for the same call must not be taken.
      { type: "toolHistoryDetailResult", sessionId: "room1", requestId: "someone-else", toolCallId: "call1", status: "ready", text: "wrong" },
      { type: "toolHistoryDetailResult", sessionId: "room1", requestId: id, toolCallId: "call1", status: "ready", text: big, details: "{}", structuredResult: "{}" },
    ]);
    const answer = (await executeQuery(context, { type: "session.toolDetail", sessionId: "room1", toolCallId: "call1", part: "result" }, "device1")) as RemoteToolDetail;
    expect(sent).toEqual([{ type: "getToolHistoryDetail", sessionId: "room1", toolCallId: "call1", expectedSessionFile: FILE, part: "result" }]);
    expect(answer.status).toBe("ready");
    expect(answer.text).toHaveLength(REMOTE_LIMITS.toolDetailChars);
    expect(answer.truncated).toBe(true);
    expect(answer).not.toHaveProperty("details");
    expect(answer).not.toHaveProperty("structuredResult");
  });

  it("marks a text the daemon continues on another page as cut", async () => {
    const { context } = harness({ room1: pickle([tool("call1", "2026-12-12T10:00:00Z")]) }, (_command, id) => [
      { type: "toolHistoryDetailResult", sessionId: "room1", requestId: id, toolCallId: "call1", status: "ready", text: "head", nextCursor: "c1" },
    ]);
    const answer = (await executeQuery(context, { type: "session.toolDetail", sessionId: "room1", toolCallId: "call1", part: "arguments" })) as RemoteToolDetail;
    expect(answer).toEqual({ status: "ready", text: "head", truncated: true });
  });

  it("refuses a call the room does not list, and says the Mac is away when the Host link is down", async () => {
    const sessions = { room1: pickle([tool("call1", "2026-12-12T10:00:00Z")]) };
    const { context, sent } = harness(sessions);
    expect(await refusal(executeQuery(context, { type: "session.toolDetail", sessionId: "room1", toolCallId: "nope", part: "result" }))).toBe("notFound");
    expect(await refusal(executeQuery(context, { type: "session.toolDetail", sessionId: "main", toolCallId: "call1", part: "result" }))).toBe("notFound");
    expect(sent).toEqual([]);
    const offline = harness(sessions, undefined, false);
    expect(await refusal(executeQuery(offline.context, { type: "session.toolDetail", sessionId: "room1", toolCallId: "call1", part: "result" }))).toBe("macOffline");
  });

  it("reads an archived Pickle's call as it reads any other: the Host never starts a child for it", async () => {
    const { context, sent } = harness({ room1: pickle([tool("call1", "2026-12-12T10:00:00Z")], { archived: true, status: "completed" }) }, (_command, id) => [
      { type: "toolHistoryDetailResult", sessionId: "room1", requestId: id, toolCallId: "call1", status: "ready", text: "done" },
    ]);
    context.pickleArchivedState = () => true;
    await expect(executeQuery(context, { type: "session.toolDetail", sessionId: "room1", toolCallId: "call1", part: "result" })).resolves.toEqual({ status: "ready", text: "done" });
    expect(sent).toHaveLength(1);
  });

  it("answers without the Mac when the projection names no session file", async () => {
    const { context, sent } = harness({ room1: pickle([tool("call1", "2026-12-12T10:00:00Z")], { piSessionFilePath: undefined }) });
    await expect(executeQuery(context, { type: "session.toolDetail", sessionId: "room1", toolCallId: "call1", part: "result" })).resolves.toEqual({
      status: "unavailable",
      reason: "noSessionFile",
    });
    expect(sent).toEqual([]);
  });

  it("logs the query and the room, never the call or what it read", async () => {
    const secret = "TOKEN=abc123 secret output";
    const { context, audit } = harness({ room1: pickle([tool("call1", "2026-12-12T10:00:00Z", { argsPreview: secret, resultPreview: secret })]) }, (_command, id) => [
      { type: "toolHistoryDetailResult", sessionId: "room1", requestId: id, toolCallId: "call1", status: "ready", text: secret },
    ]);
    await executeQuery(context, { type: "session.toolHistory", sessionId: "room1" }, "device1");
    await executeQuery(context, { type: "session.toolDetail", sessionId: "room1", toolCallId: "call1", part: "result" }, "device1");
    expect(audit).toEqual([
      { action: "query", deviceId: "device1", type: "session.toolHistory", sessionId: "room1" },
      { action: "query", deviceId: "device1", type: "session.toolDetail", sessionId: "room1" },
    ]);
    expect(JSON.stringify(audit)).not.toContain("secret");
    expect(JSON.stringify(audit)).not.toContain("call1");
  });
});

describe("tool history query schema", () => {
  it("takes only the two parts of a call", () => {
    expect(RemoteQuerySchema.safeParse({ type: "session.toolDetail", sessionId: "room1", toolCallId: "c", part: "result" }).success).toBe(true);
    expect(RemoteQuerySchema.safeParse({ type: "session.toolDetail", sessionId: "room1", toolCallId: "c", part: "file" }).success).toBe(false);
  });
});
