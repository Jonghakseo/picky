import { describe, expect, it } from "vitest";
import {
  PICKY_CLI_CONTEXT_ENV_VAR,
  type PickyCliCallerContext,
  pickyCliCallerContextExport,
  withPickyCliCallerContext,
} from "./picky-cli-context.js";

const context: PickyCliCallerContext = {
  bindingId: "binding-1",
  sessionId: "pickle-7",
  piSessionId: "pi-abc",
  generation: 2,
};

describe("caller context command injection", () => {
  it("keeps the model's command intact underneath the export", () => {
    const command = "cd /tmp && picky whoami --json";

    expect(withPickyCliCallerContext(command, context)).toBe(`${pickyCliCallerContextExport(context)}\n${command}`);
  });

  it("does not stack exports when the same context is applied twice", () => {
    const once = withPickyCliCallerContext("echo hi", context);

    expect(withPickyCliCallerContext(once, context)).toBe(once);
  });

  // The shell-level proof that a hostile value stays inside the variable lives in
  // runtime/picky-cli-context.test.ts, where the statement runs through a real shell.
  it("exports a single shell-quoted statement", () => {
    const statement = pickyCliCallerContextExport(context);

    expect(statement.startsWith(`export ${PICKY_CLI_CONTEXT_ENV_VAR}='`)).toBe(true);
    expect(statement.endsWith("'")).toBe(true);
    expect(statement.split("\n")).toHaveLength(1);
  });
});
