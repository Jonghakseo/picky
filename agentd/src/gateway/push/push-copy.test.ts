/**
 * The title a push shows. A Pickle nobody has named yet is stored in English; the phone's room list shows it in the
 * phone's language, and the lock screen must say the same.
 */
import { describe, expect, it } from "vitest";
import { buildPushPayload, type PushNotification } from "./push-copy.js";

function completed(roomTitle: string, roomKind: "pickle" | "main" = "pickle"): PushNotification {
  return { kind: "completed", roomId: "s1", roomTitle, roomKind, badge: 1 };
}

describe("push titles", () => {
  it("puts an unnamed Pickle's title in the device's language", () => {
    expect(buildPushPayload(completed("New Pickle · agentd"), "ko").title).toBe("새 피클 · agentd");
    expect(buildPushPayload(completed("New Pickle · agentd"), "en").title).toBe("New Pickle · agentd");
    expect(buildPushPayload(completed("New Pickle"), "ko").title).toBe("새 피클");
  });

  it("keeps a Pickle's own name and the main room's title as they are", () => {
    expect(buildPushPayload(completed("주간 보고서 정리"), "en").title).toBe("주간 보고서 정리");
    expect(buildPushPayload(completed("Fix the New Pickle · picky title"), "ko").title).toBe("Fix the New Pickle · picky title");
    expect(buildPushPayload(completed("New Pickle · agentd", "main"), "ko").title).toBe("New Pickle · agentd");
  });
});
