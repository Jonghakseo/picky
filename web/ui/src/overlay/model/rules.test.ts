/** Ink, visibility, the stop pill and the drawing plan: the rules without a picture. */
import { describe, expect, it } from "vitest";
import type { ReplaceTextStyle } from "@picky/client-core/interaction/interaction-state";
import { bottom, grow, overlapArea, right } from "../geometry/rect";
import { strokeProgress } from "../geometry/rough";
import { drawing, plainRuler } from "../testing/drawings";
import { planDrawings } from "./drawing-plan";
import { decideInkGesture, drawInk, inkPath, interruptInk, NO_INK, trailSegments, type InkEvent, type InkOwner, type InkState } from "./ink";
import { INITIAL_STOP_PILL, replyControl, stepStopPill, type StopPillEvent, type StopPillState } from "./pills";
import { bubbleGap, canStartle, companionVisibility, hangsOnPointer, othersCapture, showsStopPill, type CompanionPreferences, type CompanionSurroundings, type OverlaySurface } from "./visibility";

describe("who owns the mouse while the user draws", () => {
  // parity: P15-155, P15-156, P15-157, P15-158
  it.each<[InkOwner, InkEvent, boolean, ReturnType<typeof decideInkGesture>]>([
    ["idle", "down", false, { owner: "ink", passes: false, stroke: "begin" }],
    ["idle", "down", true, { owner: "passthrough", passes: true }],
    ["ink", "drag", true, { owner: "ink", passes: false, stroke: "extend" }],
    ["passthrough", "drag", false, { owner: "passthrough", passes: true }],
    ["idle", "drag", false, { owner: "invalid", passes: false }],
    ["invalid", "drag", true, { owner: "invalid", passes: false }],
    ["invalid", "up", false, { owner: "idle", passes: false }],
    ["ink", "up", false, { owner: "idle", passes: false, stroke: "finish" }],
    ["passthrough", "up", true, { owner: "idle", passes: true }],
    ["idle", "move", true, { owner: "idle", passes: true }],
    ["idle", "move", false, { owner: "idle", passes: false }],
    ["idle", "other", true, { owner: "idle", passes: true }],
    ["idle", "other", false, { owner: "idle", passes: false }],
  ])("%s, %s, over a control: %s", (owner, event, isOverControl, decision) => {
    expect(decideInkGesture(owner, event, isOverControl)).toEqual(decision);
  });
});

describe("ink", () => {
  const stroke = (points: [number, number][], from: InkState = NO_INK): InkState =>
    points.reduce((ink, [x, y], index) => drawInk(ink, index === 0 ? "begin" : index === points.length - 1 ? "finish" : "extend", { x, y }, index / 60), from);

  // parity: P15-153, P15-161
  it("skips points closer than 3 px, keeps a click as one point, and keeps earlier strokes", () => {
    const drawn = stroke([[0, 0], [1, 1], [10, 0], [11, 1], [20, 0]]);
    expect(drawn.strokes).toEqual([[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }]]);
    expect(stroke([[50, 50], [51, 50]], drawn).strokes).toHaveLength(2);
    expect(stroke([[50, 50], [51, 50]]).strokes[0]).toHaveLength(1);
  });

  // parity: P15-161
  it("curves through the midpoints and ends on the last point", () => {
    expect(inkPath([{ x: 0, y: 0 }])).toBe("M0 0");
    expect(inkPath([{ x: 0, y: 0 }, { x: 10, y: 0 }])).toBe("M0 0L10 0");
    expect(inkPath([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 20 }])).toBe("M0 0Q0 0 5 0Q10 0 15 10L20 20");
  });

  // parity: P15-160
  it("leaves a trail that fades in 0.45 s and goes when a stroke starts", () => {
    const moved = [0, 1, 2, 3].reduce((ink, step) => drawInk(ink, undefined, { x: step * 5, y: 0 }, step * 0.1), NO_INK);
    expect(moved.trail).toHaveLength(4);
    expect(drawInk(moved, undefined, { x: 15.5, y: 0 }, 0.35)).toBe(moved);
    const fresh = trailSegments(moved.trail, 0.3);
    expect(fresh.at(-1)).toMatchObject({ width: 6, opacity: 0.55 });
    expect(fresh[0].opacity).toBeLessThan(fresh[1].opacity);
    expect(trailSegments(moved.trail, 0.8)).toEqual([]);
    expect(drawInk(moved, "begin", { x: 0, y: 0 }, 0.4).trail).toEqual([]);
  });

  // parity: P15-167
  it("drops the stroke in progress when the hook is cut off", () => {
    const first = stroke([[0, 0], [10, 0], [20, 0]]);
    const second = drawInk(drawInk(first, "begin", { x: 40, y: 40 }, 1), "extend", { x: 60, y: 60 }, 1.1);
    expect(interruptInk(second)).toMatchObject({ strokes: first.strokes, isDrawing: false, press: undefined });
    expect(interruptInk(first)).toBe(first);
  });
});

