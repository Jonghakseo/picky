import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizePiEvent, runtimeEventFromPiEvent } from "./domain/pi-event-normalizer.js";

const contractsRoot = join(process.cwd(), "..", "contracts", "pi-events");

async function fixture(name: string): Promise<unknown> {
  return JSON.parse(await readFile(join(contractsRoot, name), "utf8"));
}

describe("normalizePiEvent", () => {
  it("maps agent lifecycle events to Picky status", async () => {
    expect(normalizePiEvent(await fixture("agent-start.json"))).toMatchObject({ kind: "status", status: "running" });
    expect(normalizePiEvent(await fixture("agent-end.json"))).toMatchObject({ kind: "status", status: "completed" });
    expect(normalizePiEvent(await fixture("agent-end.json"), { hasQueuedFollowUp: true })).toMatchObject({ kind: "status", status: "running" });
    expect(normalizePiEvent({ type: "agent_end", messages: [{ role: "assistant", stopReason: "aborted", content: [] }] })).toMatchObject({ kind: "status", status: "cancelled" });
    expect(normalizePiEvent(await fixture("abort-error.json"))).toMatchObject({ kind: "status", status: "failed" });
  });

  it("keeps provider error details from both SDK error event shapes", () => {
    const error = { role: "assistant", stopReason: "error", errorMessage: "Azure OpenAI base URL is required.", content: [] };
    for (const event of [
      { type: "message_update", assistantMessageEvent: { type: "error", error } },
      { type: "agent_end", messages: [error] },
    ]) {
      expect(normalizePiEvent(event)).toMatchObject({ kind: "status", status: "failed", summary: error.errorMessage });
    }
    expect(runtimeEventFromPiEvent({ type: "agent_end", messages: [{ ...error, provider: "google-ai-ultra" }] }))
      .toMatchObject({ type: "status", status: "failed", failedProvider: "google-ai-ultra" });
    expect(normalizePiEvent({ type: "agent_end", messages: [{ ...error, errorMessage: undefined }] }))
      .toMatchObject({ kind: "status", status: "failed", summary: "Agent error" });
  });

  it("maps final turn completion before agent_end so completed cards do not stay working", () => {
    expect(normalizePiEvent({
      type: "turn_end",
      message: { role: "assistant", stopReason: "end_turn", model: "openai-codex/gpt-5.6", thinkingLevel: "max", content: [{ type: "text", text: "완료 답변" }] },
      toolResults: [],
    })).toMatchObject({ kind: "status", status: "completed", finalAnswer: "완료 답변", assistantRun: { model: "openai-codex/gpt-5.6", thinkingLevel: "max" } });

    expect(normalizePiEvent({
      type: "turn_end",
      message: { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "대기 중" }] },
      toolResults: [],
    }, { hasQueuedSteering: true })).toMatchObject({ kind: "status", status: "running" });

    expect(normalizePiEvent({
      type: "turn_end",
      message: { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "입력 필요" }] },
      toolResults: [],
    }, { hasPendingExtensionUiRequest: true })).toMatchObject({ kind: "status", status: "waiting_for_input" });

    // Regression for ghost waiting_for_input: when the runtime adapter still
    // tracks an extension UI request the host never accepted (e.g. Pi resume
    // revived it before the supervisor subscribed), the host signal must
    // override and the turn should complete normally.
    expect(normalizePiEvent({
      type: "turn_end",
      message: { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "완료" }] },
      toolResults: [],
    }, { hasPendingExtensionUiRequest: true, hostHasPendingExtensionUiRequest: false })).toMatchObject({ kind: "status", status: "completed" });

    expect(normalizePiEvent({
      type: "turn_end",
      message: { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "입력 필요" }] },
      toolResults: [],
    }, { hasPendingExtensionUiRequest: true, hostHasPendingExtensionUiRequest: true })).toMatchObject({ kind: "status", status: "waiting_for_input" });
  });

  it("does not mark intermediate tool turns as completed", () => {
    expect(normalizePiEvent({
      type: "turn_end",
      message: { role: "assistant", stopReason: "tool_use", content: [{ type: "toolCall", name: "bash" }] },
      toolResults: [{ role: "toolResult", content: [] }],
    })).toEqual({ kind: "none" });

    expect(normalizePiEvent({
      type: "turn_end",
      message: { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "" }] },
      toolResults: [],
    })).toEqual({ kind: "none" });
  });

  // When a turn mixes assistant text + tool calls, the text block is the LLM's
  // intro for that step ("잠시 도구 호출하고 이어서 말씀드릴게요."). Picky must speak
  // it through TTS before the tool runs, separately from the next turn's text,
  // so a dedicated `turnTextComplete` kind is emitted rather than dropping the
  // text on the floor as `none`.
  it("emits turnTextComplete when an assistant message that calls tools ends", () => {
    expect(normalizePiEvent({
      type: "message_end",
      message: { role: "assistant", stopReason: "toolUse", model: "openai-codex/gpt-5.5", content: [{ type: "text", text: "검토 중" }, { type: "toolCall", name: "bash" }] },
    }, { currentThinkingLevel: "high" })).toMatchObject({ kind: "turnTextComplete", text: "검토 중", assistantRun: { model: "openai-codex/gpt-5.5", thinkingLevel: "high" } });

    // The same message reappears in turn_end once its tools finished; flushing it again would
    // speak it twice.
    expect(normalizePiEvent({
      type: "turn_end",
      message: { role: "assistant", stopReason: "toolUse", content: [{ type: "text", text: "확인해볼게요." }, { type: "toolCall", name: "read" }] },
      toolResults: [{ role: "toolResult", content: [] }],
    })).toEqual({ kind: "none" });

    // A message cut off by an abort or a provider error is not an intro to a tool that will run.
    for (const stopReason of ["aborted", "error"]) {
      expect(normalizePiEvent({
        type: "message_end",
        message: { role: "assistant", stopReason, content: [{ type: "text", text: "확인해볼게요." }, { type: "toolCall", name: "read" }] },
      })).toEqual({ kind: "none" });
    }
    expect(normalizePiEvent({ type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "끝" }] } })).toEqual({ kind: "none" });
  });

  // Regression: the main agent said a sentence, then asked a question. turn_end arrives only after
  // the question is answered, so a flush there came after the app had finished speaking the streamed
  // sentence, and the app read it aloud a second time.
  it("flushes pre-tool text once, before a blocking tool such as a question runs", () => {
    const message = {
      role: "assistant",
      stopReason: "toolUse",
      content: [
        { type: "text", text: "할인 계산 오류를 찾았어. 진행 방식을 골라 줘." },
        { type: "toolCall", id: "call-1", name: "pickle_delegation", arguments: { action: "ask" } },
      ],
    };
    const piEvents = [
      { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "할인 계산 오류를 찾았어. 진행 방식을 골라 줘." } },
      { type: "message_end", message },
      { type: "tool_execution_start", toolCallId: "call-1", toolName: "pickle_delegation", args: { action: "ask" } },
      { type: "extension_ui_request", id: "ui-1", method: "askUserQuestion", title: "Pickle or Task?" },
      { type: "tool_execution_end", toolCallId: "call-1", toolName: "pickle_delegation", result: { content: [{ type: "text", text: "chose Task" }] }, isError: false },
      { type: "turn_end", message, toolResults: [{ role: "toolResult", toolCallId: "call-1", content: [] }] },
    ];
    const runtimeEvents = piEvents.map((event) => runtimeEventFromPiEvent(event)).filter((event) => event !== undefined);

    expect(runtimeEvents.map((event) => event.type)).toEqual(["assistant_delta", "turn_text_complete", "tool", "extension_ui", "tool"]);
    expect(runtimeEvents.filter((event) => event.type === "turn_text_complete")).toEqual([
      { type: "turn_text_complete", text: "할인 계산 오류를 찾았어. 진행 방식을 골라 줘." },
    ]);
  });

  it("maps turn stop reasons to cancellation but waits for agent_end before final failure", () => {
    expect(normalizePiEvent({
      type: "turn_end",
      message: { role: "assistant", stopReason: "aborted", content: [{ type: "text", text: "중단됨" }] },
      toolResults: [],
    })).toMatchObject({ kind: "status", status: "cancelled", finalAnswer: "중단됨" });

    expect(normalizePiEvent({
      type: "turn_end",
      message: { role: "assistant", stopReason: "error", content: [{ type: "text", text: "오류" }] },
      toolResults: [],
    })).toEqual({ kind: "none" });

    expect(normalizePiEvent({
      type: "agent_end",
      messages: [{ role: "assistant", stopReason: "error", content: [{ type: "text", text: "오류" }] }],
    })).toMatchObject({ kind: "status", status: "failed", finalAnswer: "오류" });
  });

  it("carries only the last assistant message text on agent_end so reports do not include intermediate turns", () => {
    expect(normalizePiEvent({
      type: "agent_end",
      messages: [
        { role: "user", content: [{ type: "text", text: "부탁" }] },
        { role: "assistant", stopReason: "tool_use", content: [{ type: "text", text: "조사 중입니다" }, { type: "toolCall", name: "bash", id: "call-1" }] },
        { role: "toolResult", toolCallId: "call-1", content: [] },
        { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "최종 답변입니다" }] },
      ],
    })).toMatchObject({ kind: "status", status: "completed", finalAnswer: "최종 답변입니다" });
  });

  it("maps message deltas to assistant answer fragments", async () => {
    expect(normalizePiEvent(await fixture("message-text-delta.json"))).toEqual({ kind: "assistantDelta", delta: "Hello" });
  });

  it("maps a streamed tool call start to tool-call preparation, before the tool runs", async () => {
    expect(runtimeEventFromPiEvent(await fixture("message-toolcall-start.json"))).toEqual({ type: "tool_call_preparing" });
    // Argument chunks keep reporting preparation, so it re-arms if something cleared it mid-stream.
    expect(normalizePiEvent({ type: "message_update", assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: "{\"path\"" } })).toEqual({ kind: "toolCallPreparing" });
    expect(normalizePiEvent({ type: "message_update", assistantMessageEvent: { type: "toolcall_end", contentIndex: 1 } })).toEqual({ kind: "none" });
  });

  it("maps thinking deltas to current-work thinking previews", async () => {
    expect(normalizePiEvent(await fixture("message-thinking-delta.json"))).toEqual({
      kind: "thinkingDelta",
      delta: "I need to inspect the HUD current work state.",
    });
  });

  it("keeps file path at the head of argsPreview even when bulky fields would push it past the truncation limit", () => {
    const longText = "X".repeat(600);
    const event = {
      type: "tool_execution_start",
      toolCallId: "call-edit",
      toolName: "edit",
      args: { edits: [{ oldText: longText, newText: longText }], path: "src/foo.swift" },
    };
    const result = normalizePiEvent(event);
    expect(result.kind).toBe("tool");
    if (result.kind !== "tool") return;
    expect(result.tool.argsPreview?.startsWith('{"path":"src/foo.swift"')).toBe(true);
  });

  it("keeps the bash title and the command head when a long command is truncated", () => {
    const event = {
      type: "tool_execution_start",
      toolCallId: "call-bash",
      toolName: "bash",
      args: { command: `xcodebuild -scheme Picky ${"--flag ".repeat(120)}`, timeout: 600, title: "앱 빌드" },
    };
    const result = normalizePiEvent(event);
    expect(result.kind).toBe("tool");
    if (result.kind !== "tool") return;
    expect(result.tool.argsPreview?.length).toBe(500);
    expect(result.tool.argsPreview).toContain('"title":"앱 빌드"');
    expect(result.tool.argsPreview).toContain('"command":"xcodebuild -scheme Picky');
  });

  it("preserves every agent alongside long subagent batch previews", () => {
    const longTask = "Inspect the implementation and report only reproducible blockers. ".repeat(5);
    const result = normalizePiEvent({
      type: "tool_execution_start",
      toolCallId: "call-subagent-batch",
      toolName: "subagent",
      args: {
        command: [
          "subagent batch --isolated",
          `--agent verifier --task "${longTask}"`,
          `--agent reviewer --task "${longTask}"`,
          `--agent challenger --task "${longTask}"`,
        ].join(" "),
      },
    });

    expect(result.kind).toBe("tool");
    if (result.kind !== "tool") return;
    expect(result.tool.argsPreview).toContain(longTask.slice(0, 80));
    expect(result.tool.argsPreview).not.toContain("--agent challenger");
    expect(result.tool.argsPreview?.length).toBe(500);
    expect(result.tool.subagentSummary).toEqual({
      action: "batch",
      agents: ["verifier", "reviewer", "challenger"],
    });
  });

  it("extracts normalized todo state from appended extension entries", () => {
    const result = normalizePiEvent({
      type: "entry_appended",
      entry: {
        type: "custom",
        customType: "todo-write-overlay-state",
        data: {
          updatedAt: Date.parse("2026-07-14T01:00:00.000Z"),
          tasks: [
            { id: "todo-1", content: "Inspect protocol", status: "completed" },
            {
              id: "todo-2",
              content: "Implement HUD projection ".repeat(40),
              status: "in_progress",
              activeForm: "Implementing HUD projection",
              notes: "Keep this read-only",
            },
          ],
        },
      },
    });

    expect(result).toEqual({
      kind: "todoState",
      todoState: {
        updatedAt: "2026-07-14T01:00:00.000Z",
        tasks: [
          { id: "todo-1", content: "Inspect protocol", status: "completed" },
          {
            id: "todo-2",
            content: "Implement HUD projection ".repeat(40),
            status: "in_progress",
            activeForm: "Implementing HUD projection",
            notes: "Keep this read-only",
          },
        ],
      },
    });
  });

  it("preserves an appended empty todo state so automatic expiry clears the HUD", () => {
    const result = normalizePiEvent({
      type: "entry_appended",
      entry: {
        type: "custom",
        customType: "todo-write-overlay-state",
        data: { updatedAt: Date.parse("2026-07-14T01:00:01.000Z"), tasks: [] },
      },
    });

    expect(result).toEqual({
      kind: "todoState",
      todoState: { updatedAt: "2026-07-14T01:00:01.000Z", tasks: [] },
    });
  });

  it("ignores unrelated or malformed appended entries", () => {
    const unrelated = normalizePiEvent({
      type: "entry_appended",
      entry: { type: "custom", customType: "other-extension", data: { tasks: [] } },
    });
    const malformed = normalizePiEvent({
      type: "entry_appended",
      entry: {
        type: "custom",
        customType: "todo-write-overlay-state",
        data: { updatedAt: Date.now(), tasks: [{ id: "todo-1", content: "Missing status" }] },
      },
    });

    expect(unrelated).toEqual({ kind: "none" });
    expect(malformed).toEqual({ kind: "none" });
  });

  it("correlates tool events by toolCallId", async () => {
    const start = normalizePiEvent(await fixture("tool-start.json"));
    expect(start).toMatchObject({ kind: "tool", tool: { toolCallId: "call-1", status: "running" } });
    if (start.kind === "tool") {
      expect(start.tool.argsPreview).toBeTypeOf("string");
      expect(start.tool.resultPreview).toBeUndefined();
    }
    expect(normalizePiEvent(await fixture("tool-update.json"))).toMatchObject({ kind: "tool", tool: { toolCallId: "call-1", status: "running" } });
    const end = normalizePiEvent(await fixture("tool-end-success.json"));
    expect(end).toMatchObject({ kind: "tool", tool: { toolCallId: "call-1", status: "succeeded" } });
    if (end.kind === "tool") {
      expect(end.tool.resultPreview).toBeTypeOf("string");
      expect(end.tool.argsPreview).toBeUndefined();
    }
    expect(normalizePiEvent(await fixture("tool-end-error.json"))).toMatchObject({ kind: "tool", tool: { toolCallId: "call-2", status: "failed" } });
  });

  it("repairs and labels truncated JSON tool results", () => {
    const end = normalizePiEvent({
      type: "tool_execution_end",
      toolCallId: "call-json",
      toolName: "mcp__example__search",
      result: { items: Array.from({ length: 30 }, (_, index) => ({ index, title: "result ".repeat(10) })) },
    });

    expect(end.kind).toBe("tool");
    if (end.kind !== "tool") return;
    expect(end.tool.resultPreviewTruncated).toBe(true);
    expect(end.tool.resultPreviewRepaired).toBe(true);
    expect(end.tool.preview).toBe(end.tool.resultPreview);
    expect(end.tool.resultPreview).toHaveLength(500);
    expect(end.tool.resultPreview?.endsWith("...")).toBe(true);
    expect(end.tool.resultJSONPreview!.length).toBeLessThanOrEqual(500);
    expect(() => JSON.parse(end.tool.resultJSONPreview!)).not.toThrow();
  });

  it("marks dialog extension UI as waiting for input", async () => {
    expect(normalizePiEvent(await fixture("extension-ui-request-confirm.json"))).toMatchObject({ kind: "extensionUi", waitsForInput: true });
    expect(normalizePiEvent({ type: "extension_ui_request", id: "ui-form", method: "askUserQuestion", questions: [] })).toMatchObject({ kind: "extensionUi", waitsForInput: true });
  });

  it("leaves queue updates for the runtime adapter to forward", async () => {
    expect(normalizePiEvent(await fixture("queue-update.json"))).toEqual({ kind: "none" });
  });

  it("maps session_info / session_info_changed events to a sessionInfo name update and ignores blank names", () => {
    expect(normalizePiEvent({ type: "session_info_changed", name: "원래 이름" })).toEqual({ kind: "sessionInfo", name: "원래 이름" });
    expect(normalizePiEvent({ type: "session_info", id: "abc", name: "세션 파일 이름" })).toEqual({ kind: "sessionInfo", name: "세션 파일 이름" });
    expect(normalizePiEvent({ type: "session_info_changed", name: "  " })).toEqual({ kind: "none" });
    expect(normalizePiEvent({ type: "session_info_changed" })).toEqual({ kind: "none" });
  });
});
