import { expect, it, vi } from "vitest";
import * as inline from "./inline";
import { renderMarkdown } from "./markdown-render";

vi.mock("./inline", async (original) => {
  const real = await original<typeof inline>();
  return { ...real, lexDocument: vi.fn(real.lexDocument) };
});

// parity: P07-217
it("reads the last 256 texts once, however often they are drawn", () => {
  const texts = Array.from({ length: 256 }, (_, index) => `# Report ${index}\n\nSome **text**.`);
  const draw = (): void => texts.forEach((text) => void renderMarkdown({ text, class: "md md--report" }));
  draw();
  draw();
  draw();
  expect(inline.lexDocument).toHaveBeenCalledTimes(256);
});