describe("what is up beside the pointer", () => {
  const PREFERENCES: CompanionPreferences = { showsMascot: true, showsPrompt: true, showsReply: true };
  const AROUND: CompanionSurroundings = {
    isPointerHere: true, isPointerVisible: true, isQuickInputOpen: false, isInkActive: false, hasInputTarget: false, isPointingElsewhere: false, isHeldByDevice: false,
    hasQuestionPanel: false, hasActivity: false, hasPendingQuestion: false, isNarratingWithoutText: false, isReplyStreaming: false,
  };
  const TURN = { isVisible: true, cursor: "idle", prompt: null, bubble: null, isWaiting: false } as const;
  type Turn = Parameters<typeof companionVisibility>[0];
  const shown = (turn: Partial<Turn>, around: Partial<CompanionSurroundings> = {}, preferences: Partial<CompanionPreferences> = {}, mode: "following" | "pointing" = "following"): string =>
    Object.entries(companionVisibility({ ...TURN, ...turn }, mode, { ...PREFERENCES, ...preferences }, { ...AROUND, ...around })).filter(([, isUp]) => isUp).map(([name]) => name).join(" ");
  const REPLY = { cursor: "responding", bubble: { text: "네", identity: null } } as const;

  // parity: P15-022, P15-024, P15-026, P15-027, P15-028, P15-029, P16-057
  it("shows one mascot, where the pointer is or where it points", () => {
    expect(shown({})).toBe("mascot");
    expect(shown({ isVisible: false })).toBe("");
    for (const change of [{ isPointerHere: false }, { isPointerVisible: false }, { isQuickInputOpen: true }, { isPointingElsewhere: true }]) expect(shown({}, change)).toBe("");
    expect(shown({}, { isPointerVisible: false, isPointerHere: false }, {}, "pointing")).toBe("mascot");
    expect(shown({}, {}, { showsMascot: false })).toBe("");
    for (const change of [{ isInkActive: true }, { hasInputTarget: true }, { isHeldByDevice: true }]) expect(shown({}, change, { showsMascot: false })).toBe("mascot");
  });

  // parity: P15-078, P15-079, P15-080, P13-106
  it("shows the recognized words until reply text is there", () => {
    const turn = { cursor: "processing", prompt: "오늘 일정" } as const;
    expect(shown(turn)).toBe("mascot prompt");
    expect(shown(turn, {}, { showsPrompt: false })).toBe("mascot");
    expect(shown(turn, { isReplyStreaming: true })).toBe("mascot");
    expect(shown(turn, { isQuickInputOpen: true })).toBe("");
  });

  // parity: P15-083, P15-084, P15-085
  it("shows the reply while it is spoken or streams, but not an empty drawing step", () => {
    expect(shown(REPLY)).toBe("mascot reply");
    expect(shown({ ...REPLY, cursor: "idle" })).toBe("mascot");
    expect(shown({ ...REPLY, cursor: "processing" }, { isReplyStreaming: true })).toBe("mascot reply");
    expect(shown(REPLY, { isNarratingWithoutText: true })).toBe("mascot");
    expect(shown(REPLY, {}, { showsReply: false })).toBe("mascot");
    expect(shown(REPLY, { isPointerHere: false })).toBe("");
  });

  // parity: P15-077, P16-003, P16-004, P14-190
  it("shows activity whatever the voice does, except beside the question itself", () => {
    expect(shown({}, { hasActivity: true })).toBe("mascot activity");
    expect(shown({}, { hasPendingQuestion: true })).toBe("mascot activity");
    expect(shown({}, { hasPendingQuestion: true, hasQuestionPanel: true })).toBe("mascot");
  });

  // parity: P15-102, P15-103
  it("stands in for a hidden mascot with dots while an answer is due", () => {
    const hidden = { showsMascot: false };
    expect(shown({ isWaiting: true }, {}, hidden)).toBe("dots");
    expect(shown({ isWaiting: true })).toBe("mascot");
    for (const change of [{ isPointerVisible: false }, { isQuickInputOpen: true }]) expect(shown({ isWaiting: true }, change, hidden)).toBe("");
    expect(shown({ isWaiting: true }, { isInkActive: true }, hidden)).toBe("mascot");
  });

  // parity: P15-072, P15-052
  it("hangs bubbles on the pointer without a mascot, and startles only an idle one", () => {
    const hidden = { ...PREFERENCES, showsMascot: false };
    expect(bubbleGap(hangsOnPointer("following", hidden, AROUND))).toEqual({ width: 14, height: 16 });
    expect(bubbleGap(hangsOnPointer("following", hidden, { ...AROUND, isInkActive: true }))).toEqual({ width: 12, height: 20 });
    expect(hangsOnPointer("following", PREFERENCES, AROUND)).toBe(false);
    expect(canStartle("idle", PREFERENCES, AROUND)).toBe(true);
    expect(canStartle("listening", PREFERENCES, AROUND)).toBe(false);
    for (const change of [{ isInkActive: true }, { isQuickInputOpen: true }, { isPointerHere: false }]) expect(canStartle("idle", PREFERENCES, { ...AROUND, ...change })).toBe(false);
  });

  // parity: P15-007, P15-124, P16-073, P16-074
  it("lets other apps capture drawings always and the rest only when the user asked for it", () => {
    const captured = (setting: boolean): string => (["companion", "bubbles", "captureBorder", "ink", "drawings", "stopPill", "guidePill", "capturePill", "dismissControl"] satisfies OverlaySurface[]).filter((surface) => othersCapture(surface, setting)).join(" ");
    expect(captured(false)).toBe("drawings");
    expect(captured(true).split(" ")).toHaveLength(9);
  });
});

