/**
 * What Picky draws on the screen, on made-up data. `?scene=` picks it; without one the page lists the scenes. Boards are the Mac's
 * reference pictures. `turn` and `drawings` play recorded turns: by the clock, or step by step with `?still` and `harness.at(seconds)`.
 */
import { render, type ComponentChildren, type JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import "../../src/styles/tokens.css";
import "../../src/styles/desktop-tokens.css";
import "../../src/styles/desktop-fonts.css";
import "../../src/overlay/overlay.css";
import "../../src/overlay/question-panel.css";
import "../../src/quick-input/quick-input.css";
import "./page.css";
import type { OverlayDrawing } from "@picky/client-core/voice/overlay-state";
import { usePlatformStrings } from "../../src/desktop/platform-strings";
import { setLocale, type Locale } from "../../src/i18n";
import { activityWindow, bubbleWindow, mascotWindow, type Display } from "../../src/overlay/geometry/displays";
import { LABEL_GAP, STARTLED_GAP } from "../../src/overlay/geometry/placement";
import type { Point, Rect, Size } from "../../src/overlay/geometry/rect";
import { pageRuler } from "../../src/overlay/geometry/text-measure";
import type { ActivityLine } from "../../src/overlay/model/activity";
import { initialCompanion, labelLook, stepCompanion, type CompanionState } from "../../src/overlay/model/companion";
import { planDrawings } from "../../src/overlay/model/drawing-plan";
import { drawInk, NO_INK, type InkState } from "../../src/overlay/model/ink";
import type { MoodChange } from "../../src/overlay/model/mascot";
import { layoutReply, type ReplyMemory } from "../../src/overlay/model/reply-layout";
import { companionVisibility } from "../../src/overlay/model/visibility";
import { ActivityCard } from "../../src/overlay/view/ActivityCard";
import { PointerLabel, PromptBubble, ReplyCard, StartledBubble } from "../../src/overlay/view/Bubbles";
import { Companion, WaitingDots } from "../../src/overlay/view/Companion";
import { areDrawing, Drawings, drawingTimes } from "../../src/overlay/view/Drawings";
import { css } from "../../src/overlay/view/css";
import { CaptureBorder, InkLayer } from "../../src/overlay/view/Ink";
import { CapturePill, DismissControl, GuidePill, StopPill, type StopPillProps } from "../../src/overlay/view/Pills";
import { QuestionPanel } from "../../src/overlay/view/QuestionPanel";
import { ThemeImages } from "../../src/overlay/view/theme-glyph";
import type { QuickInputProps } from "../../src/quick-input/QuickInput";
import { mainTimeline } from "../../src/room/policy/main-tasks";
import { BOARDS, HISTORY, NO_HISTORY, quickInput, replyCard, type Piece } from "./boards";
import { createdAt, QUESTIONS } from "./questions";
import type { RemoteMainMessage } from "@src/remote/protocol";
import { DISPLAY, RecordedTurn } from "./turn";

const query = new URLSearchParams(location.search);
const locale = (query.get("lang") ?? "ko") as Locale;
const scale = Number(query.get("scale") ?? 1);
const reduceMotion = query.has("reduce");
usePlatformStrings();
setLocale(locale);
document.documentElement.lang = locale;
document.documentElement.dataset.theme = query.get("theme") ?? "light";
document.documentElement.style.setProperty("--hud-font-scale", String(scale));

interface Harness {
  /** Draws the scene as it is at this second. */
  at: (seconds: number) => void;
  /** What the scene's controls were asked for. */
  calls: [name: string, ...values: unknown[]][];
  set: (props: Partial<QuickInputProps>) => void;
  /** For speed.mjs: draws the next frame of the busiest scene. */
  frame?: (index: number) => void;
  drawn: Record<string, Rect | undefined>;
  /** The agent says something while Quick Input is open. */
  say: (text: string, more?: Partial<Said>) => void;
  /** Asks one of questions.ts, or nothing. */
  ask: (name: string | null) => void;
  /** When every question was asked. */
  askedAt: string;
  /** How the next answers end: a reason is a refusal. */
  refusal?: string;
}
const harness: Harness = { at: () => {}, calls: [], set: () => {}, drawn: {}, ask: () => {}, askedAt: createdAt, say: () => {} };
Object.assign(globalThis, { harness });
const call = (name: string) => (...values: unknown[]): void => void harness.calls.push([name, ...values]);

const RULER = pageRuler;
const MAIN: Display = { id: "main", scale: 1, frame: { x: 0, y: 0, ...DISPLAY }, workArea: { x: 0, y: 0, ...DISPLAY } };

/** A window the shell would move, placed by the same functions. */
function ShellWindow({ rect, inset = 0, children }: { rect: Rect; inset?: number; children: ComponentChildren }): JSX.Element {
  return <div class="shell-window" style={css({ left: rect.x + inset, top: rect.y + inset, width: rect.width - inset * 2, height: rect.height - inset * 2 })}>{children}</div>;
}

/** Measures a card, then puts its window beside the anchor. */
function Beside({ anchor, place, children }: { anchor: Point; place: (anchor: Point, card: Size) => Rect; children: ComponentChildren }): JSX.Element {
  const card = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>();
  useLayoutEffect(() => {
    const node = card.current;
    if (node && (node.offsetWidth !== size?.width || node.offsetHeight !== size.height)) setSize({ width: node.offsetWidth, height: node.offsetHeight });
  });
  const rect = place(anchor, size ?? { width: 0, height: 0 });
  return <div class="shell-window" style={css({ left: rect.x + 6, top: rect.y + 6, visibility: size ? undefined : "hidden" })}><div ref={card} style={css({ width: "max-content" })}>{children}</div></div>;
}

const PREFERENCES = { showsMascot: true, showsPrompt: true, showsReply: true };
const WORKING: readonly ActivityLine[] = [{ kind: "step", label: "파일 보는 중", isRunning: true, icon: { symbol: "doc.text" } }];

/** One display through a recorded turn, stepped at 60 Hz whatever the page's frame rate is. */
class TurnScene {
  private turn: RecordedTurn;
  private companion: CompanionState = initialCompanion({ x: 120, y: 140 }, 0);
  private mood: MoodChange = { cursor: "idle", before: "idle", since: 0 };
  private reply?: ReplyMemory;
  private prompt?: { text: string; since: number };
  private times: ReadonlyMap<string, number> = new Map();
  private step = 0;

  constructor(private readonly make: () => RecordedTurn) {
    this.turn = make();
  }

  pointerAt(now: number): Point {
    return { x: 120 + Math.min(now, 8) * 28, y: 140 + Math.sin(now * 0.9) * 46 };
  }

  at(seconds: number): JSX.Element {
    if (seconds * 60 < this.step) Object.assign(this, new TurnScene(this.make));
    let shown = this.turn.at(this.step / 60);
    for (; this.step <= seconds * 60; this.step += 1) {
      const now = this.step / 60;
      shown = this.turn.at(now);
      const { state, report } = stepCompanion(this.companion, { pointer: this.pointerAt(now), display: DISPLAY, target: shown.pointer, isNarrated: shown.isNarrated, trails: true, reduceMotion, canStartle: false, random: () => 0.5 }, now);
      this.companion = state;
      if (report) this.turn.report(report.type, report.pointerID);
      if (shown.cursor !== this.mood.cursor) this.mood = { cursor: shown.cursor, before: this.mood.cursor, since: now };
      this.prompt = shown.prompt === null ? undefined : this.prompt?.text === shown.prompt ? this.prompt : { text: shown.prompt, since: now };
      this.times = drawingTimes(this.times, shown.drawings.map(({ id }) => id), now);
    }
    const now = (this.step - 1) / 60;
    const { motion, mode, scale: size } = this.companion;
    const isBusy = shown.cursor === "processing";
    const up = companionVisibility(shown, mode, PREFERENCES, { isPointerHere: true, isPointerVisible: true, isQuickInputOpen: false, isInkActive: false, hasInputTarget: false, isPointingElsewhere: false, isHeldByDevice: false, hasQuestionPanel: false, hasActivity: isBusy, hasPendingQuestion: false, isNarratingWithoutText: false, isReplyStreaming: shown.isStreaming });
    this.reply = up.reply && shown.bubble ? layoutReply(this.reply, { ...shown.bubble, size: "standard", reading: shown.reading }, RULER()) : undefined;
    const label = shown.pointer && labelLook(this.companion, shown.pointer, reduceMotion, now);
    const plan = planDrawings(shown.drawings, DISPLAY, RULER());
    return (
      <div class="display" data-cursor={shown.cursor} data-mode={mode} data-drawing={areDrawing(this.times, now) ? "" : undefined}>
        <Drawings plan={plan} display={DISPLAY} times={this.times} now={now} reduceMotion={reduceMotion} />
        {up.mascot && <ShellWindow rect={mascotWindow(MAIN, motion.at)}><Companion mood={{ cursor: shown.cursor, isStartled: false, animatesAtRest: true, reduceMotion }} color={this.mood} scale={size} isPickle={false} now={now} /></ShellWindow>}
        {up.activity && <Beside anchor={motion.at} place={(anchor, card) => activityWindow(MAIN, anchor, card).rect}><ActivityCard lines={WORKING} isQuestionPending={false} appIcon={() => undefined} now={now} reduceMotion={reduceMotion} /></Beside>}
        {up.prompt && this.prompt && <Beside anchor={motion.at} place={(anchor, card) => bubbleWindow(MAIN, anchor, card).rect}><PromptBubble {...this.prompt} ruler={RULER()} now={now} /></Beside>}
        {up.reply && this.reply && <Beside anchor={motion.at} place={(anchor, card) => bubbleWindow(MAIN, anchor, card).rect}><ReplyCard layout={this.reply.layout} agentName="Picky" isReadAloud={shown.reading !== null} /></Beside>}
        {label && <Beside anchor={motion.at} place={(anchor, card) => bubbleWindow(MAIN, anchor, card, LABEL_GAP).rect}><PointerLabel look={label} /></Beside>}
        <i class="pointer" style={css({ left: this.pointerAt(now).x, top: this.pointerAt(now).y })} />
      </div>
    );
  }
}

/** Press, speak, release, think, answer aloud. */
const PUSH_TO_TALK = (): RecordedTurn => new RecordedTurn("recognizedVoicePromptStaysVisibleUntilSpokenResponseStarts", [{ at: 4.5, input: { type: "voiceEnds" } }]);
/** A drawing is made while its sentence is read, the mascot visits it, waits, goes on to the next, and flies back. */
const DRAWINGS = (): RecordedTurn => new RecordedTurn("annotationPointerParkAppendAndSettleUpdatesOnlyCurrentPointer");

const style = { palette: "actionBlue", keyline: "light" } as const;
const item = (id: string, changes: Partial<OverlayDrawing>): OverlayDrawing => ({ id, shape: "rect", spotlight: false, visualStyle: style, ...changes });
const SAMPLE = { background: { red: 0.95, green: 0.96, blue: 0.98 }, foreground: { red: 0.1, green: 0.12, blue: 0.2 }, fontSize: 15, isSemibold: true, lineCount: 1, isCentered: false, leadingRoom: 0, trailingRoom: 120 };
export const EVERY_DRAWING: readonly OverlayDrawing[] = [
  item("box", { rect: { x: 60, y: 60, width: 180, height: 60 }, label: "저장 버튼" }),
  item("line", { shape: "line", point: { x: 300, y: 90 }, endPoint: { x: 470, y: 150 }, label: "여기로 이동" }),
  item("path", { shape: "path", label: "추세", visualStyle: { palette: "signalYellow", keyline: "dark" }, pathCommands: [{ type: "move", to: { x: 540, y: 160 } }, { type: "cubic", to: { x: 700, y: 60 }, control1: { x: 600, y: 170 }, control2: { x: 640, y: 40 } }] }),
  item("note", { rect: { x: 60, y: 200, width: 260, height: 40 }, text: "결제 주기: 연간. 중간에 바꾸면 남은 기간만큼 일할 계산해요." }),
  item("note-2", { rect: { x: 60, y: 330, width: 200, height: 30 }, text: "무료 체험은 14일이에요." }),
  item("translation", { rect: { x: 470, y: 420, width: 130, height: 24 }, replaceText: "첫 응답까지 걸린 시간", replaceAppearance: { type: "sampled", style: SAMPLE } }),
  item("ring", { shape: "target", rect: { x: 640, y: 480, width: 90, height: 32 } }),
];
const SPOTLIGHT: readonly OverlayDrawing[] = [item("a", { rect: { x: 80, y: 90, width: 200, height: 80 }, spotlight: true }), item("b", { rect: { x: 220, y: 130, width: 200, height: 120 }, spotlight: true, label: "여기" }), item("c", { shape: "line", point: { x: 500, y: 400 }, endPoint: { x: 700, y: 440 }, spotlight: true })];

function inkOf(points: readonly Point[], isOpen = false): InkState {
  return points.reduce((ink, point, index) => drawInk(ink, index === 0 ? "begin" : index === points.length - 1 && !isOpen ? "finish" : "extend", point, index / 60), NO_INK);
}
const wave = (length: number): Point[] => Array.from({ length }, (_, index) => ({ x: 80 + index * 6, y: 300 + Math.sin(index / 6) * 60 }));

function Still({ drawings }: { drawings: readonly OverlayDrawing[] }): JSX.Element {
  const plan = useMemo(() => planDrawings(drawings, DISPLAY, RULER()), [drawings]);
  const [now, setNow] = useState(10);
  harness.at = setNow;
  return <div class="display"><Drawings plan={plan} display={DISPLAY} times={new Map(drawings.map(({ id }) => [id, 0]))} now={now} reduceMotion={reduceMotion} /></div>;
}

/** Text of every kind in cards and labels, to see that what was measured holds what is drawn. */
const TEXTS = ["짧은 말", "한 줄보다 긴 한국어 문장을 카드 안에 넣고, 띄어쓰기에서 줄이 바뀌는지 봐요. 숫자 1,234,567원과 괄호(이런 것)도 있어요.", "The discount is applied ten times. Check the total, the currency and the due date before you pay the invoice.", "https://example.com/a/very/long/address/that/does/not/break/anywhere/and/runs/past/the/edge", "첫 문단이에요.\n\n둘째 문단은 비운 줄 뒤에 와요.\n셋째 줄", "日本語の文章は単語の間に空白がありません。長い文章でも切れずに表示されます。"];
function Texts(): JSX.Element {
  const drawings = TEXTS.map((text, index) => item(`t${index}`, { rect: { x: 40 + (index % 2) * 380, y: 30 + Math.floor(index / 2) * 190, width: 120 + index * 30, height: 24 }, text }));
  const labels = ["저장", "Save the draft before you leave", "ÅÇgjpqy 한글", "아주 긴 이름표 아주 긴 이름표 아주 긴 이름표 아주 긴 이름표"].map((label, index) => item(`l${index}`, { shape: "line", label, point: { x: 300, y: 40 + index * 60 }, endPoint: { x: 420, y: 40 + index * 60 } }));
  return <><Still drawings={drawings} /><Still drawings={labels} /></>;
}

/** The cards as they change: `harness.at` moves their clock. */
function Cards(): JSX.Element {
  const [seconds, setSeconds] = useState(0);
  harness.at = setSeconds;
  const lines: readonly ActivityLine[] = [
    { kind: "step", label: "파일 보는 중", isRunning: false, icon: { symbol: "doc.text" } },
    { kind: "step", label: "Google Chrome 조작 중", detail: "주문 내역", isRunning: true, icon: { app: "Google Chrome" }, since: 0 },
  ];
  const card = (shown: readonly ActivityLine[], isQuestionPending = false): JSX.Element => <ActivityCard lines={shown} isQuestionPending={isQuestionPending} appIcon={(app) => (app === "Google Chrome" ? "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>" : undefined)} now={seconds} reduceMotion={reduceMotion} />;
  return (
    <div class="bubbles">
      <div>{replyCard("빌드가 통과했어요.", {}, "Picky", false)}</div>
      <div>{replyCard("빌드가 통과했어요.", {}, "Picky", true)}</div>
      <div data-hub>{layoutHubCard()}</div>
      <div>{card(lines)}</div>
      <div>{card([{ kind: "step", label: "작업 중", isRunning: true }])}</div>
      <div>{card(lines, true)}</div>
      <WaitingDots now={seconds} reduceMotion={reduceMotion} />
      <PromptBubble text="설정 열어줘" ruler={RULER()} since={0} now={seconds} />
      <Companion mood={{ cursor: "idle", isStartled: false, animatesAtRest: true, reduceMotion }} color={{ cursor: "idle", before: "idle", since: 0 }} scale={1 + seconds * 0.3} isPickle={false} now={seconds} />
      <Companion mood={{ cursor: "idle", isStartled: false, animatesAtRest: false, reduceMotion }} color={{ cursor: "idle", before: "idle", since: 0 }} scale={1} isPickle now={seconds} />
      <StartledBubble language={locale} />
    </div>
  );
}

function layoutHubCard(): JSX.Element {
  const { layout } = layoutReply(undefined, { text: "미리 보기", identity: null, size: "standard", reading: null }, RULER());
  return <ReplyCard layout={layout} agentName="Picky" isReadAloud={false} palette="hub" />;
}

/** What `speed.mjs` replays: many drawings, a stroke of ink and the companion, a new frame each time. */
function Busy({ part }: { part: string }): JSX.Element {
  const [index, setIndex] = useState(0);
  harness.frame = setIndex;
  const now = index / 60;
  const drawings = useMemo(() => Array.from({ length: 24 }, (_, at) => item(`d${at}`, at % 3 === 0 ? { rect: { x: 40 + (at % 6) * 300, y: 60 + Math.floor(at / 6) * 240, width: 220, height: 90 }, label: `상자 ${at}` } : at % 3 === 1 ? { shape: "line", point: { x: 60 + (at % 6) * 300, y: 200 + Math.floor(at / 6) * 200 }, endPoint: { x: 280 + (at % 6) * 290, y: 140 + Math.floor(at / 6) * 230 } } : { shape: "path", pathCommands: [{ type: "move", to: { x: 40 + (at % 6) * 290, y: 220 + Math.floor(at / 6) * 220 } }, { type: "cubic", to: { x: 240 + (at % 6) * 280, y: 120 + Math.floor(at / 6) * 230 }, control1: { x: 90 + (at % 6) * 300, y: 90 }, control2: { x: 200 + (at % 6) * 300, y: 400 } }] })), []);
  const display = { width: 1920, height: 1080 };
  const plan = useMemo(() => planDrawings(drawings, display, RULER()), [drawings]);
  // Every 30 frames all of them are drawn again, so most frames have strokes in progress.
  const times = new Map(drawings.map(({ id }) => [id, Math.floor(now / 0.5) * 0.5]));
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useMemo(() => plan.outlines.flatMap(({ strokes }) => strokes.map((stroke, at) => ({ path: new Path2D(stroke), length: lengthOf(stroke), at, count: strokes.length }))), [plan]);
  useLayoutEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const progress = Math.min(1, (now % 0.5) / 0.4);
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, display.width, display.height);
    Object.assign(context, { strokeStyle: "#2563eb", lineWidth: 1.5, lineCap: "round", lineJoin: "round" });
    for (const { path, length, at, count } of strokes) {
      const part = Math.min(Math.max(progress * count - at, 0), 1);
      if (part <= 0) continue;
      context.setLineDash([length * part, length * 2]);
      context.stroke(path);
    }
  });
  const pointer = { x: 900 + Math.sin(now * 2) * 700, y: 500 + Math.cos(now * 2.7) * 380 };
  const ink = useMemo(() => ({ points: Array.from({ length: 600 }, (_, at) => ({ x: 100 + at * 2.6, y: 540 + Math.sin(at / 9) * 220 })) }), []);
  return (
    <div class="display" style={css(display)}>
      {part === "drawings" && <Drawings plan={plan} display={display} times={times} now={now} reduceMotion={false} />}
      {part === "canvas" && <canvas ref={canvas} width={display.width} height={display.height} />}
      {part === "ink" && <InkLayer ink={{ strokes: [ink.points.slice(0, 2 + ((index * 3) % 598))], isDrawing: true, trail: Array.from({ length: 27 }, (_, at) => ({ x: pointer.x - at * 7, y: pointer.y, at: now - (27 - at) / 60 })) }} display={display} now={now} />}
      {part === "companion" && <div class="shell-window" style={css({ width: 128, height: 128, transform: `translate(${pointer.x}px, ${pointer.y}px)` })}><Companion mood={{ cursor: "processing", isStartled: false, animatesAtRest: true, reduceMotion: false }} color={{ cursor: "processing", before: "idle", since: 0 }} scale={1 + 0.3 * Math.abs(Math.sin(now * 3))} isPickle={false} now={now} /></div>}
    </div>
  );
}

