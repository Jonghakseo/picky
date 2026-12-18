import { describe, expect, it } from "vitest";
import { RemoteClientMessageSchema, RemoteQuerySchema } from "./protocol.js";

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

describe("the phone's room.open", () => {
  it("still opens the room when what it says it holds cannot be read", () => {
    expect(RemoteClientMessageSchema.parse({ type: "room.open", roomId: "p1", have: { epoch: "e1", revision: -1, base: "" } })).toEqual({ type: "room.open", roomId: "p1" });
    expect(RemoteClientMessageSchema.parse({ type: "room.open", roomId: "p1", have: { epoch: "e1", revision: 4, base: "g.1" } }))
      .toEqual({ type: "room.open", roomId: "p1", have: { epoch: "e1", revision: 4, base: "g.1" } });
  });
});
