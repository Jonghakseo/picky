import { describe, expect, it } from "vitest";
import { CommandEnvelopeSchema } from "../protocol.js";
import { FANOUT_COMMAND_TYPES, type CommandRoute, NESTED_SESSION_COMMAND_ROUTES, SESSION_COMMAND_ROUTES, commandSessionId, routesToPrimary } from "./command-routing.js";

/** Node kinds the walker below understands; anything else fails the test rather than being skipped. */
const LEAF_KINDS = new Set(["string", "number", "boolean", "enum", "literal", "unknown", "any", "null", "bigint", "date", "transform"]);

type ZodDef = { type: string; shape?: Record<string, unknown>; options?: unknown[]; element?: unknown; valueType?: unknown; innerType?: unknown; getter?: () => unknown; items?: unknown[]; left?: unknown; right?: unknown; in?: unknown; out?: unknown };

/** The schema nodes a zod node wraps, and the path suffix each child adds (object keys are handled by the caller). */
function zodChildren(def: ZodDef): Array<[unknown, string]> {
  switch (def.type) {
    case "union": return (def.options ?? []).map((option) => [option, ""]);
    case "array": return [[def.element, "[]"]];
    case "record": return [[def.valueType, "{}"]];
    case "optional": case "nullable": case "default": case "catch": case "readonly": return [[def.innerType, ""]];
    case "lazy": return [[def.getter?.(), ""]];
    case "tuple": return (def.items ?? []).map((item) => [item, "[]"]);
    case "intersection": return [[def.left, ""], [def.right, ""]];
    case "pipe": return [[def.in, ""], [def.out, ""]];
    default:
      if (!LEAF_KINDS.has(def.type)) throw new Error(`The schema walk does not know the zod kind "${def.type}"`);
      return [];
  }
}

/**
 * Every field whose name contains `sessionId` (case-insensitive: `sessionId`, `piSessionId`,
 * `memberSessionIds`) below the top level of a command, as a dotted path (`[]` for arrays).
 */
function nestedSessionIdPaths(node: unknown, path: string, out: string[] = [], stack: unknown[] = []): string[] {
  const def = (node as { _zod?: { def: ZodDef } } | undefined)?._zod?.def;
  if (!def || stack.includes(node)) return out;
  const next = [...stack, node];
  if (def.type === "object") {
    for (const [key, value] of Object.entries(def.shape ?? {})) {
      const child = path === "" ? key : `${path}.${key}`;
      if (path !== "" && /sessionId/i.test(key)) out.push(child);
      nestedSessionIdPaths(value, child, out, next);
    }
    return out;
  }
  for (const [child, suffix] of zodChildren(def)) nestedSessionIdPaths(child, `${path}${suffix}`, out, next);
  return out;
}

/**
 * Nested session ids that were reviewed and do not decide which daemon acts, by command type and
 * path prefix. A routing one needs an entry in `NESTED_SESSION_COMMAND_ROUTES` instead.
 */
const NESTED_SESSION_IDS_NOT_ROUTING: Array<{ type: string; prefix: string; why: string }> = [
  { type: "asyncTaskCommand", prefix: "command.owner.", why: "the async owner record inside the command; the command's own sessionId selects the daemon" },
  { type: "whoami", prefix: "callerContext.piSessionId", why: "the Pi session the binding was bound to, compared with the binding itself; the daemon is picked by callerContext.sessionId" },
  { type: "validateCliCaller", prefix: "callerContext.piSessionId", why: "the Pi session the binding was bound to, compared with the binding itself; the daemon is picked by callerContext.sessionId" },
  { type: "runDeviceControl", prefix: "callerContext.piSessionId", why: "the Pi session the binding was bound to, compared with the binding itself; the daemon is picked by callerContext.sessionId" },
  { type: "renamePickle", prefix: "callerContext.", why: "the CLI caller's identity, checked against the top-level sessionId" },
  { type: "renameSession", prefix: "callerContext.", why: "the CLI caller's identity, checked against the top-level sessionId" },
  { type: "completePickleCreation", prefix: "session.", why: "the session the Host's client link reports for a Pickle it created: reply payload to a primary request, sent on that link's own connection and never relayed" },
  { type: "askMainQuestion", prefix: "request.sessionId", why: "the label the question carries for the main conversation; the main agent lives in the primary, which a command with no top-level sessionId always reaches" },
  { type: "publishDebugTrace", prefix: "records[].", why: "trace records the app publishes into the primary's ring; they are data, not a target" },
  { type: "completeInboxRequest", prefix: "result.", why: "the mailbox items the Host's link returns to an agent's inbox request: reply payload on that link's own connection, never relayed" },
  { type: "completeVaultRequest", prefix: "result.", why: "the requester the Host's link names in an approval prompt it returns to an agent's Vault request: reply payload on that link's own connection, never relayed" },
];