function lengthOf(stroke: string): number {
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", stroke);
  return path.getTotalLength();
}

/** Quick Input with a page's part: it keeps the draft and writes down what it is asked for. */
function Composer(): JSX.Element {
  const [props, setProps] = useState<Partial<QuickInputProps>>({});
  const [draft, setDraft] = useState("");
  harness.set = (next) => setProps((before) => ({ ...before, ...next }));
  return <div class="composer-window">{quickInput(draft, scale, { onDraft: setDraft, onSubmit: call("submit"), onClose: call("close"), onToggleScreens: call("toggleScreens"), onClearReply: call("clearReply"), onSize: call("size"), ...props })}</div>;
}

type Said = Pick<RemoteMainMessage, "role" | "text" | "replyTo">;

/** Quick Input's conversation, which goes on while it is open. */
function Talk(): JSX.Element {
  const [said, setSaid] = useState<Said[]>([]);
  harness.say = (text, more) => setSaid((before) => [...before, { role: "assistant", text, ...more }]);
  const entries = [...(query.has("short") ? HISTORY : LONG_HISTORY), ...said.map((message, index) => ({ kind: "message" as const, key: `said-${index}`, message: { id: `said-${index}`, ...message, createdAt: at(60 + index) } }))];
  return <div class="composer-window">{quickInput("", scale, { onSize: call("size"), onClose: call("close"), history: { ...NO_HISTORY, entries, now: Date.parse(at(95)), reduceTransparency: query.has("opaque"), onNewConversation: call("newConversation"), onResolve: call("resolve"), onOpenPickle: call("openPickle"), onReply: call("reply") } })}</div>;
}

