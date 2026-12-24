/**
 * The boards of the Mac's reference pictures (.agents/skills/picky-swift-ui-mockup, "quick-input-bubble": the production views, and
 * their check at 100% and 130% text), piece by piece in the same order, so compare.mjs can lay each piece over its picture.
 */
import type { JSX } from "preact";
import type { RemoteMainMessage } from "@src/remote/protocol";
import { t } from "../../src/i18n";
import { pageRuler } from "../../src/overlay/geometry/text-measure";
import type { ActivityLine } from "../../src/overlay/model/activity";
import { layoutReply, type ReplyInput } from "../../src/overlay/model/reply-layout";
import { ActivityCard } from "../../src/overlay/view/ActivityCard";
import { ReplyCard } from "../../src/overlay/view/Bubbles";
import { Companion, WaitingDots } from "../../src/overlay/view/Companion";
import { StopPill, type StopPillProps } from "../../src/overlay/view/Pills";
import { QuickInput, type QuickInputProps } from "../../src/quick-input/QuickInput";
import { mainTimeline } from "../../src/room/policy/main-tasks";

export interface Piece {
  readonly name: string;
  /** What the picture shows around it: the plain board, or another app's window. */
  readonly stage: "plain" | "desk";
  readonly view: JSX.Element;
  /** Why it is drawn but not scored. */
  readonly skip?: string;
}

const nothing = (): void => {};
export const NO_HISTORY: QuickInputProps["history"] = { entries: [], height: 148, reduceTransparency: false, now: 0, isStartingConversation: false, pending: new Set(), refusals: new Map(), onNewConversation: nothing, onReply: nothing, onResolve: nothing };

export function quickInput(draft: string, scale: number, changes: Partial<QuickInputProps> = {}): JSX.Element {
  return <QuickInput opening={0} draft={draft} recipient={{ kind: "main" }} agentName="Picky" replyTo={null} isSending={false} error={null} screens={1} fontScale={scale} history={NO_HISTORY} onDraft={nothing} onSubmit={nothing} onClose={nothing} onClearReply={nothing} onToggleScreens={nothing} {...changes} />;
}

export function stopPill(look: StopPillProps["look"], reply: StopPillProps["reply"] = "available", isHovered = false): JSX.Element {
  return <div class="pill-frame" data-hover-dismiss={isHovered ? "" : undefined}><StopPill look={look} reply={reply} onStop={nothing} onDismissReply={nothing} /></div>;
}

export function replyCard(text: string, changes: Partial<ReplyInput> = {}, name = "Picky", isReadAloud = changes.reading != null): JSX.Element {
  const { layout } = layoutReply(undefined, { text, identity: "reply", size: "standard", reading: null, ...changes }, pageRuler());
  return <ReplyCard layout={layout} agentName={name} isReadAloud={isReadAloud} />;
}

const activity = (lines: readonly ActivityLine[], isQuestionPending = false): JSX.Element => <ActivityCard lines={lines} isQuestionPending={isQuestionPending} appIcon={() => undefined} now={0} reduceMotion />;
const step = (label: string, detail: string | undefined, isRunning: boolean, kind: ActivityLine["kind"] = "step"): ActivityLine => ({ kind, label, detail, isRunning });
const DOTS = <WaitingDots now={0} reduceMotion />;

function verifyBoard(isEnglish: boolean, scale: number): Piece[] {
  const long = "Refactor the payment module retry policy and logging";
  const recipient = { kind: "pickle", id: "p", name: isEnglish ? long : "결제 모듈의 재시도 정책과 로깅을 나누는 리팩터링" } as const;
  const answer = isEnglish ? "The build passed. Three files changed, and the tests ran in 42 seconds." : "빌드가 통과했어요. 바뀐 파일은 3개이고 테스트는 42초 걸렸어요.";
  const plain = (name: string, view: JSX.Element, skip?: string): Piece => ({ name, stage: "plain", view, skip });
  return [
    plain("quick input, empty", quickInput("", scale)),
    plain("quick input, typed", quickInput("Summarize this page", scale)),
    plain("quick input, no screen controls", quickInput("Summarize this page", scale, { screens: null })),
    plain("quick input, Pickle, no screen", quickInput("Run the tests too", scale, { recipient, screens: 0 })),
    plain("quick input, Pickle, 3 screens", quickInput("Run the tests too", scale, { recipient, screens: 3 })),
    plain("quick input, failed", quickInput("Summarize this page", scale, { error: isEnglish ? "Picky could not be reached. Check that Picky is running, then send it again." : "Picky에 연결하지 못했어요. Picky가 실행 중인지 확인하고 다시 보내 주세요." })),
    plain("stop pill, rest", stopPill("rest")),
    plain("stop pill, over dismiss", stopPill("rest", "available", true)),
    plain("stop pill, armed", stopPill("armed")),
    plain("stop pill, dismissed", stopPill("rest", "dismissed")),
    plain("stop pill, stopped", stopPill("stopped", "hidden")),
    plain("reply, small", replyCard(answer, { size: "small" })),
    plain("reply, default", replyCard(answer, {}, "Picky", true)),
    plain("reply, large", replyCard(answer, { size: "large" }, "My very long assistant name", true)),
    plain("reply, extra large", replyCard(answer, { size: "extraLarge" }, "Picky", true)),
    plain("reply, two letters", replyCard(isEnglish ? "OK" : "네", {}, "Picky", true)),
    plain("activity, thinking and tool", activity([step(t("overlay.activity.thinking"), "check the calendar first, then the mail", true), step("read", "Sources/Payments/PaymentService+Retry.swift", true)]), "the app no longer shows reasoning"),
    plain("activity, finished", activity([step("bash", "pnpm test", false)])),
    plain("activity, Pickle", activity([step("pickle", long, true, "pickle")])),
    plain("activity, question", activity([], true)),
    plain("waiting dots", DOTS),
  ];
}

