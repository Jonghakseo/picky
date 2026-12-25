import { describe, expect, it } from "vitest";

import { sendFailureKey } from "./send-failure";

describe("the reason a message did not go out", () => {
  it("says the Mac is away when it is", () => {
    expect(sendFailureKey({ code: "macOffline" })).toBe("remote.room.composer.macOffline");
  });

  // parity: P23-027
  it("separates a restart that will pass from a runtime that cannot come back", () => {
    expect(sendFailureKey({ code: "rejected", reason: "runtimeRestarting" })).toBe("hud.composer.sendError.restarting");
    expect(sendFailureKey({ code: "rejected", reason: "runtimeUnavailable" })).toBe("hud.composer.sendError.unavailable");
  });

  it("explains a timed message the Mac cannot schedule", () => {
    expect(sendFailureKey({ code: "rejected", reason: "delayedActionUnavailable" })).toBe("remote.room.composer.scheduleUnavailable");
  });

  it("says Always allow is chosen on the Mac when the gateway refused it", () => {
    expect(sendFailureKey({ code: "rejected", reason: "vaultScopeMacOnly" })).toBe("remote.room.vault.alwaysRefused");
  });

  it("does not promise a message was lost when no answer came", () => {
    expect(sendFailureKey({ code: "timeout" })).toBe("hud.composer.sendError.unconfirmed");
  });

  it("falls back to the general copy for any other refusal", () => {
    expect(sendFailureKey({ code: "rejected" })).toBe("remote.room.composer.sendFailed");
    expect(sendFailureKey({ code: "rejected", reason: "archive_mode_required" })).toBe("remote.room.composer.sendFailed");
  });
});
