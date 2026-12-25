import { describe, expect, it } from "vitest";

import { recoveryBanner } from "./runtime-recovery";

const at = "2026-11-09T10:00:00.000Z";

describe("the runtime recovery banner", () => {
  it("is absent for a Pickle that never restarted", () => {
    expect(recoveryBanner(undefined, undefined, true)).toBeNull();
  });

  // parity: P03-169, P23-027
  it("informs while restarting, with nothing to press", () => {
    expect(recoveryBanner({ phase: "restarting", updatedAt: at }, undefined, true)).toMatchObject({ tone: "progress", dismissible: false, offersDuplicate: false });
  });

  // parity: P03-170, P23-027
  it("can be closed once restarted, and shows again for a later restart", () => {
    expect(recoveryBanner({ phase: "restarted", updatedAt: at }, undefined, true)).toMatchObject({ tone: "notice", dismissible: true });
    expect(recoveryBanner({ phase: "restarted", updatedAt: at }, at, true)).toBeNull();
    expect(recoveryBanner({ phase: "restarted", updatedAt: "2026-11-09T11:00:00.000Z" }, at, true)).not.toBeNull();
  });

  // parity: P03-171, P23-027
  it("offers duplicating after a failed restart only when there is a session file to copy", () => {
    expect(recoveryBanner({ phase: "failed", updatedAt: at }, undefined, true)).toMatchObject({
      tone: "warning",
      offersDuplicate: true,
      detailKey: "hud.runtimeRecovery.failed.body",
    });
    expect(recoveryBanner({ phase: "failed", updatedAt: at }, undefined, false)).toMatchObject({
      offersDuplicate: false,
      detailKey: "hud.runtimeRecovery.failed.bodyNoDuplicate",
    });
  });

  it("is not closable while it is a warning, even if the user closed an earlier notice", () => {
    expect(recoveryBanner({ phase: "failed", updatedAt: at }, at, true)).toMatchObject({ dismissible: false });
  });
});
