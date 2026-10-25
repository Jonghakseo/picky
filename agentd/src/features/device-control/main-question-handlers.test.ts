import { EventEmitter } from "node:events";
import type { WebSocket } from "ws";
import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "../../protocol-base.js";
import { CommandEnvelopeSchema, type PickyExtensionUiRequest } from "../../protocol.js";
import type { EventPayload } from "../slice-contract.js";
import { mainQuestionCommandHandlers } from "./main-question-handlers.js";

const question = { id: "q-1", sessionId: "picky", method: "askUserQuestion", title: "Allow?", questions: [], createdAt: "2026-05-01T00:00:00.000Z" } satisfies PickyExtensionUiRequest;

function ask(id = "cmd-ask") {
  const parsed = CommandEnvelopeSchema.parse({ protocolVersion: PROTOCOL_VERSION, id, type: "askMainQuestion", request: question });
  if (parsed.type !== "askMainQuestion") throw new Error("Expected askMainQuestion");
  return parsed;
}

function harness() {
  const socket = new EventEmitter() as unknown as WebSocket;
  const sent: EventPayload[] = [];
  const withdrawn: string[] = [];
  let answer!: (value: unknown) => void;
  const handlers = mainQuestionCommandHandlers({
    socket,
    askMainQuestion: () => new Promise((resolve) => { answer = resolve; }),
    withdrawMainQuestion: (requestId) => { withdrawn.push(requestId); },
    send: (_socket, event) => { sent.push(event); },
  });
  return { handlers, socket, sent, withdrawn, answer: (value: unknown) => answer(value) };
}

describe("main question command handlers", () => {
  it("answers the asking command with the value, keyed by its command id", async () => {
    const { handlers, sent, answer } = harness();

    const pending = handlers.askMainQuestion(ask());
    answer({ answers: [{ choice: "allowAlways" }] });
    await pending;

    expect(sent).toEqual([{ type: "mainQuestionAnswered", commandId: "cmd-ask", requestId: "q-1", value: { answers: [{ choice: "allowAlways" }] } }]);
  });

  it("withdraws the question when the asking socket closes, and stops listening once it is answered", async () => {
    const { handlers, socket, withdrawn, answer } = harness();
    const pending = handlers.askMainQuestion(ask());

    socket.emit("close");
    expect(withdrawn).toEqual(["q-1"]);
    answer({ cancelled: true });
    await pending;
    expect(socket.listenerCount("close")).toBe(0);
  });

  it("rejects a question that is not an askUserQuestion request", () => {
    const parsed = CommandEnvelopeSchema.safeParse({ protocolVersion: PROTOCOL_VERSION, id: "c", type: "askMainQuestion", request: { ...question, method: "confirm" } });

    expect(parsed.success).toBe(false);
  });
});
