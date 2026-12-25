import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { themeLists, themeReportAnswer, themeValue } from "./answers.js";
import { ThemeRefusal } from "./document.js";
import { STANDARD_PALETTE, themeReport, validateTheme } from "./palette.js";
import { svgRefusal } from "./svg-inspector.js";

type Json = Record<string, unknown>;
/** Recorded from the Swift theme code (scripts/ui-theme-fixture/run.sh). */
const recorded = JSON.parse(readFileSync(new URL("../../../../contracts/ui-theme/theme-answers.json", import.meta.url), "utf8")) as {
  applied: { name: string; value: unknown; answer: { value: Json | null; theme: Json } | { code: string; message: string } }[];
  drawings: { name: string; svg: string; refusal?: string }[];
  tokens: Json[];
  imageSlots: Json[];
};
const objects = recorded.applied.filter(({ value }) => typeof value === "object" && value !== null && !Array.isArray(value));
const refused = objects.filter(({ answer }) => "code" in answer);
const applied = objects.filter(({ answer }) => !("code" in answer));

function refusalOf(value: unknown): string {
  try {
    validateTheme(value);
  } catch (error) {
    if (error instanceof ThemeRefusal) return error.message;
    throw error;
  }
  return "applied";
}

describe("a theme someone applies is judged as the Mac judges it", () => {
  // parity: P26-018, P26-019, P26-020, P26-022, P26-024, P26-025, P26-026, P26-034
  it.each(refused)("refuses $name, with every problem and its place", ({ value, answer }) => {
    expect(`The theme was not applied.\n${refusalOf(value)}`).toBe((answer as { message: string }).message);
  });

  // parity: P26-008, P26-023, P26-027, P26-028
  it.each(applied)("takes $name, and says what it changed and what is hard to read", ({ value, answer }) => {
    const theme = validateTheme(value);
    expect({ value: themeValue(theme), theme: themeReportAnswer(theme) }).toEqual(answer);
  });

  // parity: P26-029
  it("does not blame a theme for the pairs of Picky's own look", () => {
    expect(themeReport(null, STANDARD_PALETTE)).toMatchObject({ unreadable: [], lowContrast: [], mismatches: [], lookAlikes: [], partialFamilies: [] });
    // Picky's own quiet text on its pressed row is under the recommended contrast; a theme that touches neither is not told.
    expect(themeReportAnswer(validateTheme({ colors: { borderSubtle: "#B58900" } })).lowContrast).toEqual([]);
  });

  // parity: P26-009, P26-010
  it("lists every color and image slot as the Mac lists them, under the same theme", () => {
    const first = validateTheme(applied[0]!.value);
    const { tokens, imageSlots } = themeLists(first) as { tokens: Json[]; imageSlots: Json[] };
    expect(tokens).toHaveLength(105);
    expect(tokens).toEqual(recorded.tokens);
    expect(imageSlots).toHaveLength(12);
    expect(imageSlots).toEqual(recorded.imageSlots);
  });
});

describe("an SVG of a theme", () => {
  // parity: P26-041
  it.each(recorded.drawings)("is judged as on the Mac: $name", ({ svg, refusal }) => {
    expect(svgRefusal(Buffer.from(svg))).toBe(refusal);
  });

  it("has to be UTF-8", () => {
    expect(svgRefusal(Buffer.from([0x3c, 0x73, 0xff, 0x3e]))).toBe("Save the SVG as UTF-8.");
  });

  it("is judged in time that grows with its size", () => {
    const started = performance.now();
    svgRefusal(Buffer.from(`<svg a="${"x".repeat(2_000_000)}">${"<g ".repeat(200_000)}`));
    svgRefusal(Buffer.from(`<svg>${"<g>".repeat(300_000)}${"</g>".repeat(300_000)}<!--${" -".repeat(500_000)}`));
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
