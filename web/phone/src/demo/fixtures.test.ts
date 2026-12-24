import { describe, expect, it } from "vitest";

import { derivePresence, elapsedText } from "@ui/room/policy/presence";
import { demoSessions } from "./fixtures";

describe("demo fixtures", () => {
  it("show a working Pickle's elapsed time counted from when the demo opened", () => {
    const now = Date.now();
    const shown = demoSessions
      .map((session) => derivePresence(session, now))
      .filter((presence) => presence !== null && presence.phase !== "waitingForInput")
      .map((presence) => elapsedText(presence?.startedAt, now));
    expect(shown.length).toBeGreaterThan(0);
    // The fixtures span a few hours before the demo opened. On a fixed day they read "108884:03" by 2026-12.
    for (const text of shown) expect(Number(text?.split(":")[0])).toBeLessThan(5 * 60);
  });
});
