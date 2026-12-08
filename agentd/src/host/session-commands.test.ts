import { describe, expect, it } from "vitest";
import { SessionCommands } from "./session-commands.js";
import type { WakeOutcome } from "./scheduled-message-wake.js";

type Target = { kind: "primary" } | { kind: "child"; sessionId: string; generation: number };

function harness(options: { child?: () => { sessionId: string; generation: number; port: number } | undefined; wake?: (sessionId: string) => WakeOutcome; send?: (target: Target) => Promise<void> } = {}) {
  const sent: Array<{ target: Target; body: Record<string, unknown> }> = [];
  const woke: string[] = [];
  let now = 0;
  const commands = new SessionCommands({
    topology: { childFor: () => options.child?.() },
    wake: (sessionId) => {
      woke.push(sessionId);
      return options.wake?.(sessionId) ?? "starting";
    },
    links: { sendToDaemon: async (target, body) => { sent.push({ target, body }); await options.send?.(target); } },
    sleep: async (ms) => { now += ms; },
    now: () => now,
  });
  return { commands, sent, woke };
}

describe("the Host's command to a Pickle's daemon", () => {
  it("goes straight to a child that is running", async () => {
    const { commands, sent, woke } = harness({ child: () => ({ sessionId: "s1", generation: 3, port: 1 }) });
    await commands.send("s1", { type: "followUp", sessionId: "s1", text: "hi" }, { wake: true, timeoutMs: 5_000 });
    expect(sent).toEqual([{ target: { kind: "child", sessionId: "s1", generation: 3 }, body: { type: "followUp", sessionId: "s1", text: "hi" } }]);
    expect(woke).toEqual([]);
  });

  it("wakes a sleeping child and sends once it is there, trying a fresh child again if it has not loaded the session", async () => {
    let ready = false;
    let refusals = 1;
    const { commands, sent, woke } = harness({
      child: () => (ready ? { sessionId: "s1", generation: 1, port: 1 } : undefined),
      wake: () => {
        ready = true;
        return "starting";
      },
      send: async () => {
        if (refusals-- > 0) throw new Error("Session not found");
      },
    });
    await commands.send("s1", { type: "followUp", sessionId: "s1", text: "hi" }, { wake: true, timeoutMs: 5_000 });
    expect(woke).toEqual(["s1"]);
    const toChild = { target: { kind: "child", sessionId: "s1", generation: 1 }, body: { type: "followUp", sessionId: "s1", text: "hi" } };
    expect(sent).toEqual([toChild, toChild]);
  });

  it("goes to the primary for a Pickle no child can serve", async () => {
    const { commands, sent } = harness({ wake: () => "unavailable" });
    await commands.send("legacy", { type: "followUp", sessionId: "legacy", text: "hi" }, { wake: true, timeoutMs: 5_000 });
    expect(sent[0]?.target).toEqual({ kind: "primary" });
  });

  it("does not wake a child for a note, and gives up when the child never comes", async () => {
    const { commands, sent, woke } = harness();
    await commands.send("s1", { type: "recordSystemNote", sessionId: "s1", text: "n" }, { wake: false, timeoutMs: 5_000 });
    expect(sent[0]?.target).toEqual({ kind: "primary" });
    expect(woke).toEqual([]);
    await expect(commands.send("s1", { type: "followUp", sessionId: "s1", text: "hi" }, { wake: true, timeoutMs: 2_000 })).rejects.toThrow("did not start in time");
  });
});
