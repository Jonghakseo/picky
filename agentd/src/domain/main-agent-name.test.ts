import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_MAIN_AGENT_DISPLAY_NAME, MainAgentNameError, mainAgentDisplayName, normalizeMainAgentName } from "./main-agent-name.js";

interface NameCase { label: string; input: string; normalized?: string; error?: string }

// The same fixture drives PickyMainAgentNamePolicyTests on the Swift side.
const { cases } = JSON.parse(readFileSync(join(process.cwd(), "..", "contracts", "main-agent-name", "cases.json"), "utf8")) as { cases: NameCase[] };

describe("normalizeMainAgentName", () => {
  for (const testCase of cases) {
    // parity: P20-030
    it(`matches the shared policy fixture: ${testCase.label}`, () => {
      if (testCase.error) {
        expect(() => normalizeMainAgentName(testCase.input)).toThrowError(expect.objectContaining({ code: testCase.error }));
      } else {
        expect(normalizeMainAgentName(testCase.input)).toBe(testCase.normalized);
      }
    });
  }

  it("rejects with an error that never echoes the rejected name", () => {
    try {
      normalizeMainAgentName("secret\nname");
      throw new Error("expected rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(MainAgentNameError);
      expect((error as Error).message).not.toContain("secret");
    }
  });
});

describe("mainAgentDisplayName", () => {
  it("returns the normalized name for usable input", () => {
    expect(mainAgentDisplayName("  루미 ")).toBe("루미");
  });

  // parity: P20-030
  it("falls back to the default for missing or unusable input without throwing", () => {
    for (const value of [undefined, null, 42, "", "   ", "a\nb", "가".repeat(25)]) {
      expect(mainAgentDisplayName(value)).toBe(DEFAULT_MAIN_AGENT_DISPLAY_NAME);
    }
  });
});
