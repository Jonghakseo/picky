import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSessionServices } from "@earendil-works/pi-coding-agent";
import type { LogField } from "../local-log.js";
import { instrumentPromptCacheDiagnostics, resetPromptCacheDiagnosticsRefusal } from "./prompt-cache-diagnostics.js";

type ModelRuntime = AgentSessionServices["modelRuntime"];
type StreamSimple = ModelRuntime["streamSimple"];
type Options = NonNullable<Parameters<StreamSimple>[2]>;

const claude = { provider: "anthropic", api: "anthropic-messages", id: "claude-opus" };
const codex = { provider: "openai-codex", api: "openai-codex-responses", id: "gpt-real" };

interface Reply {
  id?: string;
  diagnostics?: unknown;
  cacheRead?: number;
  cacheWrite?: number;
  error?: string;
}

/** A model runtime that sends each request body to a fake provider and replays that provider's reply. */
function harness() {
  let clock = 0;
  const lines: Array<{ event: string; fields: Record<string, LogField> }> = [];
  const sent: Array<Record<string, unknown>> = [];
  const replies: Reply[] = [];
  const runtime = {
    streamSimple(model: typeof claude, _context: unknown, options?: Options): ReturnType<StreamSimple> {
      const settled = (async () => {
        const built = { model: model.id, system: "stable" };
        const body = (await options?.onPayload?.(built, model as never)) ?? built;
        sent.push(body as Record<string, unknown>);
        const reply = replies.shift() ?? {};
        if (reply.error) return { stopReason: "error", errorMessage: reply.error, usage: { input: 0, cacheRead: 0, cacheWrite: 0 } };
        await options?.onProviderStreamEvent?.({ type: "message_start", message: { id: reply.id, diagnostics: reply.diagnostics ?? null } }, model as never);
        return { stopReason: "stop", usage: { input: 12, cacheRead: reply.cacheRead ?? 0, cacheWrite: reply.cacheWrite ?? 0 } };
      })();
      return { result: () => settled } as unknown as ReturnType<StreamSimple>;
    },
  } as unknown as ModelRuntime;
  instrumentPromptCacheDiagnostics(runtime, { sessionId: "picky", now: () => clock, log: (event, fields) => lines.push({ event, fields }) });
  const request = async (reply: Reply, at: number, options: Partial<Options> = {}, model = claude) => {
    clock = at;
    replies.push(reply);
    const before = sent.length;
    await runtime.streamSimple(model as never, { messages: [] } as never, options as Options).result();
    await vi.waitFor(() => expect(sent.length).toBe(before + 1));
    await Promise.resolve();
  };
  return { lines, sent, request };
}

