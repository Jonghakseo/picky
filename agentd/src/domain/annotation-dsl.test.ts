import { describe, expect, it } from "vitest";
import { AnnotationDslParser } from "./annotation-dsl.js";

describe("AnnotationDslParser", () => {
  it("extracts valid tags and removes them from clean text", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed('먼저 여기예요. [RECT: x=200 y=100 w=30 h=30 label="저장"] 다음을 보세요.');

    expect(result.cleanText).toBe("먼저 여기예요. 다음을 보세요.");
    expect(result.droppedTags).toEqual([]);
    expect(result.healedTags).toEqual([]);
    expect(result.completedTags).toEqual([
      {
        kind: "annotation",
        annotation: { id: "dsl-1", shape: "rect", x: 200, y: 100, w: 30, h: 30, label: "저장" },
      },
    ]);
    expect(result.streamItems).toEqual([
      { kind: "text", text: "먼저 여기예요. " },
      { kind: "visualBoundary", verb: "RECT" },
      { kind: "tag", tag: result.completedTags[0] },
      { kind: "text", text: " 다음을 보세요." },
    ]);
  });

  it("parses optional RECT and LINE spotlight flags", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed("[RECT: x=95 y=157 w=120 h=35 spotlight] [LINE: x1=1 y1=2 x2=3 y2=4 spotlight=true] [RECT: x=5 y=6 w=7 h=8 spotlight=false] [LINE: x1=1 y1=2 x2=3 y2=4]");

    expect(result.completedTags).toEqual([
      { kind: "annotation", annotation: { id: "dsl-1", shape: "rect", x: 95, y: 157, w: 120, h: 35, spotlight: true } },
      { kind: "annotation", annotation: { id: "dsl-2", shape: "line", x1: 1, y1: 2, x2: 3, y2: 4, spotlight: true } },
      { kind: "annotation", annotation: { id: "dsl-3", shape: "rect", x: 5, y: 6, w: 7, h: 8, spotlight: false } },
      { kind: "annotation", annotation: { id: "dsl-4", shape: "line", x1: 1, y1: 2, x2: 3, y2: 4 } },
    ]);
  });

  it("treats empty and whitespace-only labels as omitted", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed('[RECT: x=3 y=4 w=5 h=6 label="   "] [LINE: x1=7 y1=8 x2=9 y2=10 label=""]');

    expect(result.completedTags).toEqual([
      { kind: "annotation", annotation: { id: "dsl-1", shape: "rect", x: 3, y: 4, w: 5, h: 6 } },
      { kind: "annotation", annotation: { id: "dsl-2", shape: "line", x1: 7, y1: 8, x2: 9, y2: 10 } },
    ]);
    expect(result.droppedTags).toEqual([]);
  });

  it("heals truthy spotlight values and ignores unknown bare arguments deterministically", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed("[RECT: x=1 y=2 w=3 h=4 spotlight=on extraneous]");

    expect(result.completedTags[0]).toMatchObject({ kind: "annotation", annotation: { shape: "rect", spotlight: true } });
    expect(result.healedTags).toEqual(["RECT: boolean value, unknown key ignored"]);
  });

  it("buffers a tag split across deltas and supports quoted brackets and escapes", () => {
    const parser = new AnnotationDslParser();
    expect(parser.feed("설명을 ")).toMatchObject({ cleanText: "설명을 ", completedTags: [] });
    expect(parser.feed("[RECT: x=20 y=30 w=40")).toMatchObject({ cleanText: "", completedTags: [] });
    const result = parser.feed(' h=40 label="A ] \\"B\\""] 계속');

    expect(result.cleanText).toBe(" 계속");
    expect(result.completedTags).toEqual([
      {
        kind: "annotation",
        annotation: { id: "dsl-1", shape: "rect", x: 20, y: 30, w: 40, h: 40, label: 'A ] "B"' },
      },
    ]);
  });

  it("passes markdown and incomplete non-DSL text through as ordinary text", () => {
    const parser = new AnnotationDslParser();
    expect(parser.feed("[guide](https://example.test) and [AR")).toEqual({
      cleanText: "[guide](https://example.test) and [AR",
      completedTags: [],
      streamItems: [{ kind: "text", text: "[guide](https://example.test) and [AR" }],
      droppedTags: [],
      healedTags: [],
    });
    expect(parser.finish()).toEqual({ cleanText: "", completedTags: [], streamItems: [], droppedTags: [], healedTags: [] });
  });

  it("keeps SCREEN state for subsequent tags", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed("[SCREEN: id=screen-2] [RECT: x=3 y=4 w=5 h=6]");

    expect(result.cleanText).toBe("");
    expect(result.healedTags).toEqual([]);
    expect(result.completedTags).toEqual([
      { kind: "screen", screenId: "screen-2" },
      { kind: "annotation", screenId: "screen-2", annotation: { id: "dsl-1", shape: "rect", x: 3, y: 4, w: 5, h: 6 } },
    ]);
  });

  it("heals verb case and surrounding whitespace, while unknown verbs still drop", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed("[ Rect : x=1 y=2 w=3 h=4 ] [ARROW: x=1 y=2]");

    expect(result.completedTags).toEqual([{ kind: "annotation", annotation: { id: "dsl-1", shape: "rect", x: 1, y: 2, w: 3, h: 4 } }]);
    expect(result.healedTags).toEqual(["RECT: verb case/whitespace"]);
    expect(result.droppedTags).toEqual(["unknown verb ARROW"]);
  });

  it("heals argument spacing and single separators but rejects consecutive separators", () => {
    const parser = new AnnotationDslParser();
    const healed = parser.feed("[RECT: x = 120, y = 340, w=20; h=30]");
    const dropped = parser.feed("[RECT: x=1,, y=2 w=3 h=4]");

    expect(healed.completedTags[0]).toMatchObject({ kind: "annotation", annotation: { shape: "rect", x: 120, y: 340, w: 20, h: 30 } });
    expect(healed.healedTags).toEqual(["RECT: argument spacing/separator"]);
    expect(dropped.completedTags).toEqual([]);
    expect(dropped.droppedTags).toHaveLength(1);
  });

  it("heals smart quotes and unquoted single-token labels but rejects multi-word bare labels", () => {
    const parser = new AnnotationDslParser();
    const smart = parser.feed("[RECT: x=1 y=2 w=3 h=4 label=“저장”]");
    const bare = parser.feed("[RECT: x=3 y=4 w=5 h=6 label=저장버튼]");
    const multiWord = parser.feed("[RECT: x=5 y=6 w=7 h=8 label=저장 버튼]");

    expect(smart.completedTags[0]).toMatchObject({ kind: "annotation", annotation: { label: "저장" } });
    expect(smart.healedTags).toEqual(["RECT: smart quotes"]);
    expect(bare.completedTags[0]).toMatchObject({ kind: "annotation", annotation: { label: "저장버튼" } });
    expect(bare.healedTags).toEqual(["RECT: unquoted single-token label"]);
    expect(multiWord.completedTags).toEqual([]);
    expect(multiWord.droppedTags).toHaveLength(1);
  });

  it("heals px units and rounds float coordinates while rejecting unparseable coordinates", () => {
    const parser = new AnnotationDslParser();
    const healed = parser.feed("[RECT: x=120.5px y=340.4px w=24.5 h=10]");
    const dropped = parser.feed("[RECT: x=left y=340 w=24 h=10]");

    expect(healed.completedTags[0]).toMatchObject({ kind: "annotation", annotation: { x: 121, y: 340, w: 25, h: 10 } });
    expect(healed.healedTags).toEqual(["RECT: numeric px unit, rounded float"]);
    expect(dropped.completedTags).toEqual([]);
    expect(dropped.droppedTags).toHaveLength(1);
  });

  it("lets the last duplicate key win", () => {
    const parser = new AnnotationDslParser();
    const duplicate = parser.feed("[RECT: x=1 x=9 y=2 w=3 h=4]");

    expect(duplicate.completedTags).toEqual([{ kind: "annotation", annotation: { id: "dsl-1", shape: "rect", x: 9, y: 2, w: 3, h: 4 } }]);
    expect(duplicate.healedTags).toEqual(["RECT: duplicate key last-wins"]);
  });

  it("ignores unknown extra keys but hard-drops nested tags and unterminated quotes", () => {
    const parser = new AnnotationDslParser();
    const extra = parser.feed("[RECT: x=1 y=2 w=3 h=4 confidence=high]");
    const nested = parser.feed("[RECT: x=1 y=[LINE: x1=2 y1=3 x2=4 y2=5] w=4 h=4]");
    const unterminated = parser.feed("[RECT: x=1 y=2 w=3 h=4 label=\"broken]");

    expect(extra.completedTags).toEqual([{ kind: "annotation", annotation: { id: "dsl-1", shape: "rect", x: 1, y: 2, w: 3, h: 4 } }]);
    expect(extra.healedTags).toEqual(["RECT: unknown key ignored"]);
    expect(nested.completedTags).toEqual([]);
    expect(nested.droppedTags).toHaveLength(1);
    expect(nested.cleanText).toBe("");
    expect(unterminated.completedTags).toEqual([]);
    expect(unterminated.cleanText).toBe("");
    expect(parser.finish().droppedTags).toEqual(["unclosed DSL tag at turn end"]);
  });

  it("is deterministic and can mix a healed tag with a dropped tag", () => {
    const input = "앞 [rect: x=1.5 y=2px w=3 h=4 label=저장,] 중간 [ARROW: x=1 y=2] 뒤";
    const first = new AnnotationDslParser().feed(input);
    const second = new AnnotationDslParser().feed(input);

    expect(first).toEqual(second);
    expect(first.cleanText).toBe("앞 중간 뒤");
    expect(first.completedTags).toEqual([{ kind: "annotation", annotation: { id: "dsl-1", shape: "rect", x: 2, y: 2, w: 3, h: 4, label: "저장" } }]);
    expect(first.droppedTags).toEqual(["unknown verb ARROW"]);
    expect(first.healedTags).toEqual(["RECT: verb case/whitespace, argument spacing/separator, unquoted single-token label, numeric px unit, rounded float"]);
  });

  it("preserves one trailing separator space when the next delta begins with a word", () => {
    const parser = new AnnotationDslParser();
    const first = parser.feed("먼저 [RECT: x=1 y=2 w=3 h=4] ");
    const second = parser.feed("다음");

    expect(`${first.cleanText}${second.cleanText}`).toBe("먼저 다음");
  });

  it("parses PATH d data and strips unsupported spotlight arguments", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed('[PATH: d="M 10 20 L 30 40 C 50 60 70 80 90 100" label="Trend" spotlight]');

    expect(result.completedTags).toEqual([{
      kind: "annotation",
      annotation: {
        id: "dsl-1",
        shape: "path",
        commands: [
          { type: "move", x: 10, y: 20 },
          { type: "line", x: 30, y: 40 },
          { type: "cubic", c1x: 50, c1y: 60, c2x: 70, c2y: 80, x: 90, y: 100 },
        ],
        label: "Trend",
      },
    }]);
    expect(result.healedTags).toEqual(["PATH: unknown key ignored"]);
  });

  it("normalizes supported noncanonical SVG commands and drops paths containing arcs", () => {
    const parser = new AnnotationDslParser();
    const healed = parser.feed('[PATH: d="m 10 10 h 20 v 30 q 10 10 20 0 z"]');
    const dropped = parser.feed('[PATH: d="M 0 0 A 10 10 0 0 1 20 20"]');

    expect(healed.completedTags[0]).toMatchObject({ kind: "annotation", annotation: { shape: "path" } });
    expect(healed.healedTags).toEqual(["PATH: SVG path normalized"]);
    expect(dropped.completedTags).toEqual([]);
    expect(dropped.droppedTags).toEqual(["PATH has invalid or unsupported path data"]);
  });

  it("emits visual boundaries at the opener colon before a tag closes", () => {
    const parser = new AnnotationDslParser();

    const first = parser.feed("[PATH:");
    const second = parser.feed(' d="M 1 2 L 3 4"]');

    expect(first.streamItems).toEqual([{ kind: "visualBoundary", verb: "PATH" }]);
    expect(first.completedTags).toEqual([]);
    expect(second.streamItems).toEqual([{ kind: "tag", tag: second.completedTags[0] }]);
  });

  it("waits for an unambiguous split opener and emits its boundary exactly once", () => {
    const parser = new AnnotationDslParser();

    expect(parser.feed("[LI").streamItems).toEqual([]);
    expect(parser.feed("NE:").streamItems).toEqual([{ kind: "visualBoundary", verb: "LINE" }]);
    const completed = parser.feed(" x1=1 y1=2 x2=3 y2=4]");

    expect(completed.streamItems).toEqual([{ kind: "tag", tag: completed.completedTags[0] }]);
  });

  it("uses healed opener grammar for boundaries while SCREEN remains transparent", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed("[ Rect : x=1 y=2 w=3 h=4][SCREEN: id=secondary][ Line : x1=5 y1=6 x2=7 y2=8]");

    expect(result.streamItems.filter((item) => item.kind === "visualBoundary")).toEqual([
      { kind: "visualBoundary", verb: "RECT" },
      { kind: "visualBoundary", verb: "LINE" },
    ]);
  });

  it("emits a hard boundary for malformed known visual tags but not unknown tags", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed("[LINE: malformed] orphan [UNKNOWN: x=1] tail");

    expect(result.streamItems).toEqual([
      { kind: "visualBoundary", verb: "LINE" },
      { kind: "text", text: " orphan  tail" },
    ]);
    expect(result.droppedTags).toHaveLength(2);
  });

  it("parses a RECT translation body with line-break escapes and quoted brackets", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed('[RECT: x=40 y=92 w=520 h=36 label="요금" spotlight text="요금 [연간]\\n월 환산 20% 할인"] 화면에 띄웠어요.');

    expect(result.droppedTags).toEqual([]);
    expect(result.cleanText).toBe(" 화면에 띄웠어요.");
    expect(result.completedTags).toEqual([
      {
        kind: "annotation",
        annotation: {
          id: "dsl-1",
          shape: "rect",
          x: 40,
          y: 92,
          w: 520,
          h: 36,
          label: "요금",
          spotlight: true,
          text: "요금 [연간]\n월 환산 20% 할인",
        },
      },
    ]);
    expect(result.streamItems[0]).toEqual({ kind: "visualBoundary", verb: "RECT" });
  });

  it("parses an in-place replaceText alongside an optional note and drops an empty replaceText", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed('[RECT: x=40 y=300 w=96 h=28 replaceText="시작하기"] [RECT: x=40 y=92 w=520 h=36 replaceText="회의는 줄이고\\n출시는 빠르게" text="원문은 마케팅 문구예요"] [RECT: x=1 y=2 w=3 h=4 replaceText=""] 번역했어요.');

    expect(result.droppedTags).toEqual(["RECT replaceText must be 1 to 500 characters"]);
    expect(result.completedTags).toEqual([
      { kind: "annotation", annotation: { id: "dsl-1", shape: "rect", x: 40, y: 300, w: 96, h: 28, replaceText: "시작하기" } },
      {
        kind: "annotation",
        annotation: {
          id: "dsl-2", shape: "rect", x: 40, y: 92, w: 520, h: 36,
          text: "원문은 마케팅 문구예요",
          replaceText: "회의는 줄이고\n출시는 빠르게",
        },
      },
    ]);
  });

  it("keeps a plain RECT textless and drops a RECT whose body is empty or beyond 500 characters", () => {
    const parser = new AnnotationDslParser();
    const tooLong = "가".repeat(501);
    const result = parser.feed(`[RECT: x=1 y=2 w=3 h=4 label="영역"] [RECT: x=1 y=2 w=3 h=4 text=""] [RECT: x=1 y=2 w=3 h=4 text="${tooLong}"]`);

    expect(result.droppedTags).toEqual([
      "RECT text must be 1 to 500 characters",
      "RECT text must be 1 to 500 characters",
    ]);
    expect(result.completedTags).toEqual([
      { kind: "annotation", annotation: { id: "dsl-1", shape: "rect", x: 1, y: 2, w: 3, h: 4, label: "영역" } },
    ]);
  });

  it("drops the retired TEXT tag without speaking its raw DSL, even when it arrives split", () => {
    const parser = new AnnotationDslParser();
    const first = parser.feed("번역할게요. [TE");
    const second = parser.feed('XT: x=40 y=92 w=520 h=36 text="월 반복 매출"] 화면에 띄웠어요.');

    expect(first.cleanText).toBe("번역할게요. ");
    expect(second.cleanText).toBe(" 화면에 띄웠어요.");
    expect(second.completedTags).toEqual([]);
    expect(second.droppedTags).toEqual(["retired verb TEXT"]);
    expect(second.streamItems.some((item) => item.kind === "visualBoundary")).toBe(false);
  });
  it("parses a guide TARGET with its rectangle, label, and step, and flags it as a visual boundary", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed('[TARGET: x=980 y=716 w=64 h=24 label="보내기" step="2/3"] 이제 보내기를 눌러 주세요.');

    expect(result.cleanText).toBe(" 이제 보내기를 눌러 주세요.");
    expect(result.droppedTags).toEqual([]);
    expect(result.completedTags).toEqual([
      { kind: "annotation", annotation: { id: "dsl-1", shape: "target", x: 980, y: 716, w: 64, h: 24, label: "보내기", step: "2/3" } },
    ]);
    expect(result.streamItems[0]).toEqual({ kind: "visualBoundary", verb: "TARGET" });
  });

  it("parses HOVER with SCREEN, px units, and an unquoted step", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed("[SCREEN: id=screen2] [HOVER: x=120px y=40 w=200 h=24.4 step=1/3] 여기에 올려 보세요.");

    expect(result.completedTags).toEqual([
      { kind: "screen", screenId: "screen2" },
      { kind: "annotation", annotation: { id: "dsl-1", shape: "hover", x: 120, y: 40, w: 200, h: 24, step: "1/3" }, screenId: "screen2" },
    ]);
    expect(result.healedTags).toEqual(["HOVER: numeric px unit, rounded float"]);
  });

  it("keeps the first TARGET or HOVER of a reply, even across deltas, and drops later ones", () => {
    const parser = new AnnotationDslParser();
    const first = parser.feed("[HOVER: x=1 y=2 w=3 h=4] 먼저요. [TARGET: x=5 y=6 w=7 h=8] 그다음요.");
    const second = parser.feed(" [TARGET: x=9 y=9 w=9 h=9] 또요. [RECT: x=1 y=1 w=2 h=2]");

    expect(first.completedTags).toHaveLength(1);
    expect(first.completedTags[0]).toMatchObject({ annotation: { shape: "hover", x: 1 } });
    expect(first.droppedTags).toHaveLength(1);
    expect(second.droppedTags).toHaveLength(1);
    expect(second.completedTags).toHaveLength(1);
    expect(second.completedTags[0]).toMatchObject({ annotation: { shape: "rect" } });
    expect(`${first.cleanText}${second.cleanText}`).not.toContain("[");

    parser.reset();
    expect(parser.feed("[TARGET: x=5 y=6 w=7 h=8]").completedTags).toHaveLength(1);
  });

  it("parses STEP with only a label and step, no ring geometry", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed('[STEP: label="Scroll down" step="2/3"] 아래로 스크롤해 주세요.');

    expect(result.droppedTags).toEqual([]);
    expect(result.completedTags).toEqual([
      { kind: "annotation", annotation: { id: "dsl-1", shape: "step", label: "Scroll down", step: "2/3" } },
    ]);
    expect(result.streamItems[0]).toEqual({ kind: "visualBoundary", verb: "STEP" });
    expect(parser.feed("[step:]").completedTags).toEqual([]);
    const bare = new AnnotationDslParser().feed("[STEP:] 기다려 주세요.");
    expect(bare.completedTags).toEqual([{ kind: "annotation", annotation: { id: "dsl-1", shape: "step" } }]);
  });

  it("ignores a malformed STEP step string but still shows the step", () => {
    const result = new AnnotationDslParser().feed('[STEP: label="Type it" step="next"]');

    expect(result.completedTags).toEqual([{ kind: "annotation", annotation: { id: "dsl-1", shape: "step", label: "Type it" } }]);
    expect(result.healedTags).toEqual(["STEP: invalid step ignored"]);
  });

  it("rejects STEP tags that carry coordinates, text, or spotlight", () => {
    for (const args of ["x=1 y=2 w=3 h=4", "x1=1", 'text="note"', 'replaceText="note"', "spotlight=true", 'd="M 1 1 L 2 2"']) {
      const result = new AnnotationDslParser().feed(`[STEP: label="Scroll" ${args}]`);
      expect(result.completedTags).toEqual([]);
      expect(result.droppedTags).toHaveLength(1);
      expect(result.droppedTags[0]).toContain("STEP does not support");
    }
  });

  it("allows one guide tag per reply across TARGET, HOVER, and STEP, first one wins", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed('[STEP: label="Scroll"] 먼저. [TARGET: x=5 y=6 w=7 h=8] [HOVER: x=1 y=2 w=3 h=4]');
    expect(result.completedTags).toHaveLength(1);
    expect(result.completedTags[0]).toMatchObject({ annotation: { shape: "step" } });
    expect(result.droppedTags).toHaveLength(2);

    const second = new AnnotationDslParser().feed('[TARGET: x=5 y=6 w=7 h=8] [STEP: label="Scroll"]');
    expect(second.completedTags).toHaveLength(1);
    expect(second.droppedTags).toEqual(["extra STEP tag: only one TARGET, HOVER, or STEP per reply"]);
  });

  it("holds a partial STEP opener until the tag completes", () => {
    const parser = new AnnotationDslParser();
    expect(parser.feed("먼저 [ST").cleanText).toBe("먼저 ");
    const result = parser.feed('EP: label="Scroll"] 스크롤해요.');
    expect(result.completedTags).toHaveLength(1);
  });

  it("does not let a malformed TARGET use up the reply's single guide slot", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed("[TARGET: x=1 y=2] [TARGET: x=5 y=6 w=7 h=8]");

    expect(result.droppedTags).toEqual(["TARGET requires x, y, w, and h"]);
    expect(result.completedTags).toHaveLength(1);
  });

  it("ignores a step that is not N/M and keeps the guide pointing at its target", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed('[TARGET: x=1 y=2 w=3 h=4 step="second"]');

    expect(result.completedTags).toEqual([
      { kind: "annotation", annotation: { id: "dsl-1", shape: "target", x: 1, y: 2, w: 3, h: 4 } },
    ]);
    expect(result.healedTags).toEqual(["TARGET: invalid step ignored"]);
    const long = new AnnotationDslParser().feed('[TARGET: x=1 y=2 w=3 h=4 step="123/4"]');
    expect(long.completedTags[0]).toMatchObject({ annotation: { shape: "target" } });
    expect(long.completedTags[0]).not.toMatchObject({ annotation: { step: expect.anything() } });
  });

  it("never carries callout text, spotlight, or path data on a guide tag", () => {
    const parser = new AnnotationDslParser();
    const result = parser.feed('[TARGET: x=1 y=2 w=3 h=4 text="note" replaceText="x" spotlight d="M 0 0 L 1 1"]');

    expect(result.completedTags).toEqual([
      { kind: "annotation", annotation: { id: "dsl-1", shape: "target", x: 1, y: 2, w: 3, h: 4 } },
    ]);
    expect(result.healedTags[0]).toContain("unknown key ignored");
  });

  it("waits for a split TARGET opener and emits its boundary once", () => {
    const parser = new AnnotationDslParser();
    const first = parser.feed("눌러요. [TAR");
    const second = parser.feed("GET: x=1 y=2 w=3 h=4] 여기요.");

    expect(first.cleanText).toBe("눌러요. ");
    expect(second.streamItems.filter((item) => item.kind === "visualBoundary")).toEqual([{ kind: "visualBoundary", verb: "TARGET" }]);
    expect(second.completedTags).toHaveLength(1);
  });
});
