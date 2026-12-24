import { describe, expect, it } from "vitest";
import answers from "../testing/swift-answers.json";
import { plainRuler } from "../testing/drawings";
import { macLineHeight } from "../geometry/text-measure";
import { layoutReply, replyMetrics, type ReplyInput, type ReplyLayout, type ReplyMemory, type ReplyTextSize } from "./reply-layout";
import { inlineRuns, paragraphsOf, plainText, readingRanges } from "./reply-text";

const SIZES: readonly ReplyTextSize[] = ["small", "standard", "large", "extraLarge"];
const input = (text: string, changes: Partial<ReplyInput> = {}): ReplyInput => ({ text, identity: "reply", size: "standard", reading: null, ...changes });
const show = (text: string, changes?: Partial<ReplyInput>, before?: ReplyMemory): ReplyMemory => layoutReply(before, input(text, changes), plainRuler);
const linesOf = ({ paragraphs }: ReplyLayout): string[] => paragraphs.flat().map((line) => plainText(line));
const readOf = ({ paragraphs }: ReplyLayout): string => paragraphs.flat().flat().filter(({ isRead }) => isRead).map(({ text }) => text).join("");

const FOUR_LINES = "프로모션 준비를 마치고, 로컬 화면도 꼼꼼히 확인해요. 모든 변경은 안전하게 담아, 시원하게 배포까지 갑시다. ".repeat(2);
const SENTENCES = Array.from({ length: 24 }, (_, index) => `${index + 1}번째 문장은 창이 따라 움직일 만큼 길게 적어 둔 문장이에요.`);

describe("the reply card's size", () => {
  // parity: P15-092, P15-094
  it("keeps the same words on a line at every text size", () => {
    expect(SIZES.map((size) => replyMetrics(size, plainRuler)).map(({ fontSize, maxTextWidth, headerSize }) => [fontSize, maxTextWidth, headerSize])).toEqual([[12, 329, 10], [13, 357, 11], [15, 412, 13], [17, 467, 15]]);
    expect(replyMetrics("standard", plainRuler)).toMatchObject({ paddingX: 12, paddingY: 8, headerGap: 4, lineHeight: 16 });
    expect(replyMetrics("standard", plainRuler).lineSpacing).toBeCloseTo(4.8);
    expect(replyMetrics("standard", plainRuler).paragraphGap).toBeCloseTo(14.8);
    const broken = SIZES.map((size) => linesOf(show(FOUR_LINES, { size }).layout));
    expect(broken.every((lines) => lines.join("|") === broken[0].join("|"))).toBe(true);
  });

  // parity: P15-094
  it("has the interface font's line heights", () => {
    for (const [size, height] of Object.entries(answers.lineHeights)) expect(macLineHeight(Number(size)), size).toBe(height);
  });

  // parity: P15-093
  it("shrinks to its widest line", () => {
    expect(show("네").layout.width).toBe(Math.ceil(0.9 * 13));
    expect(show("짧은 줄\n조금 더 긴 줄이에요").layout.width).toBe(Math.ceil(plainRuler.width("조금 더 긴 줄이에요", { size: 13, weight: 500 })));
    expect(show(FOUR_LINES).layout.width).toBe(357);
  });

  it("breaks at spaces and hyphens, between ideographs, and inside a word only when it must", () => {
    const korean = linesOf(show(FOUR_LINES).layout);
    expect(korean.length).toBeGreaterThan(2);
    expect(korean.join("")).toBe(FOUR_LINES.trimEnd() + " ");
    expect(korean.slice(0, -1).every((line) => line.endsWith(" "))).toBe(true);
    expect(linesOf(show("好".repeat(120)).layout).length).toBeGreaterThan(1);
    const address = `https://example.com/${"a".repeat(140)}`;
    const lines = linesOf(show(address).layout);
    expect(lines.join("")).toBe(address);
    expect(lines.every((line) => plainRuler.width(line, { size: 13, weight: 500 }) <= 357)).toBe(true);
    expect(linesOf(show(`${"x".repeat(45)}-${"y".repeat(20)}`).layout)).toEqual([`${"x".repeat(45)}-`, "y".repeat(20)]);
  });
});

