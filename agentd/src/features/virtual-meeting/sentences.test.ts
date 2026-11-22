import { describe, expect, it } from "vitest";
import { MAX_SENTENCE_CHARS, SentenceSplitter } from "./sentences.js";

/** Feeds the text in pieces of `size` characters, as a model streams it, and returns every sentence in order. */
function split(text: string, size = 3): string[] {
  const splitter = new SentenceSplitter();
  const sentences: string[] = [];
  for (let index = 0; index < text.length; index += size) sentences.push(...splitter.push(text.slice(index, index + size)));
  return [...sentences, ...splitter.finish()];
}

describe("cutting a streamed reply into spoken sentences", () => {
  it("ends Korean and English sentences at their marks, whatever the pieces they arrived in", () => {
    const korean = "가격을 올리면 이탈이 늘 거라고 보시는군요. 근거가 되는 숫자가 있나요? 지난 분기 자료면 충분합니다.";
    expect(split(korean)).toEqual(["가격을 올리면 이탈이 늘 거라고 보시는군요.", "근거가 되는 숫자가 있나요?", "지난 분기 자료면 충분합니다."]);
    expect(split(korean, 1)).toEqual(split(korean, 50));
    expect(split("That is a bold claim! What data backs it? Tell me about the churn.")).toEqual([
      "That is a bold claim!", "What data backs it?", "Tell me about the churn.",
    ]);
  });

  it("gives a sentence as soon as the space after its mark arrives, before the reply ends", () => {
    const splitter = new SentenceSplitter();
    expect(splitter.push("Tell me more about that plan.")).toEqual([]);
    expect(splitter.push(" Wh")).toEqual(["Tell me more about that plan."]);
  });

  it("speaks a very short piece together with the next sentence", () => {
    expect(split("네. 그 부분이 제일 궁금했어요. Yes. So what would you change first?")).toEqual([
      "네. 그 부분이 제일 궁금했어요.", "Yes. So what would you change first?",
    ]);
  });

  it("does not end a sentence at a decimal point or a dotted name, and keeps closing quotes with their sentence", () => {
    expect(split("Growth was 3.5 percent on picky.day last month. He said \"that is too low.\" Do you agree?")).toEqual([
      "Growth was 3.5 percent on picky.day last month.", "He said \"that is too low.\"", "Do you agree?",
    ]);
  });

  it("gives what is left when the reply ends, however short or unfinished", () => {
    expect(split("Let us start with the price. Why")).toEqual(["Let us start with the price.", "Why"]);
    expect(split("좋아요")).toEqual(["좋아요"]);
    expect(split("   ")).toEqual([]);
  });

  it("drops Markdown marks the voice would read aloud, and ends a sentence at a line break", () => {
    expect(split("## First point\n- **Churn** is the real `risk` here.\n- See [the sheet](https://x.y) again.")).toEqual([
      "First point", "Churn is the real risk here.", "See the sheet again.",
    ]);
  });

  it("cuts a run-on sentence at a comma before the limit", () => {
    const clause = "and then we would need to look at the numbers again, ";
    const sentences = split(clause.repeat(12));
    expect(sentences.length).toBeGreaterThan(1);
    for (const sentence of sentences) expect(sentence.length).toBeLessThanOrEqual(MAX_SENTENCE_CHARS);
    expect(sentences[0]?.endsWith(",")).toBe(true);
    expect(sentences.join(" ")).toBe(clause.repeat(12).trim());
  });
});
