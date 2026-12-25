/** The peek at the main conversation above Quick Input's card: `QuickInputHistorySection` and the rows of `QuickInputMainTaskRows`. */
import type { JSX } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { PickyReplyReference } from "@src/protocol-reply-reference";
import type { RemoteMainDelegation, RemoteMainMessage, RemoteMainTask } from "@src/remote/protocol";
import { quickInputTokens } from "../desktop/tokens/quick-input";
import { currentLocale, t } from "../i18n";
import { Icon, type SymbolName } from "../icon/Icon";
import { ReadingDocument } from "../reading/ReadingDocument";
import { ReadingMenu, useTextMenu } from "../reading/text-menu";
import { decisionCreatingPickle, decisionFailed, decisionNeedsUser, TASK_TIER_KEY, taskDisplayState, taskElapsedSince, taskElapsedText, taskStatusKey, type MainTimelineEntry, type TaskDisplayState } from "../room/policy/main-tasks";
import { replyPreview, replyReference } from "../room/policy/reply";
import { css } from "../overlay/view/css";
import { hasEarlier, historyAnchor, type HistorySurface } from "./history";

const { history: HISTORY } = quickInputTokens;

export type DelegationChoice = "pickle" | "task" | "cancel";

export interface QuickInputHistoryProps {
  readonly opening: number;
  readonly entries: readonly MainTimelineEntry[];
  readonly agentName: string;
  /** `historyCardHeight`. */
  readonly height: number;
  readonly reduceTransparency: boolean;
  /** Milliseconds since 1970, for the running time of a Task; a new value every five seconds is enough. */
  readonly now: number;
  readonly isStartingConversation: boolean;
  /** Questions whose answer is on its way, and why an answer was refused, by question id. */
  readonly pending: ReadonlySet<string>;
  readonly refusals: ReadonlyMap<string, string>;
  readonly onNewConversation: () => void;
  readonly onReply: (reply: PickyReplyReference) => void;
  /** An address of the web, or one of Picky's own (`picky://`). */
  readonly onOpenLink?: (url: string) => void;
  /** A path as the answer names it. */
  readonly onOpenFile?: (path: string) => void;
  readonly onResolve: (decisionID: string, choice: DelegationChoice) => void;
  /** Undefined where no page can open a Pickle. The page closes Quick Input. */
  readonly onOpenPickle?: (sessionID: string) => void;
}

/** The user's own words, plain, with the message they reply to and the menu of a text (`PickyReplyQuoteView`, `contextMenu`). */
function UserText({ text, replyTo, onReply }: { text: string; replyTo: PickyReplyReference | undefined; onReply: (selection?: string) => void }): JSX.Element {
  const { open, menu } = useTextMenu(onReply);
  const preview = replyTo && replyPreview(replyTo.excerpt);
  return (
    <>
      {preview && <div class="qi-message-quote" title={replyTo.excerpt} role="note" aria-label={t("hud.message.replyQuote.accessibilityLabel", preview)}>{preview}</div>}
      <p onContextMenu={open}>{text}</p>
      {menu && <ReadingMenu {...menu} />}
    </>
  );
}

function Message({ message: { role, text, createdAt, replyTo }, agentName, onReply, ...links }: { message: RemoteMainMessage } & Pick<QuickInputHistoryProps, "agentName" | "onReply" | "onOpenLink" | "onOpenFile">): JSX.Element {
  const time = new Intl.DateTimeFormat(currentLocale(), { hour: "numeric", minute: "2-digit" }).format(new Date(createdAt));
  const reply = replyReference(role, text);
  const quote = (selection?: string): void => {
    const quoted = replyReference(role, selection ?? text);
    if (quoted) onReply(selection === undefined ? quoted : { ...quoted, partial: true });
  };
  return (
    <article class="qi-message" data-role={role}>
      <header>
        <b>{role === "user" ? t("hub.conversation.you") : agentName}</b>
        {reply && <button type="button" class="qi-message-reply" title={t("hud.message.reply")} aria-label={t("hud.message.reply")} onClick={() => onReply(reply)}><Icon name="arrowshape.turn.up.left" size={11} /></button>}
        <time dateTime={createdAt}>{time}</time>
      </header>
      {role === "user" ? <UserText text={text} replyTo={replyTo} onReply={quote} /> : <ReadingDocument preset="compact" text={text} {...links} onReply={quote} />}
    </article>
  );
}