describe("the reply card's text", () => {
  // parity: P15-095
  it("splits paragraphs at blank lines and keeps single breaks inside", () => {
    expect(paragraphsOf("결과예요.\n\n- 빌드 통과\n- 테스트 통과\n \n진행할까요?")).toEqual(["결과예요.", "- 빌드 통과\n- 테스트 통과", "진행할까요?"]);
    expect(paragraphsOf(" \n ")).toEqual([" \n "]);
    expect(linesOf(show("- 빌드 통과\n- 테스트 통과").layout)).toEqual(["- 빌드 통과", "- 테스트 통과"]);
  });

  // parity: P15-096, P15-097, P15-098
  it("draws inline Markdown, leaves block marks as text, and hides links into Picky", () => {
    expect(inlineRuns("**굵게** *기울여* `code` ~~지움~~")).toEqual([{ isBold: true, text: "굵게" }, { text: " " }, { isItalic: true, text: "기울여" }, { text: " " }, { isCode: true, text: "code" }, { text: " " }, { isStruck: true, text: "지움" }]);
    expect(inlineRuns("# 제목 1. 항목")).toEqual([{ text: "# 제목 1. 항목" }]);
    expect(inlineRuns("[열기](picky://pickle/a)와 [문서](https://example.com)")).toEqual([{ text: "열기와 " }, { isLink: true, text: "문서" }]);
    expect(inlineRuns("보기: https://example.com/a?b=1")).toEqual([{ text: "보기: https://example.com/a?b=1" }]);
    expect(plainText(inlineRuns("끝나지 않은 **굵게"))).toBe("끝나지 않은 **굵게");
  });

  // parity: P15-089
  it("shows eight lines at most and says that more follows", () => {
    const paragraphs = Array.from({ length: 30 }, (_, index) => `단락 ${index + 1}: 몇 줄로 넘어갈 수 있는 긴 한국어 문장이에요.`).join("\n\n");
    for (const size of SIZES) {
      const { layout } = show(paragraphs, { size });
      expect(layout.lineCount).toBe(8);
      expect(linesOf(layout)).toHaveLength(8);
      expect(linesOf(layout).at(-1)).toMatch(/…$/);
      const last = layout.paragraphs.at(-1)!.at(-1)!;
      expect(last.reduce((sum, { text }) => sum + plainRuler.width(text, { size: layout.metrics.fontSize, weight: 500 }), 0)).toBeLessThanOrEqual(layout.width);
    }
    // The end of the window is the end of a paragraph.
    expect(linesOf(show(Array.from({ length: 20 }, (_, index) => `짧은 줄 ${index + 1}`).join("\n\n")).layout).at(-1)).toMatch(/…$/);
    expect(linesOf(show("하나\n둘").layout).at(-1)).toBe("둘");
  });
});

