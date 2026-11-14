import type { WebSocket } from "ws";
import { expect, it } from "vitest";
import { SubagentRoleError, type SubagentsView } from "../../domain/subagent-roles.js";
import type { EventPayload } from "../slice-contract.js";
import { SUBAGENTS_UNAVAILABLE, subagentsCommandHandlers, type SubagentsPort } from "./handlers.js";

const state: SubagentsView = { enabled: true, roles: [], deletedBuiltins: [] };
const base = { protocolVersion: "2026-08-25" } as const;

function harness(subagents?: Partial<SubagentsPort>) {
  const sent: EventPayload[] = [];
  const handlers = subagentsCommandHandlers({
    socket: {} as WebSocket,
    subagents: subagents as SubagentsPort | undefined,
    send: (_socket, event) => { sent.push(event); },
  });
  return { handlers, sent };
}

it("answers a refused save with the reason code, so the app can word it", async () => {
  const { handlers, sent } = harness({
    saveRole: async () => { throw new SubagentRoleError("name_taken", 'A role named "doc-writer" already exists.'); },
  });
  await handlers.saveSubagentRole({ ...base, id: "c1", type: "saveSubagentRole", name: "doc-writer", description: "d", tier: "fast", prompt: "p" });
  expect(sent).toEqual([{ type: "subagentsResult", commandId: "c1", ok: false, errorCode: "name_taken", errorMessage: 'A role named "doc-writer" already exists.' }]);
});

it("passes a rename and the switch through, and answers with the state after it", async () => {
  const calls: unknown[] = [];
  const { handlers, sent } = harness({
    saveRole: async (input) => { calls.push(input); return state; },
    setEnabled: async (enabled) => { calls.push(enabled); return { ...state, enabled }; },
  });
  await handlers.saveSubagentRole({ ...base, id: "c1", type: "saveSubagentRole", name: "writer", originalName: "doc-writer", description: "d", tier: "balanced", prompt: "p" });
  await handlers.setSubagentsEnabled({ ...base, id: "c2", type: "setSubagentsEnabled", enabled: false });
  expect(calls).toEqual([{ name: "writer", originalName: "doc-writer", description: "d", tier: "balanced", prompt: "p" }, false]);
  expect(sent[1]).toEqual({ type: "subagentsResult", commandId: "c2", ok: true, state: { ...state, enabled: false } });
});

it("says so on a daemon that does not own the roles", async () => {
  const { handlers, sent } = harness();
  await handlers.getSubagents({ ...base, id: "c1", type: "getSubagents" });
  expect(sent).toEqual([{ type: "subagentsResult", commandId: "c1", ok: false, errorMessage: SUBAGENTS_UNAVAILABLE }]);
});
