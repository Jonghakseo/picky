/** Short texts the card takes from shared rules. */
import { describe, expect, it } from "vitest";
import { buildToolCard } from "@ui/hud-panels/model/tool-card";
import { titleText } from "@ui/hud-panels/model/tool-card-text";
import { relativeTime } from "../dock/text";

describe("what a tool call is called", () => {
  const title = (name: string, args: object): string => titleText(buildToolCard({ name, arguments: JSON.stringify(args), result: "", failed: false, place: {} }).title);

  // parity: P08-107
  it("is a command's title, else the first line with something on it", () => {
    expect(title("bash", { title: "Run the tests", command: "pnpm test" })).toBe("Run the tests");
    expect(title("bash", { command: "\n\n  ls -la\nrm x" })).toContain("ls -la");
    expect(title("bash", { command: "\n\n  ls -la\nrm x" })).not.toContain("rm x");
  });
});

// parity: P02-013
it("a time under a minute ago is now, and a longer one is counted in the user's language", () => {
  const now = Date.parse("2026-12-20T03:00:00Z");
  const ago = (seconds: number, locale: string): string => relativeTime(new Date(now - seconds * 1_000).toISOString(), now, locale);
  expect([ago(5, "en"), ago(59, "ko"), ago(61, "en"), ago(7_300, "ko")]).toEqual(["hud.groupList.time.justNow", "hud.groupList.time.justNow", "1 minute ago", "2시간 전"]);
});
