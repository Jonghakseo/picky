import { describe, expect, it } from "vitest";
import { AsyncTaskCommandSchema } from "../domain/async-task-contract.js";
import { CommandEnvelopeSchema } from "../protocol.js";
import { ASYNC_TASK_KIND_CLASSES, HOST_HANDLED_COMMAND_TYPES, HOST_ONLY_COMMAND_TYPES, SESSION_COMMAND_CLASSES, classAgreesWithRoute, commandClass } from "./command-classes.js";
import { NESTED_SESSION_COMMAND_ROUTES, SESSION_COMMAND_ROUTES, type SessionCommandType } from "./command-routing.js";

/** Every command the protocol has, with whether it names a session at the top level. */
function protocolCommands(): Array<{ type: string; hasSessionId: boolean }> {
  return CommandEnvelopeSchema.options.map((option) => {
    const shape = option.shape as Record<string, { value?: unknown }>;
    return { type: String(shape.type?.value), hasSessionId: "sessionId" in shape };
  });
}

describe("command classes", () => {
  it("classifies every command that names a session, and nothing else", () => {
    const named = protocolCommands().filter((command) => command.hasSessionId).map((command) => command.type).sort();
    expect(Object.keys(SESSION_COMMAND_CLASSES).sort()).toEqual(named);
    // The table is exactly the routing table's keys: 43 owner-routed commands first, then the primary-routed ones.
    expect(Object.keys(SESSION_COMMAND_CLASSES).sort()).toEqual(Object.keys(SESSION_COMMAND_ROUTES).sort());
  });

  it("classifies every kind the nested asyncTaskCommand carries, and names every command with a nested session id in the routing table", () => {
    const kinds = AsyncTaskCommandSchema.options.map((option) => String((option.shape as Record<string, { value?: unknown }>).type?.value)).sort();
    expect(Object.keys(ASYNC_TASK_KIND_CLASSES).sort()).toEqual(kinds);
    expect(Object.keys(NESTED_SESSION_COMMAND_ROUTES)).toEqual(["asyncTaskCommand", "validateCliCaller", "whoami", "runDeviceControl"]);
  });

  it("agrees with the routing table: a primary-routed command is primary or host-only, an owner-routed one is neither", () => {
    for (const type of Object.keys(SESSION_COMMAND_CLASSES) as SessionCommandType[]) expect(classAgreesWithRoute(type), type).toBe(true);
  });

  it("covers the 54 owner-routed commands (50 with a session id and the nested asyncTaskCommand, validateCliCaller, whoami, and runDeviceControl) and the 1 primary-routed session command, plus the 2 lease commands", () => {
    const owner = Object.entries(SESSION_COMMAND_ROUTES).filter(([, route]) => route.to === "owner").map(([type]) => type);
    const primary = Object.entries(SESSION_COMMAND_ROUTES).filter(([, route]) => route.to === "primary").map(([type]) => type);
    // `duplicatePickleSession` is owner-routed: its `sessionId` is the copy's, which a child the Host starts creates.
    expect(owner).toHaveLength(51);
    expect(Object.keys(NESTED_SESSION_COMMAND_ROUTES)).toHaveLength(4);
    expect(primary.filter((type) => !HOST_ONLY_COMMAND_TYPES.has(type))).toHaveLength(1);
    expect(primary.filter((type) => HOST_ONLY_COMMAND_TYPES.has(type))).toHaveLength(2);
  });

  it("makes only the lease commands and the Host's own list request host-only", () => {
    expect([...HOST_ONLY_COMMAND_TYPES].sort()).toEqual(["lendSessionLease", "listLentSessionLeases", "listOwnedSessions", "returnSessionLease"]);
  });

  it("classifies the commands of the Host's own protocols as the Host's, and no daemon schema carries them", () => {
    const daemonTypes = new Set(protocolCommands().map((command) => command.type));
    // The dock, the folders, the settings and the repositories have 24; the activity ledger and Vault import add 6, remote access 30
    // (two of them a phone's dictation), the plugin catalog 12, the scheduled jobs 4, the Vault's values 5.
    expect(HOST_HANDLED_COMMAND_TYPES.size).toBe(81);
    for (const type of HOST_HANDLED_COMMAND_TYPES) {
      expect(commandClass({ type }), type).toBe("hostHandled");
      expect(daemonTypes.has(type), type).toBe(false);
      expect(Object.keys(SESSION_COMMAND_CLASSES), type).not.toContain(type);
    }
  });

  it("classifies by effect where the payload decides", () => {
    expect(commandClass({ type: "setSessionArchived", archived: true })).toBe("record");
    expect(commandClass({ type: "setSessionArchived", archived: false })).toBe("runtime");
    expect(commandClass({ type: "setPickleArchived", archived: true })).toBe("record");
    expect(commandClass({ type: "setPickleArchived", archived: false })).toBe("runtime");
    expect(commandClass({ type: "setTerminalSessionTailEnabled", enabled: false })).toBe("record");
    expect(commandClass({ type: "setTerminalSessionTailEnabled", enabled: true })).toBe("runtime");
    expect(commandClass({ type: "asyncTaskCommand", command: { type: "prepareRuntimeRelease" } })).toBe("record");
    expect(commandClass({ type: "validateCliCaller" })).toBe("record");
    expect(commandClass({ type: "whoami" })).toBe("record");
    expect(commandClass({ type: "controlPickle", pickleAction: "abort" })).toBe("record");
    expect(commandClass({ type: "controlPickle", pickleAction: "steer" })).toBe("runtime");
    expect(commandClass({ type: "controlPickle", pickleAction: "followUp" })).toBe("runtime");
    expect(commandClass({ type: "followUp" })).toBe("runtime");
    expect(commandClass({ type: "getToolHistoryDetail" })).toBe("neverHeld");
  });

  it("gives a command it does not know the class that starts no child", () => {
    expect(commandClass({ type: "somethingNew" })).toBe("record");
    expect(commandClass({ type: "asyncTaskCommand", command: { type: "somethingNew" } })).toBe("record");
  });

  it("starts a child for exactly the commands that act on a runtime", () => {
    const runtime = Object.entries(SESSION_COMMAND_CLASSES).filter(([, commandClass]) => commandClass === "runtime").map(([type]) => type).sort();
    expect(runtime).toEqual([
      "autocompleteApply", "autocompleteQuery", "cancelScheduledMessage", "clearQueue", "controlPickle", "cycleSessionModel", "cycleSessionThinkingLevel", "editQueuedFollowUp", "editScheduledMessage",
      "followUp", "getAutocompleteCapabilities", "listRewindTargets", "listSessionRuntimeOptions", "listSlashCommands", "recoverWorkingDirectory", "removeQueuedInput", "rewindSession",
      "scheduleMessage", "sendQueuedFollowUpNow", "sendScheduledMessageNow", "setSessionFastMode", "setSessionModel", "setSessionThinkingLevel", "setTerminalSessionTailEnabled", "steer", "syncTerminalSession", "undoRewind", "warmSession",
    ]);
  });
});
