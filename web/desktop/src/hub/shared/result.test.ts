import { expect, it } from "vitest";
import { refusal } from "./result";

const failure = (code: string, part: object = {}) => refusal({ code, message: "words", uncertain: false, ...part });

// parity: P09-216, P09-217
it("tells an answer that was late from a connection that went, and keeps the daemon's own code", () => {
  expect(failure("noAnswer", { uncertain: true, noAnswer: "timeout" }).failure).toEqual({ kind: "timedOut" });
  expect(failure("noAnswer", { uncertain: true, noAnswer: "disconnected" }).failure).toEqual({ kind: "disconnected" });
  expect(failure("notConnected").failure).toEqual({ kind: "disconnected" });
  expect(failure("duplicateTitle").failure).toEqual({ kind: "rejected", code: "duplicateTitle", detail: "words" });
  expect(failure("failed").failure).toEqual({ kind: "rejected", detail: "words" });
});
