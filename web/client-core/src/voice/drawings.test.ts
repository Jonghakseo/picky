/** What the agent draws, as one display shows it: colors that stand out, translations that pass for the text, and guides. */
import { describe, expect, it } from "vitest";
import type { ScreenPixels } from "../interaction/replace-text-style";
import { MAIN_DISPLAY } from "./testing/fake-ports";
import { VoiceWorld } from "./testing/voice-world";

const SIZE = { width: 1600, height: 1200 };
const flat = (red: number, green: number, blue: number) => ({ width: 4, height: 3, rgb: Uint8Array.from({ length: 36 }, (_, index) => [red, green, blue][index % 3]) });

async function asked(prepare: (world: VoiceWorld) => void = () => {}, text = "어디야?"): Promise<{ world: VoiceWorld; contextId: string; draw: (annotations: object[], more?: object) => Promise<void> }> {
  const world = new VoiceWorld();
  prepare(world);
  await world.say(text);
  const contextId = lastContext(world).id;
  return { world, contextId, draw: (annotations, more) => draw(world, contextId, annotations, more) };
}

const lastContext = (world: VoiceWorld) => world.host.sentOf("routeTask").at(-1)!.context as { id: string; transcript: string; displayTranscript?: string };

async function draw(world: VoiceWorld, contextId: string, annotations: object[], more: object = {}): Promise<void> {
  await world.hostSends({ type: "annotationOverlayRequested", request: { id: "r", mode: "append", contextId, contextGeneration: 0, screenId: "screen1", screenBounds: MAIN_DISPLAY.frame, screenshotSize: SIZE, annotations, ...more } });
  // An answer that only draws shows it when the turn ends.
  await world.hostSends({ type: "mainTurnSettled", contextId });
  await world.clock.pass(3);
}

const box = (id: string, more: object = {}) => ({ id, shape: "rect", x: 200, y: 200, w: 400, h: 100, ...more });
const styles = (world: VoiceWorld) => Object.fromEntries(world.overlay.drawings.map(({ id, visualStyle }) => [id, visualStyle.palette]));

describe("the color of strokes", () => {
  // parity: P15-135, P15-137, P16-089
  it("is blue on a light screen, yellow on a blue one, and one for a whole turn", async () => {
    const light = await asked((world) => { world.context.colors = flat(255, 255, 255); });
    await light.draw([box("a")]);
    expect(styles(light.world)).toEqual({ a: "actionBlue" });

    const blue = await asked((world) => { world.context.colors = flat(37, 99, 235); });
    await blue.draw([box("a")]);
    await blue.draw([box("b", { x: 900 })]);
    expect(styles(blue.world)).toEqual({ a: "signalYellow", b: "signalYellow" });

    const unknown = await asked();
    await unknown.draw([box("a")]);
    expect(styles(unknown.world)).toEqual({ a: "actionBlue" });
  });
});

describe("a translation over its text", () => {
  /** Dark bars on a light ground, as wide as asked for. */
  const page = ({ width, height }: { width: number; height: number }): ScreenPixels => {
    const rgba = new Uint8Array(width * height * 4).fill(255);
    for (let y = 20; y < 38; y += 1) for (let x = 260; x < 420; x += 1) if (x % 6 < 2) rgba.set([20, 20, 20], (y * width + x) * 4);
    return { width, height, rgba };
  };
  const translation = [box("t", { replaceText: "저장" })];
  const look = (world: VoiceWorld) => world.overlay.drawings[0]?.replaceAppearance;

  // parity: P16-092, P16-095, P16-096
  it("shows nothing until the screen was read, then takes the look of what it covers", async () => {
    let answer = (): void => {};
    const requests: unknown[] = [];
    const { world, draw } = await asked((made) => {
      made.context.pixels = (request) => {
        requests.push(request);
        return new Promise((resolve) => { answer = () => resolve(page(request.rect)); });
      };
    });
    const drawing = draw(translation);
    await world.clock.pass(1);
    expect(look(world)).toEqual({ type: "pending" });
    answer();
    await drawing;
    // 240 points to the sides where the display goes on, 8 above and below; y grows upward.
    expect(requests).toEqual([{ displayID: "main", rect: { x: 0, y: 442, width: 540, height: 66 } }]);
    expect(look(world)).toMatchObject({ type: "sampled", style: { background: { red: 1, green: 1, blue: 1 }, foreground: { red: expect.closeTo(20 / 255, 9) }, lineCount: 1 } });
  });

  // parity: P16-093, P16-094
  it("becomes a note when the screen cannot be read in 1.5 s, and a late answer changes nothing", async () => {
    let answer = (): void => {};
    const { world, draw } = await asked((made) => { made.context.pixels = (request) => new Promise((resolve) => { answer = () => resolve(page(request.rect)); }); });
    await draw(translation);
    expect(look(world)).toEqual({ type: "unavailable" });
    answer();
    await world.clock.pass(1);
    expect(look(world)).toEqual({ type: "unavailable" });
    world.context.pixels = () => Promise.reject(new Error("protected"));
    await draw([box("u", { replaceText: "닫기" })], { mode: "replace" });
    expect(look(world)).toEqual({ type: "unavailable" });
  });
});