const at = (second: number): string => new Date(1_796_600_000_000 + second * 1000).toISOString();
const LONG_HISTORY = mainTimeline({
  messages: [...Array.from({ length: 12 }, (_, index) => ({ id: `m${index}`, role: index % 2 === 0 ? "user" as const : "assistant" as const, text: `${index}번째 말이에요. 카드보다 긴 대화를 만들려고 몇 줄로 넘어가게 적었어요.`, createdAt: at(index) }))],
  tasks: [{ id: "t", title: "분기 매출 표를 다시 계산해서 보고서에 넣기", status: "running", readonly: false, createdAt: at(20), updatedAt: at(20), revisionStartedAt: at(20), canStop: true, canResume: false, tier: "balanced" }],
  decisions: [{ id: "q", state: "pending", title: "할인 계산 고치기", question: "이 수정은 피클에게 맡길까요?", instructions: "", createdAt: at(21), updatedAt: at(21) }, ...(query.has("creating") ? [{ id: "q2", state: "pickle" as const, title: "표 만들기", instructions: "", createdAt: at(22), updatedAt: at(22), pickle: { state: "creating" as const } }, { id: "q3", state: "pickle" as const, title: "표 고치기", instructions: "", createdAt: at(23), updatedAt: at(23), pickle: { state: "failed" as const, error: "폴더를 찾지 못했어요." } }] : []), { id: "done", state: "pickle", title: "로그 정리", instructions: "", createdAt: at(3), updatedAt: at(3), pickle: { state: "created", sessionId: "s" } }],
});

