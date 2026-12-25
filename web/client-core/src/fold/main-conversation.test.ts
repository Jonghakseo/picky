import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostFrame } from "../host/host-client";
import { stackActivity } from "./main-activities";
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

const tool = (toolCallId: string, status: "running" | "succeeded" = "running") => ({ kind: "tool", toolCallId, toolName: "read", status, argsPreview: "{}" }) as const;
const active = (activity?: object) => ({ type: "mainActivityUpdated", ...(activity ? { activity } : {}) });

describe("the card of what the agent does", () => {
  afterEach(() => vi.useRealTimers());

  // parity: P16-026, P23-086
  it("keeps the last tool and the one before it, and a thought replaces them", () => {
    const [first, second, third] = [tool("1"), tool("2"), tool("3")];
    const done = stackActivity({ kind: "tool", toolCallId: "1", status: "succeeded" }, stackActivity(first, []));
    expect(done).toEqual([{ ...first, status: "succeeded" }]);
    expect(stackActivity(third, stackActivity(second, done)).map(({ toolCallId }) => toolCallId)).toEqual(["2", "3"]);
    expect(stackActivity({ kind: "tool", toolCallId: "9", status: "succeeded" }, done)).toEqual(done);
    expect(stackActivity(first, [{ kind: "thinking" }])).toEqual([first]);
    expect(stackActivity({ kind: "thinking" }, done)).toEqual([{ kind: "thinking" }]);
  });

  // parity: P13-110, P23-087, P23-089
  it("stays two seconds beside the reply, fades for a quarter, and is no live work meanwhile", () => {
    vi.useFakeTimers();
    let changes = 0;
    const main = new MainConversation(() => { changes += 1; });
    main.receive(active(tool("1")));
    expect(main.state()).toMatchObject({ busy: true, activityCard: { phase: "live", activities: [{ toolCallId: "1" }] } });
    main.receive(active());
    const phases = [1_999, 1, 249, 1].map((time) => {
      vi.advanceTimersByTime(time);
      const { busy, activityCard: { phase, activities } } = main.state();
      return [busy, phase, activities.length];
    });
    expect(phases).toEqual([[false, "lingering", 1], [false, "fading", 1], [false, "fading", 1], [false, "live", 0]]);
    expect(changes).toBe(2);
  });

  // parity: P13-110, P23-088
  it("comes back to life with the next step, and is gone at once when the turn was stopped, lost or left", () => {
    vi.useFakeTimers();
    const card = (main: MainConversation) => { const { phase, activities } = main.state().activityCard; return [phase, activities.length]; };
    const lingering = () => {
      const main = new MainConversation();
      main.receive(active(tool("1")));
      main.receive(active(tool("1", "succeeded")));
      main.receive({ ...fixture("main-turn-settled"), isFinal: false });
      expect(card(main)).toEqual(["lingering", 1]);
      return main;
    };
    const next = lingering();
    vi.advanceTimersByTime(1_900);
    next.receive(active(tool("2")));
    vi.advanceTimersByTime(5_000);
    expect(card(next)).toEqual(["live", 2]);
    for (const end of ["turnEnded", "activityCleared", "cleared", "disconnected"] as const) {
      const main = lingering();
      main[end]();
      expect(card(main), end).toEqual(["live", 0]);
    }
  });
});

describe("the question the panel shows", () => {
  const request = (id: string) => ({ id, sessionId: "main", method: "askUserQuestion", createdAt: "2026-12-01T00:00:00.000Z" }) as const;

  // parity: P14-189
  it("is this app's own first, in order, and answered here; one whose run ended disappears", () => {
    const main = new MainConversation();
    const answers: unknown[] = [];
    const shown = () => main.state().question?.id;
    main.receive({ type: "mainExtensionUiRequested", request: request("agent") });
    for (const id of ["one", "two", "three"]) main.questions.ask(request(id), (value) => answers.push([id, value]));
    expect(shown()).toBe("one");
    expect(main.questions.answerOwn("one", { value: { answer: "allow" } })).toBe(true);
    expect(shown()).toBe("two");
    main.questions.withdraw("two");
    expect(shown()).toBe("three");
    // The agent's question goes with the connection, the app's own does not.
    main.disconnected();
    expect(shown()).toBe("three");
    main.receive({ type: "mainExtensionUiRequested", request: request("agent") });
    main.questions.answerOwn("three", undefined);
    expect([shown(), main.questions.answerOwn("agent", {}), main.questions.answerOwn("one", {})]).toEqual(["agent", false, false]);
    expect(answers).toEqual([["one", { value: { answer: "allow" } }], ["three", { cancelled: true }]]);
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

  // parity: P23-081
  it("knows a message by its time, its writer and its words, also after the list was sent again", () => {
    const main = new MainConversation();
    const list = [message("same"), message("same"), message("other"), { ...message("same"), role: "user" }];
    main.receive({ type: "mainMessagesSnapshot", messages: [message("gone", 9), ...list] });
    const ids = () => main.state().messages.items.map(({ id }) => id);
    const before = ids().slice(1);
    expect(new Set(before).size).toBe(4);
    main.disconnected();
    main.receive({ type: "mainMessagesSnapshot", messages: list });
    expect(ids()).toEqual(before);
    // The user's words stay the user's when the same words of the agent have left.
    main.receive({ type: "mainMessagesSnapshot", messages: list.slice(3) });
    expect(ids()).toEqual(before.slice(3));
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