const LONG_REPLY = "결제 모듈 리팩터링을 살펴봤어요. `PaymentService`가 재시도와 로깅을 함께 들고 있어서 두 군데로 나누는 게 좋겠어요.\n\n먼저 재시도 정책을 별도 타입으로 빼고, 기존 테스트가 그대로 통과하는지 확인할게요. 그다음 로깅을 미들웨어로 옮기면 서비스 본문은 절반쯤으로 줄어요. 지금 바로 피클에 맡길까요?";
const READING = { current: "먼저 재시도 정책을 별도 타입으로 빼고, 기존 테스트가 그대로 통과하는지 확인할게요.", upcoming: ["그다음 로깅을 미들웨어로 옮기면 서비스 본문은 절반쯤으로 줄어요.", "지금 바로 피클에 맡길까요?"] };
const message = (id: string, role: RemoteMainMessage["role"], text: string, createdAt: number): RemoteMainMessage => ({ id, role, text, createdAt: new Date(createdAt * 1000).toISOString() });
export const HISTORY = mainTimeline({
  tasks: [], decisions: [], messages: [
    message("1", "user", "오늘 일정 알려줘", 1_796_600_000),
    message("2", "assistant", "오늘은 **2시 디자인 리뷰**와 4시 30분 주간 회의가 있어요. 리뷰 자료는 아직 올라오지 않았어요.", 1_796_600_004),
  ],
});

/** The mascot in its 39 px frame, as the board places it. */
function mascot(cursor: "idle" | "processing"): JSX.Element {
  return <div class="mascot-frame"><Companion mood={{ cursor, isStartled: false, animatesAtRest: true, reduceMotion: true }} color={{ cursor, before: cursor, since: 0 }} scale={1} isPickle={false} now={10} /></div>;
}

function overlayBoard(): Piece[] {
  const desk = (name: string, cursor: "idle" | "processing", above: JSX.Element | null, below: JSX.Element | null, skip?: string): Piece => ({ name, stage: "desk", skip, view: <div class="cursor-stage">{above}{mascot(cursor)}{below}</div> });
  return [
    desk("reply, short", "idle", null, replyCard("빌드가 통과했어요. 바뀐 파일은 3개예요.")),
    desk("reply, read aloud", "idle", null, replyCard(LONG_REPLY, { reading: READING })),
    desk("activity, thinking and tool", "processing", activity([step("생각 중…", "캘린더부터 확인", true), step("read", "PaymentService.swift", true)]), null, "the app no longer shows reasoning"),
    desk("activity, Pickle", "processing", activity([step("피클 만들기", "결제 모듈 리팩터링", true, "pickle")]), null),
    desk("activity, question", "idle", activity([], true), null),
    desk("waiting dots", "idle", null, DOTS),
  ];
}

function quickInputBoard(): Piece[] {
  const desk = (name: string, view: JSX.Element): Piece => ({ name, stage: "desk", view: <div class="input-stage">{view}</div> });
  const draft = "이 PR 요약해줘";
  return [
    desk("empty", quickInput("", 1)),
    desk("typing", quickInput(draft, 1)),
    desk("wrapped", quickInput("이 화면에 보이는 PR에서 결제 재시도 로직이 바뀐 부분만 골라서 요약해 주고, 테스트가 빠진 곳이 있으면 같이 알려줘", 1, { screens: 2 })),
    desk("Pickle", quickInput("테스트도 같이 돌려줘", 1, { recipient: { kind: "pickle", id: "p", name: "결제 모듈 리팩터링" }, screens: 0 })),
    desk("with conversation", quickInput(draft, 1, { history: { ...NO_HISTORY, entries: HISTORY } })),
    desk("sending", quickInput(draft, 1, { isSending: true })),
    desk("failed", quickInput(draft, 1, { error: "Picky에 연결하지 못했어요. 다시 보내 주세요." })),
  ];
}

function stopPillBoard(): Piece[] {
  const desk = (name: string, view: JSX.Element): Piece => ({ name, stage: "desk", view: <div class="pill-stage">{view}</div> });
  return [desk("rest", stopPill("rest")), desk("over dismiss", stopPill("rest", "available", true)), desk("armed", stopPill("armed")), desk("dismissed", stopPill("rest", "dismissed")), desk("stopped", stopPill("stopped", "hidden"))];
}

export const BOARDS: Readonly<Record<string, () => Piece[]>> = {
  "en-100": () => verifyBoard(true, 1),
  "en-130": () => verifyBoard(true, 1.3),
  "ko-130": () => verifyBoard(false, 1.3),
  "1-quick-input-current": quickInputBoard,
  "2-stop-pill-current": stopPillBoard,
  "3-overlay-current": overlayBoard,
};
