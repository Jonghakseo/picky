import { describe, expect, it } from "vitest";
import { RemoteQuerySchema } from "./protocol.js";

describe("the phone's session.diff query", () => {
  it("names one of the review window's two scopes and no folder", () => {
    for (const scope of ["uncommitted", "branch"]) {
      expect(RemoteQuerySchema.parse({ type: "session.diff", sessionId: "s1", scope, cwd: "/etc" })).toEqual({ type: "session.diff", sessionId: "s1", scope });
    }
  });

  it("refuses the old unstaged/staged view, so an open tab with the old code gets the gateway's error and not a diff", () => {
    expect(RemoteQuerySchema.safeParse({ type: "session.diff", sessionId: "s1", view: "staged" }).success).toBe(false);
    expect(RemoteQuerySchema.safeParse({ type: "session.diff", sessionId: "s1", scope: "staged" }).success).toBe(false);
  });
});
