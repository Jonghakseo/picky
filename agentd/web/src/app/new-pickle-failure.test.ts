import { describe, expect, it } from "vitest";
import { newPickleFailureKey } from "./new-pickle-failure";

describe("New Pickle failure line", () => {
  it("says the worktree could not be made when the Host refused it, and the general line otherwise", () => {
    expect(newPickleFailureKey({ code: "rejected", reason: "pickleWorktreeFailed" })).toBe("remote.newPickle.worktreeFailed");
    expect(newPickleFailureKey({ code: "rejected" })).toBe("remote.newPickle.failed");
    expect(newPickleFailureKey({ code: "macOffline" })).toBe("remote.mac.offline.title");
  });
});