describe("the stop pill", () => {
  const play = (...events: [StopPillEvent, number][]) => events.reduce<{ state: StopPillState; effects: string[] }>(({ state, effects }, [event, now]) => {
    const next = stepStopPill(state, event, now);
    return { state: next.state, effects: next.effect ? [...effects, next.effect] : effects };
  }, { state: INITIAL_STOP_PILL, effects: [] });
  const ESCAPE = { type: "escape", isRepeat: false } as const;
  const TICK = { type: "tick" } as const;

  // parity: P16-040, P16-041, P16-042, P16-045
  it("arms on Escape, stops on a second press within 0.8 s, and says so only after the Host did", () => {
    expect(play([ESCAPE, 1], [TICK, 1.7]).state.look).toBe("armed");
    expect(play([ESCAPE, 1], [TICK, 1.8]).state.look).toBe("rest");
    expect(play([ESCAPE, 1], [{ type: "escape", isRepeat: true }, 1.2]).effects).toEqual([]);
    const asked = play([ESCAPE, 1], [ESCAPE, 1.5], [TICK, 5]);
    expect(asked).toMatchObject({ state: { look: "armed", isStopping: true }, effects: ["stop"] });
    expect(stepStopPill(asked.state, { type: "answer", didStop: true }, 6).state.look).toBe("stopped");
    expect(stepStopPill(asked.state, { type: "answer", didStop: false }, 6).state).toMatchObject({ look: "rest", isStopping: false });
  });

  // parity: P16-043, P16-044, P16-039
  it("asks once, and ignores presses and hover in between", () => {
    expect(play([{ type: "press" }, 1], [{ type: "press" }, 1.1], [ESCAPE, 1.2], [{ type: "dismissReply" }, 1.3]).effects).toEqual(["stop"]);
    expect(play([{ type: "hover", isOver: true }, 1]).state.look).toBe("hover");
    expect(play([ESCAPE, 1], [{ type: "hover", isOver: true }, 1.1]).state.look).toBe("armed");
  });

  // parity: P16-046
  it("confirms for 1.2 s and leaves, unless a new turn starts", () => {
    const stopped = play([{ type: "press" }, 1], [{ type: "answer", didStop: true }, 2]);
    expect(stepStopPill(stopped.state, TICK, 3.1).effect).toBeUndefined();
    expect(stepStopPill(stopped.state, TICK, 3.2).effect).toBe("leave");
    expect(stepStopPill(stopped.state, { type: "turnStarted" }, 2.5).state).toEqual(INITIAL_STOP_PILL);
  });

  // parity: P16-050, P16-051, P13-076
  it("confirms a closed reply, then leaves only Stop until the next reply", () => {
    const { state, effects } = play([{ type: "dismissReply" }, 1]);
    expect(effects).toEqual(["dismissReply"]);
    expect(replyControl(state, true)).toBe("dismissed");
    const later = stepStopPill(state, TICK, 2.2).state;
    expect([replyControl(later, true), replyControl(later, false)]).toEqual(["hidden", "available"]);
    expect(replyControl({ ...INITIAL_STOP_PILL, look: "stopped" }, false)).toBe("hidden");
  });

  // parity: P16-033, P14-192, P13-072
  it("steps aside for a window of Picky's that uses Escape itself", () => {
    expect([showsStopPill(true, false), showsStopPill(true, true), showsStopPill(false, false)]).toEqual([true, false, false]);
  });
});