/** `PickyMainTaskDisplayState.symbolName` and `tone`. */
const TASK_LOOKS: Readonly<Record<TaskDisplayState, readonly [symbol: SymbolName, tone: string]>> = {
  queued: ["clock", "neutral"],
  evaluating: ["gearshape.2", "active"],
  running: ["gearshape.2", "active"],
  waiting: ["gearshape.2", "active"],
  stopping: ["stop.circle", "active"],
  completed: ["checkmark.circle.fill", "success"],
  failed: ["exclamationmark.triangle.fill", "danger"],
  blocked: ["hand.raised.fill", "warning"],
  handedOff: ["arrow.turn.up.right", "neutral"],
  cancelled: ["stop.circle.fill", "neutral"],
  interrupted: ["pause.circle.fill", "warning"],
};

function Task({ task, now }: { task: RemoteMainTask; now: number }): JSX.Element {
  const [symbol, tone] = TASK_LOOKS[taskDisplayState(task)];
  const since = taskElapsedSince(task);
  const [tier, status] = [task.tier && t(TASK_TIER_KEY[task.tier]), t(taskStatusKey(task))];
  return (
    <div class="qi-task" data-tone={tone} role="group" aria-label={[t("hub.tasks.block.label"), task.title, tier, status].filter(Boolean).join(", ")}>
      <Icon name={symbol} size={13} />
      <span class="qi-task-title" title={task.title}>{task.title}</span>
      {tier && <span class="qi-task-tier">{t("quickInput.task.tierPrefix", tier)}</span>}
      {since !== null && <span class="qi-task-time">{taskElapsedText(since, now)}</span>}
      <span class="qi-task-state">{status}</span>
    </div>
  );
}

function Question({ decision, isPending, refusal, onResolve }: { decision: RemoteMainDelegation; isPending: boolean; refusal: string | undefined; onResolve: QuickInputHistoryProps["onResolve"] }): JSX.Element {
  const [hasFailed, isWaiting] = [decisionFailed(decision), decisionNeedsUser(decision)];
  const state = t(hasFailed ? "hub.tasks.decision.failed" : isWaiting ? "hub.tasks.decision.pending" : "hub.tasks.decision.creating");
  const problem = refusal ?? (hasFailed ? decision.pickle?.error : undefined);
  const answer = (choice: DelegationChoice, text: string, look: string): JSX.Element => <button type="button" class={`qi-answer ${look}`} disabled={isPending} onClick={() => onResolve(decision.id, choice)}>{text}</button>;
  return (
    <div class="qi-question" data-waiting={isWaiting ? "" : undefined} data-failed={hasFailed ? "" : undefined}>
      <Icon name={hasFailed ? "exclamationmark.triangle.fill" : "arrow.triangle.branch"} size={13} />
      <div>
        <b>{hasFailed ? state : decision.question || state}</b>
        <p>{decision.title}</p>
        {problem && <p class="qi-question-problem">{problem}</p>}
      </div>
      {isWaiting || hasFailed ? (
        <footer>
          {answer("cancel", t("hub.tasks.decision.cancel"), "is-quiet")}
          <span class="qi-space" />
          {decision.canRunAsTask !== false && answer("task", t("hub.tasks.decision.runAsTask"), "is-second")}
          {answer("pickle", t(isWaiting ? "hub.tasks.decision.handToPickle" : "hub.tasks.decision.retry"), "is-first")}
        </footer>
      ) : <footer aria-live="polite"><i class="qi-spinner" />{state}</footer>}
    </div>
  );
}