describe("the sentence being read", () => {
  const PARAGRAPHS = ["먼저 확인했어요. “다음은 배포예요.” 그럼 시작할까요?", "먼저 확인했어요."];
  const read = (current: string, upcoming: string[] = [], paragraphs = PARAGRAPHS): (string | undefined)[] | undefined =>
    readingRanges(paragraphs, { current, upcoming })?.map((range, index) => range && paragraphs[index].slice(range.from, range.to));

  // parity: P16-069, P16-072, P15-088, P16-068, P14-068
  it("is found whatever its spaces and Markdown, with its own marks and not those before it", () => {
    expect(read("**다음은**  배포예요.")).toEqual(["“다음은 배포예요.”", undefined]);
    expect(read("그럼 시작할까요?")).toEqual(["그럼 시작할까요?", undefined]);
    expect(read("둘째 줄", [], ["첫 줄\n둘째", "줄 끝"])).toEqual(["둘째", "줄"]);
  });

  // parity: P16-070
  it("is the last one that the queued sentences follow", () => {
    expect(read("먼저 확인했어요.")).toEqual([undefined, "먼저 확인했어요."]);
    expect(read("먼저 확인했어요.", ["다음은 배포예요."])).toEqual(["먼저 확인했어요.", undefined]);
    // A table between the two is in the card and is not read.
    expect(read("먼저 확인했어요.", ["다음은 배포예요.", "없는 문장"])).toEqual(["먼저 확인했어요.", undefined]);
  });

  // parity: P16-071
  it("changes nothing when it is missing, empty or everything", () => {
    expect(read("없는 말")).toBeUndefined();
    expect(read("!?")).toBeUndefined();
    expect(read("한 문장이에요.", [], ["한 문장이에요."])).toBeUndefined();
    expect(show("한 문장이에요.", { reading: { current: "한 문장이에요.", upcoming: [] } }).layout.paragraphs.flat().flat()).toEqual([{ text: "한 문장이에요." }]);
  });

  // parity: P15-090, P15-091, P15-088
  it("stays on the second line of the window until the end stops it, and the window stays when the voice ends", () => {
    const text = SENTENCES.join(" ");
    let memory: ReplyMemory | undefined;
    const firsts: number[] = [];
    for (const [index, current] of SENTENCES.entries()) {
      memory = show(text, { reading: { current, upcoming: SENTENCES.slice(index + 1) } }, memory);
      const { layout } = memory;
      expect(readOf(layout).startsWith(current.slice(0, 6)), current).toBe(true);
      const line = linesOf(layout).findIndex((_, at) => layout.paragraphs.flat()[at].some(({ isRead }) => isRead));
      const isPinned = layout.firstLine + 8 >= memory.reply.lineCount || layout.firstLine === 0;
      if (!isPinned) expect(line).toBe(1);
      firsts.push(layout.firstLine);
    }
    expect(firsts).toEqual([...firsts].sort((a, b) => a - b));
    expect(firsts.at(-1)).toBe(memory!.reply.lineCount - 8);
    const quiet = show(text, {}, memory);
    expect(quiet.layout.firstLine).toBe(firsts.at(-1));
    expect(quiet.layout.paragraphs.flat().flat().every(({ isRead }) => isRead === undefined)).toBe(true);
    expect(show("다른 답이에요.", { identity: "next" }, quiet).layout.firstLine).toBe(0);
    expect(show(text).layout.firstLine).toBe(0);
  });

  // parity: P15-090
  it("moves no line break when the emphasis moves", () => {
    const text = SENTENCES.slice(0, 5).join(" ");
    const plain = linesOf(show(text).layout);
    expect(linesOf(show(text, { reading: { current: SENTENCES[2], upcoming: [] } }).layout)).toEqual(plain);
  });
});

describe("a reply that grows", () => {
  // parity: P15-099, P14-069, P13-104
  it("never shrinks for a shorter version of itself, and does for another reply", () => {
    const shown = show(FOUR_LINES);
    const flicker = show(FOUR_LINES.slice(0, 30), {}, shown);
    expect(linesOf(flicker.layout)).toEqual(linesOf(shown.layout));
    expect(linesOf(show(`${FOUR_LINES} 그리고 하나 더 있어요.`, {}, flicker).layout).length).toBeGreaterThanOrEqual(shown.layout.lineCount);
    expect(linesOf(show("짧은 답.", { identity: "next" }, flicker).layout)).toEqual(["짧은 답."]);
  });

  // parity: P15-092
  it("takes a new text size at once", () => {
    expect(show(FOUR_LINES, { size: "small" }, show(FOUR_LINES, { size: "extraLarge" })).layout.metrics.fontSize).toBe(12);
  });

  it("works out nothing again for the same words", () => {
    const shown = show(FOUR_LINES, { reading: { current: "모든 변경은 안전하게 담아, 시원하게 배포까지 갑시다.", upcoming: [] } });
    expect(show(FOUR_LINES, { reading: { current: "모든 변경은 안전하게 담아, 시원하게 배포까지 갑시다.", upcoming: [] } }, shown)).toBe(shown);
  });
});
