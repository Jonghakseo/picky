import { describe, expect, it } from "vitest";
import { readDeviceCallerIdentity } from "./caller-context.js";

const context = { bindingId: "binding-1", sessionId: "pickle-1", piSessionId: "pi-1", generation: 0 };

describe("readDeviceCallerIdentity", () => {
  it("uses the binding of the shell's own Pi session", () => {
    expect(readDeviceCallerIdentity({ PICKY_CLI_CONTEXT: JSON.stringify(context), PI_SESSION_ID: "pi-1", PICKY_AGENTD_SESSION_ID: "pickle-1" }))
      .toEqual({ callerContext: context });
  });

  it("names the parent session of a nested agent that inherited another Pi session's binding instead of failing", () => {
    expect(readDeviceCallerIdentity({ PICKY_CLI_CONTEXT: JSON.stringify(context), PI_SESSION_ID: "pi-subagent" }))
      .toEqual({ parentSessionId: "pickle-1" });
  });

  it("names the Pickle whose child daemon started the process when no binding was injected", () => {
    expect(readDeviceCallerIdentity({ PICKY_AGENTD_SESSION_ID: "pickle-7", PI_SESSION_ID: "pi-subagent" })).toEqual({ parentSessionId: "pickle-7" });
  });

  it("leaves a terminal or script outside Picky unnamed", () => {
    expect(readDeviceCallerIdentity({ PI_SESSION_ID: "pi-terminal" })).toEqual({});
    expect(readDeviceCallerIdentity({ PICKY_CLI_CONTEXT: "not json" })).toEqual({});
  });
});