/** Every command's nested session id paths, by command type. */
function nestedSessionIds(): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const option of CommandEnvelopeSchema.options) {
    const type = String((option.shape as Record<string, { value?: unknown }>).type?.value);
    const found = nestedSessionIdPaths(option, "");
    if (found.length > 0) result.set(type, found);
  }
  return result;
}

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
    for (const type of ["notifyMainOfPickleCompletion", "lendSessionLease", "returnSessionLease"]) {
      expect(routesToPrimary(type), type).toBe(true);
    }
    for (const type of ["followUp", "steer", "abort", "deleteSession", "setSessionArchived", "createEmptyPickleSession", "duplicatePickleSession", "renameSession", "controlPickle", "getPickle", "setPickleNotifications", "setPickleArchived", "deletePickle", "renamePickle"]) {
      expect(routesToPrimary(type), type).toBe(false);
    }
  });

  it("fans out only commands that exist in the schema and have no sessionId", () => {
    const commands = new Map(schemaCommands().map((command) => [command.type, command]));
    for (const type of FANOUT_COMMAND_TYPES) {
      expect(commands.get(type)?.hasSessionId, type).toBe(false);
    }
  });

  it("names where a command's session id is nested, or says why a nested one does not route", () => {
    const unexplained: string[] = [];
    for (const [type, paths] of nestedSessionIds()) {
      const routing = (NESTED_SESSION_COMMAND_ROUTES as Record<string, { path: readonly string[] } | undefined>)[type]?.path.join(".");
      for (const path of paths) {
        if (path === routing) continue;
        if (NESTED_SESSION_IDS_NOT_ROUTING.some((entry) => entry.type === type && path.startsWith(entry.prefix))) continue;
        unexplained.push(`${type}: ${path}`);
      }
    }
    expect(unexplained).toEqual([]);
  });

  it("finds the audited nested ids, so the walk itself cannot go blind", () => {
    const found = nestedSessionIds();
    expect(found.get("asyncTaskCommand")).toContain("command.sessionId");
    expect(found.get("whoami")).toContain("callerContext.sessionId");
    expect(found.get("validateCliCaller")).toContain("callerContext.sessionId");
    const reviewed = [...NESTED_SESSION_IDS_NOT_ROUTING.map((entry) => entry.type), ...Object.keys(NESTED_SESSION_COMMAND_ROUTES)];
    expect([...found.keys()].sort()).toEqual([...new Set(reviewed)].sort());
  });

  it("points every nested entry at a string field of its command and not at a command with a top-level sessionId", () => {
    const found = nestedSessionIds();
    const commands = new Map(schemaCommands().map((command) => [command.type, command]));
    for (const [type, entry] of Object.entries(NESTED_SESSION_COMMAND_ROUTES)) {
      expect(found.get(type), type).toContain(entry.path.join("."));
      expect(commands.get(type)?.hasSessionId, type).toBe(false);
      const route = entry.route as CommandRoute;
      if (route.to === "primary") expect(route.reason.length, type).toBeGreaterThan(10);
    }
  });

  it("reads the session id from the top level or from the nested path of the command's type", () => {
    expect(commandSessionId({ type: "followUp", sessionId: "s1" })).toBe("s1");
    expect(commandSessionId({ type: "asyncTaskCommand", command: { sessionId: "s2", owner: { sessionId: "other" } } })).toBe("s2");
    expect(commandSessionId({ type: "asyncTaskCommand", sessionId: "top", command: {} })).toBeUndefined();
    expect(commandSessionId({ type: "asyncTaskCommand" })).toBeUndefined();
    expect(commandSessionId({ type: "validateCliCaller", callerContext: { sessionId: "s3", bindingId: "b" } })).toBe("s3");
    expect(commandSessionId({ type: "whoami", callerContext: { sessionId: "s4" } })).toBe("s4");
    expect(commandSessionId({ type: "listPickles" })).toBeUndefined();
  });
});
