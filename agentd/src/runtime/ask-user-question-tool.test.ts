import { describe, expect, it } from "vitest";
import { createPickyAskUserQuestionTool } from "./ask-user-question-tool.js";
import { ExtensionUiBridge } from "./extension-ui-bridge.js";
import type { PickyExtensionUiRequest } from "../protocol.js";

describe("picky ask_user_question tool", () => {
  it("documents that allowOther defaults to true unless explicitly disabled", () => {
    const tool = createPickyAskUserQuestionTool();

    expect(tool.description).toContain("enabled by default when allowOther is omitted");
    expect(tool.promptGuidelines).toContain("Omit allowOther to include Other by default; set it to false only when the option list is exhaustive.");
  });

  it("routes form requests through the Picky extension UI bridge", async () => {
    const tool = createPickyAskUserQuestionTool();
    const calls: unknown[] = [];

    const result = await tool.execute(
      "tool-1",
      {
        title: "복합 폼",
        description: "테스트",
        questions: [
          { id: "priority", type: "radio", prompt: "우선순위", options: ["P0", "P1"], allowOther: true },
          { id: "scope", type: "checkbox", prompt: "영향 범위", options: [{ value: "api", label: "API" }] },
          { id: "memo", type: "text", prompt: "메모", required: false },
        ],
      },
      undefined,
      undefined,
      {
        hasUI: true,
        ui: {
          askUserQuestion: async (request: unknown) => {
            calls.push(request);
            return { priority: "P1", scope: ["api"], memo: "확인" };
          },
        },
      } as never,
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ title: "복합 폼" });
    expect((calls[0] as { questions: Array<{ id: string }> }).questions[0]).toMatchObject({ id: "priority" });
    const text = textContent(result);
    expect(text).toContain("| priority | P1 |");
    expect(text).toContain("| scope | api |");
    expect(result.details).toEqual({ value: { priority: "P1", scope: ["api"], memo: "확인" }, cancelled: false });
  });

  // parity: P21-167
  it("returns a cancellation result when the bridge resolves without an answer", async () => {
    const tool = createPickyAskUserQuestionTool();

    const result = await tool.execute(
      "tool-1",
      { questions: [{ id: "q1", type: "text" }] },
      undefined,
      undefined,
      { hasUI: true, ui: { askUserQuestion: async () => undefined } } as never,
    );

    expect(textContent(result)).toContain("dismissed without a submitted answer");
    expect(textContent(result)).toContain("treat it as the answer");
    expect(result.details).toEqual({ cancelled: true });
  });

  it("tells the model to read the user's next message as the answer when the user replied in chat", async () => {
    const tool = createPickyAskUserQuestionTool();
    const bridge = new ExtensionUiBridge("session-chat-reply");
    let requestId: string | undefined;
    bridge.on("request", (request: PickyExtensionUiRequest, waitsForInput: boolean) => { if (waitsForInput) requestId = request.id; });

    const running = tool.execute("tool-1", { questions: [{ id: "q1", type: "text" }] }, undefined, undefined, { hasUI: true, ui: bridge.createContext() } as never);
    await Promise.resolve();
    expect(bridge.answer(requestId!, { cancelled: true, answeredInChat: true })).toBe(true);
    const result = await running;

    expect(textContent(result)).toContain("answered in the chat instead of the form");
    expect(textContent(result)).toContain("before taking any other action");
    expect(textContent(result)).not.toContain("best judgment");
  });

  it("keeps a chat reply a plain dismissal for other extensions that ask through the same UI", async () => {
    const bridge = new ExtensionUiBridge("session-chat-reply-extension");
    let requestId: string | undefined;
    bridge.on("request", (request: PickyExtensionUiRequest, waitsForInput: boolean) => { if (waitsForInput) requestId = request.id; });
    const ui = bridge.createContext() as unknown as { askUserQuestion: (request: unknown) => Promise<unknown> };

    const asking = ui.askUserQuestion({ questions: [{ id: "q1", type: "text" }] });
    await Promise.resolve();
    bridge.answer(requestId!, { cancelled: true, answeredInChat: true });

    expect(await asking).toBeUndefined();
  });
});

function textContent(result: Awaited<ReturnType<ReturnType<typeof createPickyAskUserQuestionTool>["execute"]>>): string {
  const first = result.content[0];
  if (first?.type !== "text") throw new Error("Expected text content");
  return first.text;
}
