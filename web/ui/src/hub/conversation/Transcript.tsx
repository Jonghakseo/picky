/** The scrolling conversation (`PickyHubConversationTranscript`): it opens at its end and follows it, unless the user reads further up. */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { MainDelegationDecision, MainTask } from "@src/features/main-tasks/schema";
import type { PickyReplyReference } from "@src/protocol-reply-reference";
import { hubTokens } from "../../desktop/tokens/hub";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { markdownRendererState } from "../../room/markdown/Markdown";
import { HubButton } from "../components/buttons";
import { useHub } from "../components/environment";
import { HubEmptyState } from "../components/states";
import type { HubNavigator } from "../model/navigator";
import { startOfDay } from "../calendar/model/days";
import { DecisionEntry, TaskBlock, type Asked, type DelegationChoice, type PickleCardActions } from "./blocks";
import { Message, type MessageActions } from "./Message";
import { isNearEnd, isQuestionInView, scrollTarget, showsNextSteps, timeline, waitingQuestion, type ConversationMessage, type HandedPickle, type TimelineEntry } from "./model";

export interface TranscriptData {
  /** The transcript has arrived once: before that an empty one means nothing. */
  isLoaded: boolean;
  messages: readonly ConversationMessage[];
  tasks: readonly MainTask[];
  decisions: readonly MainDelegationDecision[];
  /** The Pickles that got work from here, by id, in the dock or archived. */
  pickles: Readonly<Record<string, HandedPickle>>;
  /** The system shows no notification of Picky's, whatever a card's switch says. */
  notificationsBlocked: boolean;
  /** When the first answer of all was written, during setup. */
  firstReplyAt?: number;
}
/** Made once: a message or a card is drawn again when its actions are others. */
export interface TranscriptActions extends MessageActions, PickleCardActions {
  controlTask(id: string, action: "stop" | "resume"): Asked;
  resolveDelegation(id: string, choice: DelegationChoice): Asked;
  /** Asks the system again whether it shows notifications. It never prompts. */
  recheckNotifications(): void;
  /** Absent where there is no voice practice. */
  openVoicePractice?(): void;
}

