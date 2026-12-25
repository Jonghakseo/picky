import { Lexer } from "marked";
import { expect, it, vi } from "vitest";
import * as inline from "./inline";
import { renderMarkdown } from "./markdown-render";
import { keptBlocks, keptLine, remembered } from "../../reading/kept-markdown";

vi.mock("./inline", async (original) => {
  const real = await original<typeof inline>();
  return { ...real, lexDocument: vi.fn(real.lexDocument) };
});

// parity: P07-217
it("keeps the blocks of the last 256 messages and reports, and the last 1,024 lines", () => {
  const [texts, lines] = [Array.from({ length: 256 }, (_, index) => `# Report ${index}`), Array.from({ length: 1_024 }, (_, index) => `line **${index}**`)];
  const [blocks, tokens] = [texts.map(keptBlocks), lines.map(keptLine)];
  expect(texts.every((text, index) => keptBlocks(text) === blocks[index])).toBe(true);
  expect(lines.every((line, index) => keptLine(line) === tokens[index])).toBe(true);
  // One more, and the one used longest ago is read again.
  keptBlocks("another");
  keptLine("another");
  expect([keptBlocks(texts[0]!) === blocks[0], keptBlocks(texts[255]!) === blocks[255]]).toEqual([false, true]);
  expect([keptLine(lines[0]!) === tokens[0], keptLine(lines[1_023]!) === tokens[1_023]]).toEqual([false, true]);
});

// parity: P07-217
it("reads nothing again when a message or a report is drawn again", () => {
  const read = vi.spyOn(Lexer.prototype, "inlineTokens");
  // As the card reads them (web/desktop/src/card/rows/Markdown.tsx). A report's document has the two by itself.
  const parts = { link: () => null, code: () => <pre />, blocks: keptBlocks, line: keptLine };
  const text = "## Drawn **twice**\n\n- one `x`\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |";
  for (const form of ["macMessage", "macDocument"] as const) void renderMarkdown({ text, form, parts });
  const first = read.mock.calls.length;
  expect(first).toBeGreaterThan(0);
  for (const form of ["macMessage", "macDocument"] as const) void renderMarkdown({ text, form, parts });
  expect(read.mock.calls.length).toBe(first);
  read.mockRestore();
});

it("forgets by length as well, and does not keep a text longer than all of it", () => {
  const make = vi.fn((text: string) => ({ text }));
  const read = remembered(10, 6, make);
  for (const text of ["abc", "def", "abc", "g", "def", "abcdefgh", "abcdefgh"]) read(text);
  // "g" pushed "def" out, which had not been used since; the last one is read each time.
  expect(make.mock.calls.map(([text]) => text)).toEqual(["abc", "def", "g", "def", "abcdefgh", "abcdefgh"]);
});

it("reads the last 256 previews once, however often they are drawn", () => {
  const texts = Array.from({ length: 256 }, (_, index) => `# Report ${index}\n\nSome **text**.`);
  const draw = (): void => texts.forEach((text) => void renderMarkdown({ text, class: "md md--report" }));
  draw();
  draw();
  draw();
  expect(inline.lexDocument).toHaveBeenCalledTimes(256);
});
