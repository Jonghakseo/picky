/**
 * The phone's `session.autocomplete.*` queries: each is one question to the Pickle's own daemon, answered by the reply that carries
 * the question's own id, so a query and an apply in flight together never take each other's answer.
 */
import { describe, expect, it } from "vitest";
import type { AuditLog } from "./audit.js";
import { executeQuery, type CommandContext } from "./command-executor.js";
import type { DaemonCommandInput, DaemonEvent, DaemonLink } from "./daemon-link.js";
import { RemoteQuerySchema } from "../remote/protocol.js";

function harness(replies: (id: string) => DaemonEvent[]) {
  const sent: Array<Record<string, unknown>> = [];
  const daemon = {
    request: async (input: DaemonCommandInput, match: (event: DaemonEvent) => boolean) => {
      const command = typeof input === "function" ? input("cmd-1") : input;
      sent.push(command as Record<string, unknown>);
      const reply = replies("cmd-1").find(match);
      if (!reply) throw new Error("daemon returned no reply");
      return reply;
    },
  } as unknown as DaemonLink;
  const context: CommandContext = {
    hubConnected: true,
    hubRequest: async () => undefined,
    daemon: () => daemon,
    resolveUploads: async () => [],
    waitForSession: async () => true,
    sessionFolder: () => undefined,
    queryRepository: async () => ({ document: {}, fingerprint: "f" }),
    audit: { record: () => {} } as unknown as AuditLog,
    onMainSend: () => {},
    onMainSettled: () => {},
  };
  return { context, sent };
}

const draft = { sessionId: "room1", generation: 3, lines: ["look at @sr", "next"], cursorLine: 0, cursorCol: 11 };

describe("session.autocomplete.query", () => {
  it("sends the draft lines and caret to the Pickle's daemon and returns the items with their prefix", async () => {
    const { context, sent } = harness((id) => [
      // Another question's reply on the same Pickle must not be taken.
      { type: "autocompleteSuggestionsSnapshot", sessionId: "room1", requestId: "someone-else", generation: 3, items: [{ value: "wrong", label: "wrong" }] },
      { type: "autocompleteSuggestionsSnapshot", sessionId: "room1", requestId: id, generation: 3, prefix: "@sr", items: [{ value: "@src/", label: "src/" }] },
    ]);
    const answer = await executeQuery(context, { type: "session.autocomplete.query", ...draft, force: true });
    expect(answer).toEqual({ generation: 3, prefix: "@sr", items: [{ value: "@src/", label: "src/" }] });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "autocompleteQuery", sessionId: "room1", generation: 3, lines: draft.lines, cursorLine: 0, cursorCol: 11, force: true });
  });
});

describe("session.autocomplete.apply", () => {
  it("returns the daemon's rewritten draft and caret for the chosen item", async () => {
    // Since Pi 1.11 a chosen file goes in as a plain path, without the `@` that opened the search.
    const { context, sent } = harness((id) => [
      { type: "autocompleteCompletionApplied", sessionId: "room1", requestId: id, generation: 3, lines: ["look at src/app.ts ", "next"], cursorLine: 0, cursorCol: 19 },
    ]);
    const item = { value: "@src/app.ts", label: "app.ts" };
    const answer = await executeQuery(context, { type: "session.autocomplete.apply", ...draft, item, prefix: "@sr" });
    expect(answer).toEqual({ generation: 3, lines: ["look at src/app.ts ", "next"], cursorLine: 0, cursorCol: 19 });
    expect(sent[0]).toMatchObject({ type: "autocompleteApply", item, prefix: "@sr" });
  });
});

describe("session.autocomplete.capabilities", () => {
  it("returns the generation and trigger characters, dropping anything that is not text", async () => {
    const { context } = harness((id) => [
      { type: "autocompleteCapabilitiesSnapshot", sessionId: "room1", requestId: id, generation: 2, triggerCharacters: ["#", 5, "$"] },
    ]);
    await expect(executeQuery(context, { type: "session.autocomplete.capabilities", sessionId: "room1" })).resolves.toEqual({
      generation: 2,
      triggerCharacters: ["#", "$"],
    });
  });
});

describe("autocomplete query schema", () => {
  it("refuses a draft with no lines or a negative caret", () => {
    expect(RemoteQuerySchema.safeParse({ type: "session.autocomplete.query", ...draft, lines: [] }).success).toBe(false);
    expect(RemoteQuerySchema.safeParse({ type: "session.autocomplete.query", ...draft, cursorCol: -1 }).success).toBe(false);
    expect(RemoteQuerySchema.safeParse({ type: "session.autocomplete.query", ...draft }).success).toBe(true);
  });
});