describe("a guide", () => {
  const ring = { id: "ring", shape: "target", x: 200, y: 200, w: 200, h: 100, label: "파일" };
  /** Its middle on the desktop: the screenshot is twice the display, and y grows upward. */
  const IN_RING = [150, 475] as const;
  const guide = (world: VoiceWorld) => world.overlay.guide;

  // parity: P14-101, P14-102, P14-106, P14-108, P14-109, P15-172, P15-176, P15-178, P15-180, P15-182, P23-138, P13-190
  it("waits for the click, takes the ring down, and asks for the next step with a new screenshot", async () => {
    const { world, draw } = await asked(undefined, "파일 저장하는 법 알려줘");
    expect([guide(world), world.pointer.presses.size]).toEqual([null, 0]);
    await draw([ring, { ...ring, id: "second" }]);
    expect(guide(world)).toEqual({ phase: "waiting", stepNumber: 1 });
    world.pointer.press(5, 5);
    await world.clock.pass(3);
    expect(world.host.sentOf("routeTask")).toHaveLength(1);
    world.settings = { ...world.settings, attachScreenshotsOnlyWhenInked: true };
    world.pointer.press(...IN_RING);
    expect(world.pointer.presses.size, "it listens only while a step waits").toBe(0);
    expect(world.overlay).toMatchObject({ drawings: [], guide: { phase: "checking", stepNumber: 1 } });
    await world.clock.pass(1.9);
    expect(world.host.sentOf("routeTask")).toHaveLength(1);
    await world.clock.pass(0.2);
    expect(world.host.sentOf("routeTask")).toHaveLength(2);
    const next = lastContext(world);
    expect(next).toMatchObject({ displayTranscript: "안내 1단계 완료", source: "text", screenshots: [{ id: "shot-1" }] });
    expect(next.transcript).toMatch(/^Guided step 1 done: the user clicked "파일"\. Original goal: 파일 저장하는 법 알려줘\./);
    expect(world.overlay.isWaiting).toBe(true);

    await drawNext(world, next.id, { ...ring, x: 800, label: "저장" });
    expect(guide(world)).toEqual({ phase: "waiting", stepNumber: 2 });
    world.runtime.confirmGuideStep();
    await world.clock.pass(3);
    expect(lastContext(world).transcript, "the goal is still the user's").toContain("Original goal: 파일 저장하는 법 알려줘.");
  });
  const drawNext = (world: VoiceWorld, contextId: string, annotation: object): Promise<void> => draw(world, contextId, [annotation], { mode: "replace" });

  // parity: P14-103, P15-173
  it("takes a pointer that rests on the spot for 0.6 s, also one that was there before", async () => {
    const { world, contextId } = await asked((made) => { made.context.pointer = { x: 150, y: 475 }; });
    await world.hostSends({ type: "annotationOverlayRequested", request: { id: "r", mode: "replace", contextId, contextGeneration: 0, screenBounds: MAIN_DISPLAY.frame, screenshotSize: SIZE, annotations: [{ ...ring, shape: "hover" }] } });
    await world.hostSends({ type: "mainTurnSettled", contextId });
    await world.clock.pass(0.3);
    world.pointer.move(0, 0);
    world.pointer.move(...IN_RING);
    await world.clock.pass(0.5);
    expect(guide(world)?.phase).toBe("waiting");
    await world.clock.pass(0.2);
    expect(guide(world)?.phase).toBe("checking");
    expect(world.pointer.moves.size).toBe(0);
  });

  // parity: P14-104, P15-181, P15-183, P15-184
  it("without a spot goes on with Done, and ends with Stop, together with a turn that looks for the next step", async () => {
    const { world, draw } = await asked();
    await draw([{ id: "s", shape: "step", label: "아래로 스크롤" }]);
    expect(guide(world)).toEqual({ phase: "emphasized", stepNumber: 1 });
    world.runtime.confirmGuideStep();
    await world.clock.pass(3);
    expect(world.host.sentOf("routeTask")).toHaveLength(2);
    const aborts = world.host.sentOf("abortMainAgent").length;
    world.runtime.stopGuide();
    await world.clock.pass(1);
    expect(guide(world)).toBeNull();
    expect(world.host.sentOf("abortMainAgent")).toHaveLength(aborts + 1);
  });

  // parity: P14-105, P15-175
  it("ends when the answer brings no new spot, when the turn is stopped, and after a minute without the user", async () => {
    const first = await asked();
    await first.draw([ring]);
    first.world.pointer.press(...IN_RING);
    await first.world.clock.pass(3);
    await first.world.hostSends({ type: "quickReply", contextId: lastContext(first.world).id, text: "다 됐어요." });
    expect(guide(first.world)?.phase).toBe("checking");
    await first.world.clock.pass(2.1);
    expect(guide(first.world)).toBeNull();

    const second = await asked();
    await second.draw([ring]);
    second.world.runtime.stopTurn();
    expect(second.world.overlay).toMatchObject({ guide: null, drawings: [] });

    const third = await asked();
    await third.draw([ring]);
    await third.world.clock.pass(58);
    expect(third.world.overlay).toMatchObject({ guide: null, drawings: [] });
    expect(third.world.pointer.presses.size).toBe(0);
  });

  // parity: P14-107
  it("captures the screen for the next step once it changed and went still", async () => {
    let shade = 10;
    const { world, draw } = await asked((made) => { made.context.scene = async () => ({ width: 10, height: 10, luminance: new Uint8Array(100).fill(shade) }); });
    await draw([ring]);
    world.pointer.press(...IN_RING);
    await world.clock.pass(0.7);
    shade = 200;
    await world.clock.pass(0.8);
    expect(world.host.sentOf("routeTask")).toHaveLength(1);
    await world.clock.pass(0.6);
    expect(world.host.sentOf("routeTask")).toHaveLength(2);
  });

  it("gives up without a trace when the next step cannot be asked for", async () => {
    const { world, draw } = await asked();
    await draw([ring]);
    world.host.refuse = ({ type }) => (type === "routeTask" ? "offline" : undefined);
    world.pointer.press(...IN_RING);
    await world.clock.pass(3);
    expect(world.overlay).toMatchObject({ guide: null, isWaiting: false, bubble: { text: "offline" } });
  });

  // parity: P21-221
  it("does not start while Picky operates an app, which holds the mascot", async () => {
    const { world, draw } = await asked();
    const landed = world.runtime.mascot.fly({ x: 100, y: 500 }, MAIN_DISPLAY.frame, 2, { pointsPerSecond: 1_600, shortest: 0.2, longest: 0.7 });
    const { pointer } = world.overlay;
    expect(world.overlay).toMatchObject({ isHeldByDevice: true, pointer: { at: { x: 100, y: 100 }, pace: { pointsPerSecond: 1_600 } }, mascotEffect: null });
    world.runtime.pointerParked(pointer!.id);
    expect(await landed).toBe(true);
    world.runtime.mascot.play("press");
    expect(world.overlay.mascotEffect).toEqual({ id: 1, effect: "press" });
    await draw([ring]);
    expect(world.overlay).toMatchObject({ guide: null, isHeldByDevice: true });
    const late = world.runtime.mascot.fly({ x: 1, y: 1 }, MAIN_DISPLAY.frame, 2);
    await world.clock.pass(2);
    expect(await late).toBe(false);
    world.runtime.mascot.release(pointer!.id);
    expect(world.overlay.isHeldByDevice, "an older run ended").toBe(true);
    world.runtime.mascot.release();
    expect(world.overlay).toMatchObject({ isHeldByDevice: false, pointer: null });
  });
});