describe("what a display draws", () => {
  const SCREEN = { width: 720, height: 400 };
  const plan = (...drawings: Parameters<typeof drawing>[0][]) => planDrawings(drawings.map((changes, index) => drawing({ id: `d${index}`, ...changes })), SCREEN, plainRuler);
  const RECT = { x: 100, y: 100, width: 120, height: 40 };
  const STYLE: ReplaceTextStyle = { background: { red: 1, green: 1, blue: 1 }, foreground: { red: 0, green: 0, blue: 0 }, fontSize: 14, isSemibold: false, lineCount: 1, isCentered: false, leadingRoom: 0, trailingRoom: 200 };

  // parity: P15-131, P15-130
  it("stacks boxes, then lines, then paths, whatever order they came in, and draws a box edge by edge", () => {
    const line = { shape: "line", point: { x: 10, y: 10 }, endPoint: { x: 90, y: 90 } } as const;
    const path = { shape: "path", pathCommands: [{ type: "move", to: { x: 1, y: 1 } }, { type: "line", to: { x: 50, y: 60 } }] } as const;
    const { outlines } = plan(path, line, { rect: RECT });
    expect(outlines.map(({ id, strokes }) => [id, strokes.length])).toEqual([["d2", 8], ["d1", 2], ["d0", 2]]);
    expect([0, 1, 2, 7].map((index) => strokeProgress(0.25, index, 8))).toEqual([1, 1, 0, 0]);
    expect(strokeProgress(0.5, 1, 4)).toBe(1);
  });

  // parity: P15-125, P15-126, P15-127
  it("covers what is drawn and 32 px around it, all of the display for a spotlight, and nothing without drawings", () => {
    expect(plan({ rect: RECT }).bounds).toEqual({ x: 68, y: 68, width: 184, height: 104 });
    expect(plan({ rect: RECT, spotlight: true }).bounds).toEqual({ x: 0, y: 0, ...SCREEN });
    expect(plan().bounds).toBeUndefined();
    expect(plan({ shape: "step" }).bounds).toBeUndefined();
    const note = plan({ rect: RECT, text: "원문 옆에 놓이는 설명이에요" });
    const [card] = note.callouts;
    expect(note.bounds && [note.bounds.x <= card.frame.x, note.bounds.y <= card.frame.y, right(note.bounds) >= right(card.frame), bottom(note.bounds) >= bottom(card.frame)]).toEqual([true, true, true, true]);
  });

  // parity: P15-133
  it("gives a label its own width up to 240", () => {
    expect(plan({ rect: RECT, label: "저장" }).labels[0].frame).toMatchObject({ width: Math.ceil(plainRuler.width("저장", { size: 10.5, weight: 600 })) + 16, height: 21 });
    expect(plan({ rect: RECT, label: "아주 긴 이름표".repeat(12) }).labels[0].frame.width).toBe(240);
  });

  // parity: P15-141, P15-142
  it("draws a note instead of a sketched box, with numbers from two notes on", () => {
    const one = plan({ rect: RECT, text: "설명" });
    expect(one.outlines).toEqual([]);
    expect(one.callouts.map(({ number }) => number)).toEqual([undefined]);
    expect(plan({ rect: RECT, text: "하나" }, { rect: { ...RECT, y: 250 }, text: "둘" }).callouts.map(({ number }) => number)).toEqual([1, 2]);
  });

  // parity: P15-146, P15-147, P16-092, P16-093
  it("draws a translation over the original once it knows the look, a card when it cannot, and nothing in between", () => {
    const translated = (appearance: Parameters<typeof drawing>[0]["replaceAppearance"], text?: string) => plan({ rect: RECT, replaceText: "번역", text, replaceAppearance: appearance });
    expect(translated({ type: "sampled", style: STYLE })).toMatchObject({ replacements: [{ text: "번역" }], callouts: [] });
    expect(translated({ type: "pending" })).toMatchObject({ replacements: [], callouts: [], outlines: [], bounds: undefined });
    expect(translated({ type: "unavailable" }).callouts.map(({ text }) => text)).toEqual(["번역"]);
    expect(translated(undefined, "뜻").callouts.map(({ text }) => text)).toEqual(["번역\n\n뜻"]);
    const noted = translated({ type: "sampled", style: STYLE }, "뜻");
    expect(noted.callouts[0]).toMatchObject({ text: "뜻", source: grow(noted.replacements[0].frame, 3) });
  });

  // parity: P15-170, P16-087
  it("rings a guide target 8 px outside it, and draws nothing for a step without a spot", () => {
    expect(plan({ shape: "target", rect: RECT }, { shape: "hover", rect: RECT }).rings.map(({ rect }) => rect)).toEqual([grow(RECT, 8), grow(RECT, 8)]);
    expect(plan({ shape: "step", label: "스크롤" })).toMatchObject({ rings: [], labels: [], outlines: [] });
  });

  // parity: P15-145
  it("keeps every note off the text it explains, on the Mac's crowded page", () => {
    const items: [number, number, number, number, string][] = [
      [470, 18, 220, 18, "요금    문서    로그인"], [40, 92, 520, 36, "회의는 줄이고 더 빨리 출시하세요"],
      [40, 142, 420, 40, "비동기 스탠드업, 결정 기록, 리뷰 대기열로 회의 없이도 팀이 계속 움직여요."],
      [56, 212, 128, 18, "무료 체험 시작"], [216, 214, 70, 14, "결제 수단 등록 없이 바로 시작할 수 있어요"],
      [60, 288, 300, 18, "결제 주기: 연간. 중간에 상위 요금제로 바꾸면 남은 기간만큼 일할 계산해서 차액만 청구해요."],
    ];
    const { callouts } = plan(...items.map(([x, y, width, height, text]) => ({ rect: { x, y, width, height }, text })));
    for (const { frame, source } of callouts) {
      expect(overlapArea(frame, source)).toBe(0);
      expect(frame.x >= 16 && frame.y >= 16 && right(frame) <= 704 && bottom(frame) <= 384).toBe(true);
    }
  });
});