const { duration } = hubTokens.motion.conversationScroll;
const movesLittle = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Eases out over the Mac's time: the browser's own smooth scrolling takes longer the farther it goes. */
function glide(box: HTMLElement, to: number): void {
  const from = box.scrollTop;
  if (movesLittle() || document.hidden) return void (box.scrollTop = to);
  const start = performance.now();
  const step = (now: number): void => {
    const done = Math.min(1, (now - start) / duration);
    box.scrollTop = from + (to - from) * (1 - (1 - done) ** 2);
    if (done < 1 && box.isConnected) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function NextSteps({ onOpenVoicePractice }: { onOpenVoicePractice?: (() => void) | undefined }): JSX.Element {
  return (
    <section class="hv-next">
      <h2>{t("hub.onboarding.next.title")}</h2>
      {onOpenVoicePractice && <button type="button" class="hb-card hb-focus" onClick={onOpenVoicePractice}><strong><Icon name="mic" size={16} />{t("hub.onboarding.next.voice.title")}</strong><span>{t("hub.onboarding.next.voice.detail")}</span></button>}
      <p>{t("hub.onboarding.menuBarHint")}</p>
    </section>
  );
}

/** Above the field while a question waits out of view. The answer itself is given in the question. */
const QuestionBar = ({ text, onAnswer }: { text: string; onAnswer: () => void }): JSX.Element => (
  <div class="hv-bar"><div class="hb-card" role="status"><Icon name="questionmark.circle.fill" size={16} /><div><em>{t("hud.question.needed")}</em><strong>{text}</strong></div><HubButton title={t("hub.conversation.waitingQuestion.answer")} onPress={onAnswer} /></div></div>
);

export function Transcript({ data, now, isActive, navigator, actions, onReply }: { data: TranscriptData; now: number; isActive: boolean; navigator: HubNavigator; actions: TranscriptActions; onReply: (to: PickyReplyReference) => void }): JSX.Element {
  const { mainAgentName } = useHub();
  const today = startOfDay(now);
  const { isLoaded, messages, tasks, decisions, pickles, notificationsBlocked, firstReplyAt } = data;
  const box = useRef<HTMLDivElement>(null);
  const isAtEnd = useRef(true);
  const [hasNews, setHasNews] = useState(false);
  const [isQuestionReachable, setQuestionReachable] = useState(true);
  const entries = useMemo(() => timeline(messages, tasks, decisions), [messages, tasks, decisions]);
  const question = waitingQuestion(entries);
  const questionKey = useRef(question?.key);
  questionKey.current = question?.key;

  const entryNode = (key: string): HTMLElement | null => box.current!.querySelector(`[data-entry="${CSS.escape(key)}"]`);
  const toEnd = (isGliding: boolean): void => {
    const node = box.current!;
    isAtEnd.current = true;
    setHasNews(false);
    if (isGliding) glide(node, node.scrollHeight - node.clientHeight);
    else node.scrollTop = node.scrollHeight;
  };
  const toEntry = (key: string, place: "top" | "middle"): void => {
    const [node, target] = [box.current!, entryNode(key)];
    if (!target) return;
    const [view, own] = [node.getBoundingClientRect(), target.getBoundingClientRect()];
    glide(node, node.scrollTop + own.top - view.top - (place === "middle" ? (view.height - own.height) / 2 : 0));
  };
  const look = (): void => {
    const node = box.current;
    // Setup took the place of the pages before the last scroll was told.
    if (!node) return;
    isAtEnd.current = isNearEnd(node);
    if (isAtEnd.current) setHasNews(false);
    const target = questionKey.current === undefined ? null : entryNode(questionKey.current);
    if (!target) return setQuestionReachable(true);
    const [view, own] = [node.getBoundingClientRect(), target.getBoundingClientRect()];
    setQuestionReachable(isQuestionInView({ top: own.top - view.top, bottom: own.bottom - view.top }, view.height));
  };

  // Before the first paint, and once more when the Markdown renderer has come: the oldest message never flashes by.
  const request = navigator.state.value.requests.conversation;
  const renderer = markdownRendererState.value;
  const isOpening = useRef(true);
  useLayoutEffect(() => {
    if (!request && (isOpening.current || isAtEnd.current)) toEnd(false);
    // Without an answer of the agent there is nothing to render, and the renderer is not asked for.
    if (isLoaded && (renderer !== "loading" || !messages.some(({ role }) => role === "assistant"))) isOpening.current = false;
  }, [renderer, isLoaded]);
  // A request wins over following the end. It is kept until the transcript can answer it.
  useLayoutEffect(() => {
    if (!isActive || !request) return;
    const target = scrollTarget(entries, request.replyDate, isLoaded);
    if (target.kind === "wait") return;
    navigator.send({ type: "consume", page: "conversation", id: request.id });
    if (target.kind !== "entry") return toEnd(false);
    isOpening.current = false;
    isAtEnd.current = false;
    toEntry(target.key, "top");
  }, [isActive, request?.id, entries, isLoaded]);
  // Only an entry at the end counts as new. One that changes its state keeps its place and moves nothing.
  const last = entries.at(-1)?.key;
  const seen = useRef(last);
  useLayoutEffect(() => {
    if (seen.current === last) return;
    seen.current = last;
    if (isOpening.current || request) return;
    if (isAtEnd.current) toEnd(true);
    else setHasNews(true);
  }, [last]);
  useLayoutEffect(look, [question?.key, isActive]);
  useEffect(() => {
    const observer = new ResizeObserver(look);
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  // Choosing the open page again in the sidebar.
  const { scrollReset } = navigator.state.value;
  const isFirstReset = useRef(true);
  useLayoutEffect(() => {
    if (!isFirstReset.current && scrollReset?.page === "conversation") box.current!.scrollTop = 0;
    isFirstReset.current = false;
  }, [scrollReset?.token]);

  const hasCard = entries.some((entry) => entry.kind === "decision" && entry.decision.pickle?.sessionId !== undefined);
  const recheck = useRef(actions.recheckNotifications);
  recheck.current = actions.recheckNotifications;
  useEffect(() => {
    if (!isActive || !hasCard) return;
    // Also when the user comes back from the system's settings.
    const ask = (): void => recheck.current();
    ask();
    addEventListener("focus", ask);
    return () => removeEventListener("focus", ask);
  }, [isActive, hasCard]);

  const draw = (entry: TimelineEntry): ComponentChildren => {
    switch (entry.kind) {
      case "message": return <Message message={entry.message as ConversationMessage} mainAgentName={mainAgentName} today={today} actions={actions} onReply={onReply} />;
      case "task": return <TaskBlock task={entry.task} onControl={(action) => actions.controlTask(entry.task.id, action)} />;
      case "decision": return <DecisionEntry decision={entry.decision as MainDelegationDecision} pickles={pickles} isSystemBlocked={notificationsBlocked} actions={actions} onResolve={(choice) => actions.resolveDelegation(entry.decision.id, choice)} />;
    }
  };
  return (
    <>
      <div class="hv-view">
        <div ref={box} class="hv-scroll" onScroll={look}>
          <div class="hv-entries">
            {entries.length === 0 && isLoaded && <HubEmptyState icon="bubble.left.and.bubble.right" title={t("hub.conversation.empty.title", mainAgentName)} message={t("hub.conversation.empty.message")} />}
            {entries.map((entry) => <div key={entry.key} data-entry={entry.key}>{draw(entry)}</div>)}
            {showsNextSteps(entries, firstReplyAt) && <NextSteps onOpenVoicePractice={actions.openVoicePractice} />}
          </div>
        </div>
        {hasNews && <div class="hv-news"><HubButton title={t("hub.conversation.newMessages")} role="secondary" icon="arrow.down" onPress={() => toEnd(true)} /></div>}
      </div>
      {question && !isQuestionReachable && <QuestionBar text={question.text} onAnswer={() => toEntry(question.key, "middle")} />}
    </>
  );
}