/** The panel as its page has it: an answer that was taken ends the question. */
function Asking(): JSX.Element {
  const [name, setName] = useState<string | null>(query.get("ask") ?? "one");
  harness.ask = setName;
  const onAnswer = async (requestId: string, value: unknown): Promise<string | undefined> => {
    call("answer")(requestId, value);
    await new Promise((done) => setTimeout(done, 30));
    if (harness.refusal === undefined) setName((asked) => (asked !== null && QUESTIONS[asked]!.id === requestId ? null : asked));
    return harness.refusal;
  };
  return <QuestionPanel request={name === null ? null : QUESTIONS[name]!} agentName="Picky" onAnswer={onAnswer} onSize={call("size")} onShown={call("shown")} onMove={call("move")} onOpenLink={call("openLink")} />;
}

const now = Number(query.get("now") ?? 0.2);
const drawn = (name: string) => (rect: Rect | undefined): void => { harness.drawn[name] = rect; };
const SCENES: Readonly<Record<string, () => JSX.Element>> = {
  every: () => <Still drawings={EVERY_DRAWING} />,
  spotlight: () => <Still drawings={SPOTLIGHT} />,
  ink: () => <div class="display"><CaptureBorder opacity={1} /><InkLayer ink={{ ...inkOf(wave(90)), strokes: [...inkOf(wave(90)).strokes, [{ x: 700, y: 120 }]], trail: Array.from({ length: 20 }, (_, index) => ({ x: 300 + index * 12, y: 480 - index * 4, at: (index - 20) / 60 + 0.1 })), press: { x: 700, y: 120, at: 0 } }} display={DISPLAY} now={0.1} /></div>,
  pills: () => (
    <div class="pills">
      <div style={css({ width: 360, height: 82 })}><StopPill look={(query.get("look") ?? "rest") as StopPillProps["look"]} reply="available" onStop={call("stop")} onDismissReply={call("dismissReply")} onDrawnRect={drawn("stop")} /></div>
      {(["waiting", "emphasized", "checking"] as const).map((phase, index) => <div key={phase} style={css({ width: 360, height: 90 })}><GuidePill guide={{ phase, stepNumber: index + 1 }} now={now} reduceMotion={reduceMotion} onDone={call("done")} onStop={call("stopGuide")} onDrawnRect={drawn(phase)} /></div>)}
      {[true, false].map((isIncluded) => <div key={String(isIncluded)} style={css({ width: 420, height: 48 })}><CapturePill isIncluded={isIncluded} onToggle={call("toggleDisplay")} onDrawnRect={drawn(`capture-${isIncluded}`)} /></div>)}
      <div style={css({ width: 220, height: 80 })}><DismissControl onDismiss={call("dismiss")} onDrawnRect={drawn("dismiss")} /></div>
    </div>
  ),
  bubbles: () => (
    <div class="bubbles">
      <PromptBubble text="다음 주 화요일 디자인 리뷰 일정을 확인하고, 참석자들에게 자료를 미리 읽어 달라고 메일을 보내 줘. 회의실도 큰 곳으로 바꿔 줘" ruler={RULER()} since={-1} now={0} />
      <PointerLabel look={{ text: "여기예요", scale: 1, opacity: 1 }} />
      <StartledBubble language={locale} />
      {(["idle", "listening", "processing", "responding"] as const).map((cursor) => <div key={cursor} class="faces">{[false, true].map((isPickle) => <Companion key={String(isPickle)} mood={{ cursor, isStartled: false, animatesAtRest: true, reduceMotion }} color={{ cursor, before: cursor, since: 0 }} scale={1} isPickle={isPickle} now={now} />)}</div>)}
    </div>
  ),
  cards: () => <Cards />,
  texts: () => <Texts />,
  replies: () => <div class="board">{TEXTS.concat([TEXTS.join("\n\n"), "**굵은 글자**와 `코드 조각`이 섞인 긴 문장은 글꼴마다 폭이 달라서 줄이 바뀌는 자리를 글자마다 재야 해요. *기울인 글자*도 있어요."]).map((text, index) => <div key={index}>{replyCard(text, { size: (["small", "standard", "large", "extraLarge"] as const)[index % 4] })}</div>)}</div>,
  startled: () => <Beside anchor={{ x: 200, y: 200 }} place={(anchor, card) => bubbleWindow(MAIN, anchor, card, STARTLED_GAP).rect}><StartledBubble language={locale} /></Beside>,
  composer: () => <Composer />,
  question: () => <Asking />,
  history: () => <Talk />,
};

