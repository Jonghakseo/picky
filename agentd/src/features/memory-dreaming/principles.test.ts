import { describe, expect, it } from "vitest";
import { containsSecret, redactSecrets, REDACTED } from "./principles.js";

describe("secret redaction", () => {
  it("masks Slack session tokens", () => {
    const text = `session xoxs-${"1".repeat(24)} ok`;

    expect(containsSecret(text)).toBe(true);
    expect(redactSecrets(text)).toBe(`session ${REDACTED} ok`);
  });

  it("masks bearer credentials", () => {
    const text = `Authorization: Bearer ${"a1b2c3d4".repeat(4)}`;

    expect(containsSecret(text)).toBe(true);
    expect(redactSecrets(text)).toBe(`Authorization: ${REDACTED}`);
  });

  it("leaves ordinary prose about bearer authentication alone", () => {
    for (const text of ["Bearer authentication is required for the admin endpoints", "wired through Bearer TokenAuthenticationFilter"]) {
      expect(containsSecret(text)).toBe(false);
      expect(redactSecrets(text)).toBe(text);
    }
  });
});