function Answered({ decision: { state, title, pickle }, onOpenPickle }: { decision: RemoteMainDelegation; onOpenPickle: QuickInputHistoryProps["onOpenPickle"] }): JSX.Element {
  const [symbol, key]: readonly [SymbolName, string] = state === "pickle" ? ["arrow.turn.up.right", "hub.tasks.decision.record.pickle"] : state === "task" ? ["play.circle", "hub.tasks.decision.record.task"] : ["xmark.circle", "hub.tasks.decision.record.cancelled"];
  const session = state === "pickle" ? pickle?.sessionId : undefined;
  return (
    <div class="qi-answered" title={title}>
      <Icon name={symbol} size={13} />
      <span>{t(key)}</span>
      {session && onOpenPickle && <button type="button" onClick={() => onOpenPickle(session)}>{t("hub.tasks.decision.openPickle")}</button>}
    </div>
  );
}

function Entry({ entry, props }: { entry: MainTimelineEntry; props: QuickInputHistoryProps }): JSX.Element {
  if (entry.kind === "message") return <Message message={entry.message} agentName={props.agentName} onReply={props.onReply} {...(props.onOpenLink ? { onOpenLink: props.onOpenLink } : {})} {...(props.onOpenFile ? { onOpenFile: props.onOpenFile } : {})} />;
  if (entry.kind === "task") return <Task task={entry.task} now={props.now} />;
  const { decision } = entry;
  if (decisionNeedsUser(decision) || decisionFailed(decision) || decisionCreatingPickle(decision)) return <Question decision={decision} isPending={props.pending.has(decision.id)} refusal={props.refusals.get(decision.id)} onResolve={props.onResolve} />;
  return <Answered decision={decision} onOpenPickle={props.onOpenPickle} />;
}

export function QuickInputHistory(props: QuickInputHistoryProps): JSX.Element {
  const { opening, entries, height, reduceTransparency, isStartingConversation, onNewConversation } = props;
  const view = useRef<HTMLDivElement>(null);
  // The opening in which the user scrolled. The next one is light again without a transition back.
  const [scrolledIn, setScrolledIn] = useState<number>();
  const [isAtTop, setIsAtTop] = useState(false);
  const surface: HistorySurface = reduceTransparency || scrolledIn === opening ? "solid" : "light";
  const [anchor, last] = [historyAnchor(entries), entries.at(-1)?.key];
  useLayoutEffect(() => {
    const node = view.current;
    const target = node?.querySelector<HTMLElement>(`[data-key="${CSS.escape(anchor ?? "")}"]`);
    if (node && target) node.scrollTop = target.offsetTop;
  }, [opening, anchor, last]);
  const isSolid = surface === "solid";
  return (
    <div class="qi-history" data-surface={surface}>
      <div class="qi-history-actions" aria-hidden={!isSolid}>
        <button type="button" disabled={!isSolid || isStartingConversation} aria-label={t(isStartingConversation ? "messages.newSession.starting" : "messages.newSession")} onClick={onNewConversation}>
          {isStartingConversation ? <i class="qi-spinner" /> : <Icon name="arrow.counterclockwise" size={12} />}
          {t("messages.newSession")}
        </button>
      </div>
      {/* Only a wheel or trackpad makes the card solid: the page's own scrolling to the last turn does not. */}
      <div class="qi-history-card" onWheel={() => setScrolledIn(opening)}>
        <div ref={view} class="qi-history-view" tabIndex={0} role="log" aria-live="off" aria-label={t("quickInput.recentConversation")} style={css({ height: height - HISTORY.cardVerticalPadding })} onScroll={(event) => setIsAtTop(event.currentTarget.scrollTop <= 0.5)}>
          {entries.map((entry) => <div key={entry.key} data-key={entry.key}><Entry entry={entry} props={props} /></div>)}
        </div>
        {isSolid && !isAtTop && hasEarlier(entries) && <i class="qi-history-fade" />}
      </div>
    </div>
  );
}