describe("prompt cache diagnostics", () => {
  beforeEach(() => resetPromptCacheDiagnosticsRefusal());

  it("chains each turn to the previous answer and logs what Anthropic said changed", async () => {
    const { lines, sent, request } = harness();

    await request({ id: "msg_1", cacheWrite: 60_000 }, 1_000);
    await request({ id: "msg_2", cacheRead: 60_000 }, 31_000);
    await request({ id: "msg_3", cacheWrite: 61_000, diagnostics: { cache_miss_reason: { type: "system_changed", cache_missed_input_tokens: 58_000 } } }, 400_000, { cacheRetention: "long" });
    await request({ id: "msg_4", diagnostics: { cache_miss_reason: null } }, 401_000);

    expect(sent.map((body) => body.diagnostics)).toEqual([
      { previous_message_id: null },
      { previous_message_id: "msg_1" },
      { previous_message_id: "msg_2" },
      { previous_message_id: "msg_3" },
    ]);
    // The rest of the request is what Pi built.
    expect(sent[0]).toMatchObject({ model: "claude-opus", system: "stable" });
    expect(lines.map((line) => line.fields)).toEqual([
      expect.objectContaining({ sessionId: "picky", model: "claude-opus", comparison: "first", sincePreviousMs: undefined, cacheRead: 0, cacheWrite: 60_000, retention: "short" }),
      expect.objectContaining({ comparison: "same", sincePreviousMs: 30_000, cacheRead: 60_000 }),
      expect.objectContaining({ comparison: "system_changed", missedTokens: 58_000, sincePreviousMs: 369_000, cacheRead: 0, retention: "long" }),
      expect.objectContaining({ comparison: "pending", sincePreviousMs: 1_000 }),
    ]);
  });

  it("logs where the system prompt and the history differ from the previous request", async () => {
    const { lines, request } = harness();
    const body = (system: string, messages: unknown[]) => ({ onPayload: () => ({ system: [{ type: "text", text: system }], messages }) }) as Partial<Options>;
    const first = { role: "user", content: "hello" };
    const reply = { role: "assistant", content: [{ type: "text", text: "hi" }] };

    await request({ id: "msg_1" }, 0, body("Rules.\n- [memory] alpha", [first]));
    // Pi re-sends the same first message as a marked text block: not a change.
    await request({ id: "msg_2" }, 10, body("Rules.\n- [memory] alpha", [{ role: "user", content: [{ type: "text", text: "hello", cache_control: { type: "ephemeral" } }] }, reply, { role: "user", content: "more" }]));
    await request({ id: "msg_3" }, 20, body("Rules.\n- [memory] alpha\n- [memory] beta", [first, { role: "assistant", content: [{ type: "text", text: "edited" }] }, { role: "user", content: "more" }]));

    expect(lines[1]?.fields).not.toHaveProperty("systemDiff");
    expect(lines[1]?.fields).not.toHaveProperty("messagesDiff");
    expect(lines[2]?.fields).toMatchObject({ systemDiff: "23: - [memory] beta", messagesDiff: "1/3 assistant", messagesWas: "assistant [text] hi", messagesNow: "assistant [text] edited" });
  });

  it("shows a message that left its place as the two messages that stood there", async () => {
    const { lines, request } = harness();
    const body = (messages: unknown[]) => ({ onPayload: () => ({ system: "Rules.", messages }) }) as Partial<Options>;
    const question = { role: "user", content: "run the build" };
    const call = { role: "assistant", content: [{ type: "thinking", thinking: "..." }, { type: "tool_use", id: "t1", name: "bash", input: {} }] };
    const result = { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "exit 0" }] }] };
    const reminder = { role: "user", content: "Still running or awaiting delivery: bash job 1" };
    const effort = { role: "system", content: [], output_config: { effort: "medium" } };

    await request({ id: "msg_1" }, 0, body([question, call, result, reminder, effort]));
    await request({ id: "msg_2" }, 10, body([question, call, result, effort, { role: "assistant", content: [{ type: "text", text: "done" }] }]));

    expect(lines[1]?.fields).toMatchObject({
      messagesDiff: "3/5 user",
      messagesWas: "user [text] Still running or awaiting delivery: bash job 1",
      messagesNow: "system [effort:medium]",
    });
    expect(lines[0]?.fields).not.toHaveProperty("messagesWas");
  });

  it("keeps a change another extension made to the request", async () => {
    const { sent, request } = harness();
    await request({ id: "msg_1" }, 0, { onPayload: (payload) => ({ ...(payload as object), system: "edited" }) });
    expect(sent[0]).toEqual({ model: "claude-opus", system: "edited", diagnostics: { previous_message_id: null } });
  });

  it("leaves cache warming, uncached summaries, and other providers out of the chain", async () => {
    const { lines, sent, request } = harness();
    await request({ id: "msg_1" }, 0);
    await request({ id: "msg_warm" }, 10, { maxTokens: 1, maxRetries: 0 });
    await request({ id: "msg_summary" }, 20, { cacheRetention: "none" });
    await request({ id: "resp_1" }, 30, {}, codex);
    await request({ id: "msg_2" }, 40);

    expect(sent.map((body) => body.diagnostics)).toEqual([{ previous_message_id: null }, undefined, undefined, undefined, { previous_message_id: "msg_1" }]);
    expect(lines).toHaveLength(2);
  });

  it("stops asking once the provider refuses the field", async () => {
    const { lines, sent, request } = harness();
    await request({ error: "400 diagnostics: Extra inputs are not permitted" }, 0);
    await request({ id: "msg_2" }, 10);

    expect(sent.map((body) => body.diagnostics)).toEqual([{ previous_message_id: null }, undefined]);
    expect(lines.map((line) => line.event)).toEqual(["pi prompt cache diagnostics refused"]);
  });
});