function Board({ pieces }: { pieces: readonly Piece[] }): JSX.Element {
  return <div class="board">{pieces.map(({ name, stage, view, skip }) => <section key={name}><h2>{name}</h2><div class="piece" data-stage={stage} data-name={name} data-skip={skip}>{view}</div></section>)}</div>;
}

function Clock({ make }: { make: () => RecordedTurn }): JSX.Element {
  const scene = useMemo(() => new TurnScene(make), [make]);
  const [seconds, setSeconds] = useState(0);
  harness.at = setSeconds;
  useEffect(() => {
    if (query.has("still")) return;
    let frame = 0;
    const start = performance.now();
    const tick = (time: number): void => {
      setSeconds(((time - start) / 1000) % 14);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
  return scene.at(seconds);
}

function Page(): JSX.Element {
  const name = query.get("scene") ?? "";
  if (name in BOARDS) return <Board pieces={BOARDS[name]()} />;
  if (name === "turn") return <Clock make={PUSH_TO_TALK} />;
  if (name === "drawings") return <Clock make={DRAWINGS} />;
  if (name.startsWith("busy-")) return <Busy part={name.slice(5)} />;
  if (name in SCENES) {
    // A user theme with a picture of its own for the resting mascot.
    if (query.has("themed")) document.documentElement.style.setProperty("--picky-image-cursor-normal", `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="5" fill="red"/></svg>')}")`);
    return <ThemeImages.Provider value={query.has("themed") ? { "cursor.normal": { file: "cat.svg", rendering: "original" } } : {}}>{SCENES[name]()}</ThemeImages.Provider>;
  }
  const names = [...Object.keys(BOARDS), "turn", "drawings", ...Object.keys(SCENES), "busy-drawings", "busy-ink", "busy-companion"];
  return <ul class="scenes">{names.map((scene) => <li key={scene}><a href={`?scene=${scene}`}>{scene}</a> <a href={`?scene=${scene}&theme=dark`}>dark</a> <a href={`?scene=${scene}&lang=en`}>English</a></li>)}</ul>;
}

// The layouts measure text, so the fonts come first.
await Promise.all(["500 13px 'Pretendard Variable'", "500 13px D2Coding", "700 13px D2Coding"].map((font) => document.fonts.load(font, "가A")));
const root = document.getElementById("root");
if (root) render(<Page />, root);
requestAnimationFrame(() => requestAnimationFrame(() => { document.documentElement.dataset.ready = "yes"; }));
