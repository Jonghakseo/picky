import { describe, expect, it } from "vitest";
import { makeRewindPreview } from "./rewind-preview.js";

const user = (raw: string, max?: number) => makeRewindPreview(raw, "user", max);
const reply = (raw: string, max?: number) => makeRewindPreview(raw, "assistant", max);

describe("makeRewindPreview", () => {
  it("drops markdown markers and keeps the words", () => {
    expect(reply("**Done.** I changed `session-rewind.ts` and [the docs](https://example.com/docs). See ~~old~~ new *notes*.").text)
      .toBe("Done. I changed session-rewind.ts and the docs. See old new notes.");
  });

  it("joins a heading to its text with a dot and list items with dots", () => {
    expect(reply("## Result\nThree files changed:\n- first\n- second\n\nNext step is a review.").text)
      .toBe("Result · Three files changed: first · second Next step is a review.");
  });

  it("shortens a long backticked path to its trailing folders", () => {
    const text = reply("Open `/Users/orbitlab/Documents/picky/build/render-gallery/rewind-proposal-v2/index.html` now").text;
    expect(text).toBe("Open …/rewind-proposal-v2/index.html now");
  });

  it("shortens a URL to its host and an unbroken token to ten characters", () => {
    expect(reply("see https://github.com/jonghakseo/picky/pull/12345/files?diff=split").text).toBe("see github.com/…");
    expect(reply("token AAAAAAAAAABBBBBBBBBBCCCCCCCCCCDDDD end").text).toBe("token AAAAAAAAAA… end");
  });

  it("skips tables and code blocks that follow prose", () => {
    const text = reply("Summary first.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst x = 1;\n```\nThen more prose.").text;
    expect(text).toBe("Summary first. Then more prose.");
  });

  it("reports the header cells for a table-only reply and the first line for a code-only reply", () => {
    expect(reply("| Name | Count |\n|---|---|\n| a | 1 |")).toMatchObject({ kind: "table", text: "Name · Count" });
    expect(reply("```swift\nlet value = 1\nprint(value)\n```")).toMatchObject({ kind: "code", codeLanguage: "swift", text: "let value = 1" });
    expect(reply("```\n```")).toMatchObject({ kind: "code", text: "" });
  });

  it("removes image path lines from a user message and counts them", () => {
    const result = user("look at this\n/Users/me/Desktop/shot one.png\n/tmp/a.png\n~/Pictures/b.JPG");
    // The first path has a space, so only paths that are a whole token count as images.
    expect(result.imageCount).toBe(2);
    expect(result.text).toBe("look at this /Users/me/Desktop/shot one.png");
    expect(user("/tmp/only.png")).toMatchObject({ kind: "empty", text: "", imageCount: 1 });
  });

  it("does not treat image paths in an assistant reply as attachments", () => {
    expect(reply("/tmp/only.png")).toMatchObject({ imageCount: 0 });
  });

  it("shows a skill expansion as the skill name plus what the user added", () => {
    const raw = "<skill name=\"unslop\" location=\"/x/SKILL.md\">\n# Unslop\nLong instructions...\n</skill>\n\n이 글 다듬어줘";
    expect(user(raw).text).toBe("/skill:unslop 이 글 다듬어줘");
    expect(user("<skill name=\"unslop\" location=\"x\">body</skill>").text).toBe("/skill:unslop");
  });

  it("shows a Pickle task wrapper as its title and instructions", () => {
    const raw = [
      "# Picky Pickle task",
      "## Handoff title",
      "플러그인 화면 개선",
      "## Picky handoff instructions",
      "개선안 시안으로 제안해 줘",
      "## Original user request",
      "더 긴 원문",
      "## Captured context",
      "- Source: screen",
      "lots of context",
    ].join("\n");
    expect(user(raw).text).toBe("플러그인 화면 개선 · 개선안 시안으로 제안해 줘");
  });

  it("caps the text and adds an ellipsis", () => {
    const text = reply("가".repeat(500), 200).text;
    expect(Array.from(text)).toHaveLength(201);
    expect(text.endsWith("…")).toBe(true);
    expect(reply("short", 200).text).toBe("short");
  });

  it("stays fast and bounded for a pasted 10,000 character message", () => {
    const pasted = `${"2026-11-01 12:00:00 INFO request handled path=/api/v1/items id=abc123 **bold** `x` ".repeat(150)}\n${"```\n".repeat(3)}`;
    expect(pasted.length).toBeGreaterThan(10_000);
    const started = performance.now();
    const result = user(pasted, 400);
    expect(performance.now() - started).toBeLessThan(200);
    expect(Array.from(result.text).length).toBeLessThanOrEqual(401);
    expect(result.text.startsWith("2026-11-01 12:00:00 INFO request handled")).toBe(true);
  });

  it("returns an empty preview for blank input", () => {
    expect(reply("  \n ")).toMatchObject({ kind: "empty", text: "", imageCount: 0 });
  });
});
