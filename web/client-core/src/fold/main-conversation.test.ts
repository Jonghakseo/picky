import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { HostFrame } from "../host/host-client";
import { MainConversation } from "./main-conversation";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../../../contracts/protocol/${name}.event.json`, import.meta.url), "utf8")) as HostFrame;
const message = (text: string, second = 0) => ({ role: "assistant", text, createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, second)).toISOString() });

function started(): MainConversation {
  const main = new MainConversation();
  main.turnStarted();
  main.receive({ type: "mainActivityUpdated", activity: { kind: "thinking" } });
  return main;
}

describe("the end of a main turn", () => {
  // parity: P23-083
  it("goes on after a step's reply and after a step that only drew something", () => {
    const main = started();
    main.receive(fixture("quick-reply-main-step"));
    main.receive({ ...fixture("main-turn-settled"), isFinal: false });
    expect(main.state()).toMatchObject({ busy: true, activity: { kind: "thinking" } });
  });

  it.each(["quick-reply", "quick-reply-provider-auth-required", "quick-reply-task-completion", "main-turn-settled"])("ends with %s", (name) => {
    const main = started();
    main.receive(fixture(name));
    expect(main.state()).toMatchObject({ busy: false, activity: null });
  });

  it("does not end with a Pickle's own spoken reply", () => {
    const main = started();
    main.receive({ ...fixture("quick-reply"), replyKind: "main", sessionId: "session-1" });
    expect(main.state().busy).toBe(true);
  });
});

describe("the main transcript", () => {
  // parity: P23-078, P23-079, P23-080
  it("is unknown until it arrives, keeps the newest 100 with stable ids, and empties at once for a new conversation", () => {
    const main = new MainConversation();
    expect(main.state()).toMatchObject({ loaded: false, messages: { items: [] } });
    main.receive({ type: "mainMessagesSnapshot", messages: Array.from({ length: 100 }, (_, index) => message(`m${index}`)) });
    const last = main.state().messages.items.at(-1)!;
    main.receive({ type: "mainMessageAppended", message: message("newest") });
    const { items } = main.state().messages;
    expect(items).toHaveLength(100);
    expect(items[0]?.text).toBe("m1");
    expect(items.at(-2)).toEqual(last);
    expect(new Set(items.map(({ id }) => id)).size).toBe(100);
    main.cleared();
    expect(main.state()).toMatchObject({ loaded: true, messages: { items: [], older: 0 } });
  });

  // parity: P23-069
  it("closes a question only for the cancel that names it", () => {
    const main = new MainConversation();
    main.receive({ type: "mainExtensionUiRequested", request: { id: "new", sessionId: "main", method: "confirm", createdAt: "2026-12-01T00:00:00.000Z" } });
    main.receive({ type: "mainExtensionUiCancelled", requestId: "old" });
    expect(main.state().question?.id).toBe("new");
    main.receive({ type: "mainExtensionUiCancelled", requestId: "new" });
    expect(main.state().question).toBeNull();
  });

  // parity: P23-110, P23-130
  it("replaces tasks and decisions with every broadcast and keeps them while disconnected", () => {
    const main = new MainConversation();
    const frame = fixture("main-tasks-updated");
    main.receive(frame);
    main.disconnected();
    expect(main.state()).toMatchObject({ tasks: frame.tasks, decisions: frame.decisions });
    main.receive({ type: "mainTasksUpdated", tasks: [], decisions: [] });
    expect(main.state()).toMatchObject({ tasks: [], decisions: [] });
  });
});
