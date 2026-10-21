import { describe, expect, it } from "vitest";
import { CommandEnvelopeSchema } from "../protocol.js";
import { FANOUT_COMMAND_TYPES, SESSION_COMMAND_ROUTES, routesToPrimary } from "./command-routing.js";

/** Every command type in the schema, with whether it has a top-level `sessionId`. */
function schemaCommands(): Array<{ type: string; hasSessionId: boolean }> {
  return CommandEnvelopeSchema.options.map((option) => {
    const shape = option.shape as Record<string, { value?: unknown }>;
    return { type: String(shape.type?.value), hasSessionId: "sessionId" in shape };
  });
}

describe("command routing table", () => {
  it("lists every command type that has a sessionId, so a new one is not misrouted by default", () => {
    const withSessionId = schemaCommands().filter((command) => command.hasSessionId).map((command) => command.type);
    expect(withSessionId.length).toBeGreaterThan(40);
    expect(withSessionId.filter((type) => !(type in SESSION_COMMAND_ROUTES))).toEqual([]);
  });

  it("has no entry for a command that no longer has a sessionId", () => {
    const withSessionId = new Set(schemaCommands().filter((command) => command.hasSessionId).map((command) => command.type));
    expect(Object.keys(SESSION_COMMAND_ROUTES).filter((type) => !withSessionId.has(type))).toEqual([]);
  });

  it("gives every primary entry a reason", () => {
    for (const [type, route] of Object.entries(SESSION_COMMAND_ROUTES)) {
      if (route.to === "primary") expect(route.reason.length, type).toBeGreaterThan(10);
    }
  });

  it("sends the CLI-entry commands and the completion delivery to the primary, and a session's own commands to its owner", () => {
    for (const type of ["notifyMainOfPickleCompletion", "controlPickle", "setPickleArchived", "deletePickle", "getPickle", "setPickleNotifications", "renamePickle", "renameStoredPickle", "completePickleHandoff"]) {
      expect(routesToPrimary(type), type).toBe(true);
    }
    for (const type of ["followUp", "steer", "abort", "deleteSession", "setSessionArchived", "createEmptyPickleSession", "renameSession"]) {
      expect(routesToPrimary(type), type).toBe(false);
    }
  });

  it("fans out only commands that exist in the schema and have no sessionId", () => {
    const commands = new Map(schemaCommands().map((command) => [command.type, command]));
    for (const type of FANOUT_COMMAND_TYPES) {
      expect(commands.get(type)?.hasSessionId, type).toBe(false);
    }
  });
});
