/**
 * The transcript: one row per journal message, plus the live rows the HUD
 * draws under it (presence, queued input, scheduled messages).
 *
 * Source: Picky/HUD/Conversation/PickyConversationListView.swift. The row kinds
 * and their order come from `policy/message.ts`, so the phone never decides on
 * its own what a message looks like.
 */
import type { ComponentProps, JSX } from "preact";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";

import type {
  PickyAgentSession,
  PickyExtensionUiRequest,
  PickyQueueItem,
  PickySessionMessage,
} from "@src/protocol";
import type { RemoteCommand, RemoteCronRun, RemoteMainState } from "@src/remote/protocol";
import { cronRuleText, upcomingCronRuns } from "../schedule-marks";
import {
  ActivitySummary,
  AgentBubble,
  CronRunRow,
  DateDivider,
  MessageReferenceLine,
  PendingQueueRow,
  PresenceRow,
  ScheduledRow,
  ScreenContextThumbnails,
  ToolImageBubble,
  UserBubble,
  plainUserBody,
} from "./bubbles/Bubbles";
import { ErrorBubble } from "./bubbles/ErrorBubble";
import { GithubActivityLine } from "./bubbles/GithubActivityLine";
import { QuestionBubble } from "./bubbles/QuestionBubble";
import { MessageReferenceLinks, ReplyQuoteLine } from "./bubbles/ReferenceLines";
import { MainBlock } from "./MainTaskBlocks";
import {
  CompactCompletionRow,
  CompactFailureBubble,
  ExtensionCustomMessageBubble,
  NotifyBubble,
} from "./bubbles/SystemBubbles";
import type { RoomActions, RoomAutoRetry, RoomRowSlots, RoomViewModel } from "./contract";
import { crossesDay, dateDividerTitle, parseTimestamp, showsLeadingDivider, timeOfDay } from "./format";
import { locale, t } from "./i18n";
import { ClockArrowCirclepath, Flag } from "./icons";
import { Markdown } from "./markdown/Markdown";
import { queueItemText } from "./policy/composer";
import { replyReference } from "./policy/reply";
import type { PickyReplyReference } from "@src/protocol-reply-reference";
import {
  LOAD_MORE_TURN_STEP,
  anchorIdAfterLoadingMore,
  anchorIdIncluding,
  hiddenTurnCount,
  pinnedAnchorId,
  showsTopMarker,
  visibleStartIndex,
} from "./policy/history-window";
import { mainQuestionForm, mainTimeline } from "./policy/main-tasks";
import type { BubbleKind, ErrorRecovery } from "./policy/message";
import {
  CONTINUE_PROMPT_KEY,
  activitySummaryLabel,
  bubbleKind,
  errorRecovery,
  isTurnBoundary,
  mergeTurnActivitySnapshots,
  recoverableErrorId,
  visibleActivityCounts,
} from "./policy/message";
import { derivePresence } from "./policy/presence";
import { isVaultUseApproval } from "@src/remote/vault-approval";
import { localizedForDisplay, messageBodyText, withoutMacOnlyChoices } from "./policy/presentation-copy";
import { desktopApproval, vaultAlwaysOffered } from "./vault-scope";
import { resolveQuestionRequest } from "./policy/question";
import { offersReport, openAsReportMarkdown, reportTitle } from "./policy/report";
import { absoluteDetail, relativeTitle } from "./policy/schedule";
import { extensionCustomMessagePresentation } from "./policy/system-message";
import type { PendingSend } from "./policy/pending-send";
import { activityTurnRanges, type ToolHistoryRange } from "./policy/tool-history-scope";
import type { ToolHistoryRequest } from "./ToolHistorySheet";
import { userBubbleContent } from "./policy/user-message";
import { ReportSheet } from "./lazy-sheets";
import type { ReportDocument } from "./ReportSheet";
import { memo } from "../memo";
import { lazyComponent } from "../lazy";
import type { MainActivityRow as MainActivityRowType } from "./MainActivityRow";
import "./styles/transcript-parity.css";

export type QueueEdit =
  | { kind: "queue"; itemId: string; text: string }
  | { kind: "scheduled"; scheduledId: string; text: string };

export interface MessageListProps {
  sessionId: string;
  session?: PickyAgentSession;
  main?: RemoteMainState;
  actions: RoomActions;
  /** `true` when the command was accepted; the caller shows the failure note. */
  send: (command: RemoteCommand) => Promise<boolean>;
  /** Pulls a queued or scheduled text back into the composer for editing. */
  onEdit: (edit: QueueEdit) => void;
  /** Puts a withdrawn steer's text back into the composer draft. */
  onRestore: (item: PickyQueueItem) => void;
  now: number;
  /** Session Cron runs for this Pickle, from the room list. */
  cronRuns?: readonly RemoteCronRun[];
  /**
   * Puts a sent message's text back in the composer to edit and send again. Keep it stable
   * between renders: a new function redraws every row. Without it a user bubble offers no
   * "입력창에서 수정".
   */
  onReuseText?: (text: string) => void;
  /** Quotes a message in the composer so the next message replies to it. Keep it stable like `onReuseText`; without it no "답장". */
  onReply?: (reply: PickyReplyReference) => void;
  /** Live retry state of this Pickle (`session.autoRetry`); the presence line shows it before anything else. */
  autoRetry?: RoomAutoRetry;
  /** What the model writes right now (`RoomViewModel.streaming`). */
  streaming?: RoomViewModel["streaming"];
  /**
   * The message the room opened on (policy/read-position.ts). A marker before its row tells the room where to scroll,
   * and the history window reaches back to include it.
   */
  readAnchorId?: string | undefined;
  /** Sends not in the conversation yet (policy/pending-send.ts), drawn after the queued rows as "sending". */
  pendingSends?: readonly PendingSend[];
  /**
   * Opens the tool history sheet. Keep it stable between renders. Missing where the gateway cannot answer it (an older
   * one): the activity summary folds out its count grid and the presence row shows its elapsed time on tap, as before.
   */
  onOpenToolHistory?: ((request: ToolHistoryRequest) => void) | undefined;
  presence?: RoomViewModel["presence"];
  slots?: RoomRowSlots | undefined;
}

/**
 * Draws again only when one of its props changes. Typing in the composer, the
 * room list changing, and the clock of a room that is not live leave it alone.
 */
export const MessageList = memo(function MessageList(props: MessageListProps): JSX.Element {
  if (props.main) return <MainRows {...props} main={props.main} />;
  if (!props.session) return <div class="msgs" />;
  return <SessionRows {...props} session={props.session} />;
});

/** What every row of one room shares; built once per room, so it never makes a row draw again. */
interface RowEnvironment {
  sessionId: string;
  actions: RoomActions;
  send: (command: RemoteCommand) => Promise<boolean>;
  /** Opens one message as a report; stable, it reads the Pickle's name when called. */
  openReport: (message: PickySessionMessage) => void;
  onReuseText?: ((text: string) => void) | undefined;
  onReply?: ((reply: PickyReplyReference) => void) | undefined;
  /** Opens one activity block's tool history; the range comes from the messages the room draws. */
  openActivity?: ((messageId: string, label: string) => void) | undefined;
  slots?: RoomRowSlots | undefined;
}

function SessionRows({
  sessionId,
  session,
  actions,
  send,
  onEdit,
  onRestore,
  now,
  cronRuns,
  onReuseText,
  onReply,
  autoRetry,
  streaming,
  readAnchorId,
  pendingSends,
  onOpenToolHistory,
  presence: heldPresence,
  slots,
}: MessageListProps & { session: PickyAgentSession }): JSX.Element {
  const language = locale();
  // The store keeps `session.messages` as the same list until a message changes (store.ts `materializeSharing`).
  const messages = useMemo(() => mergeTurnActivitySnapshots(session.messages ?? []), [session.messages]);
  const [report, setReport] = useState<ReportDocument | null>(null);
  const pickleTitle = useRef(session.title);
  pickleTitle.current = session.title;
  const openReport = useCallback((message: PickySessionMessage) => {
    if (actions.openReport) return actions.openReport(message);
    const markdown = openAsReportMarkdown(message);
    if (markdown !== null) setReport({ title: reportTitle(message, pickleTitle.current), markdown });
  }, [actions]);
  // One range per turn: the row's duration and the calls its tap opens (PickyToolHistoryScopePolicy.activityTurns).
  const activityRanges = useMemo(() => activityTurnRanges(messages), [messages]);
  const latestRanges = useRef(activityRanges);
  latestRanges.current = activityRanges;
  const openActivity = useMemo(
    () =>
      onOpenToolHistory
        ? (messageId: string, label: string) => onOpenToolHistory({ kind: "activity", range: latestRanges.current.get(messageId) ?? {}, label })
        : undefined,
    [onOpenToolHistory],
  );
  const env = useMemo<RowEnvironment>(
    () => ({ sessionId, actions, send, openReport, onReuseText, onReply, openActivity, slots }),
    [sessionId, actions, send, openReport, onReuseText, onReply, openActivity, slots],
  );
  /** What waits offers its own links instead of a reply or a second try. */
  const waitingEnv = useMemo<RowEnvironment>(() => ({ ...env, onReuseText: undefined, onReply: undefined }), [env]);
  const pending = session.pendingExtensionUiRequest;
  const history = useHistoryWindow(sessionId, messages, pending, readAnchorId);
  // Only the newest error of a failed Pickle offers recovery; the rest are history.
  const recoverableId = recoverableErrorId(messages, session.status);
  const firstAt = parseTimestamp(messages[history.start]?.createdAt);
  const lastAt = parseTimestamp(messages[messages.length - 1]?.createdAt);
  // A conversation that stays within one day needs no divider above its first message.
  const leadingDivider = firstAt === null || lastAt === null || showsLeadingDivider(firstAt, lastAt, history.showsTopMarker);
  let previousDay: number | null = null;
  const rows: JSX.Element[] = [];

  if (history.hiddenTurns > 0) {
    rows.push(
      <button key="history-top" class="history-pill is-action" type="button" title={t("hud.conversation.loadMoreTurns.help")} onClick={history.loadEarlier}>
        <ClockArrowCirclepath />
        <span>{t("hud.conversation.loadMoreTurns", Math.min(LOAD_MORE_TURN_STEP, history.hiddenTurns), history.hiddenTurns)}</span>
      </button>,
    );
  } else if (history.showsTopMarker) {
    rows.push(
      <div key="history-top" class="history-pill">
        <Flag />
        <span>{t("hud.conversation.historyStart")}</span>
      </div>,
    );
  }

  for (let index = history.start; index < messages.length; index += 1) {
    const message = messages[index];
    const at = parseTimestamp(message.createdAt);
    if (at !== null) {
      // On a desktop a turn that runs past midnight stays whole (PickyConversationListView.dateDividerTitle).
      const mayDivide = previousDay === null ? leadingDivider : !slots || isTurnBoundary(message);
      if (mayDivide && crossesDay(previousDay, at)) rows.push(<DateDivider key={`day-${message.id}`} title={dateDividerTitle(at, now, language)} />);
      previousDay = at;
    }
    const kind = bubbleKind(message);
    if (kind === "hidden") continue;
    if (message.id === readAnchorId) rows.push(<div key="read-anchor" class="read-anchor" data-read-anchor="" aria-hidden="true" />);
    const activityLabel = kind === "activitySummary" ? activitySummaryLabel(activityRanges.get(message.id)) : undefined;
    const row = (
      <MessageRow
        key={message.id}
        message={message}
        kind={kind}
        time={at === null ? null : timeOfDay(at, language)}
        activityLabel={activityLabel}
        activityRange={slots && activityRanges.get(message.id)}
        // Only the rows that read these get them, so a new question or request redraws only those rows.
        pendingRequest={kind === "question" ? pending : undefined}
        recoverable={kind === "error" ? message.id === recoverableId : undefined}
        lastRequest={kind === "error" && message.id === recoverableId ? session.lastRequest : undefined}
        env={env}
      />
    );
    rows.push(slots ? <div key={message.id} class="msg" role="group" data-message-id={message.id}>{row}</div> : row);
  }

  // Steers and follow-ups offer what the HUD offers for each. A steer is already
  // taken at the next tool boundary, so it has no "send now" (the daemon's
  // send-now only promotes follow-ups); "edit" withdraws it and puts the text
  // back in the composer (PickyPendingSteerBubbleView). Follow-ups are edited in
  // place and can be sent now (PickyScheduledMessagesBarView).
  for (const item of session.queuedSteers ?? []) {
    const text = queueItemText(item);
    const itemId = item.id;
    // Screen context cannot go back into the composer, so such a steer can only be cancelled.
    const restorable = (item.attachedImagesCount ?? 0) === 0;
    rows.push(
      <PendingQueueRow
        key={`queued-steer-${itemId ?? text}`}
        text={text}
        onEdit={
          itemId && restorable
            ? async () => {
                // Removed first, so a steer the Pickle already took never comes back as a draft.
                const ok = await send({ type: "session.queue.remove", sessionId, itemId });
                if (ok) onRestore(item);
                return ok;
              }
            : undefined
        }
        onRemove={() => (itemId ? send({ type: "session.queue.remove", sessionId, itemId }) : undefined)}
        // One stray tap must not lose the message (PickyPendingSteerBubbleView).
        confirmRemove
        body={slots && <UserMessage message={{ id: `queued-steer-${itemId}`, kind: "user_text", createdAt: item.enqueuedAt, text }} time={timeOfDay(Date.parse(item.enqueuedAt), language)} env={waitingEnv} />}
      />,
    );
  }
  // What a stop held (HeldInputCoordinator): nothing sends them until the user picks one. The queue commands address them by id,
  // so sending, editing, and deleting work as for a queued follow-up; a send keeps the message's screen images.
  for (const held of (!slots?.hidesWaiting && session.heldInputs) || []) {
    const images = held.attachedImagesCount ?? 0;
    const note = images > 0
      ? `${t("hud.scheduled.group.held")} · ${images === 1 ? t("hud.scheduled.row.images.one", images) : t("hud.scheduled.row.images.other", images)}`
      : t("hud.scheduled.group.held");
    rows.push(
      <ScheduledRow
        key={`held-${held.id}`}
        text={held.text}
        when={note}
        onEdit={() => onEdit({ kind: "queue", itemId: held.id, text: held.text })}
        onCancel={() => void send({ type: "session.queue.remove", sessionId, itemId: held.id })}
        onSendNow={() => void send({ type: "session.queue.sendNow", sessionId, itemId: held.id })}
      />,
    );
  }
  for (const item of (!slots?.hidesWaiting && session.queuedFollowUps) || []) {
    const text = queueItemText(item);
    const itemId = item.id;
    rows.push(
      <PendingQueueRow
        key={`queued-followup-${itemId ?? text}`}
        text={text}
        onEdit={itemId ? () => onEdit({ kind: "queue", itemId, text }) : undefined}
        onRemove={() => (itemId ? send({ type: "session.queue.remove", sessionId, itemId }) : undefined)}
        onSendNow={itemId ? () => void send({ type: "session.queue.sendNow", sessionId, itemId }) : undefined}
      />,
    );
  }

  for (const sent of pendingSends ?? []) rows.push(<PendingSendRow key={sent.id} sent={sent} />);

  // Timed messages and Cron runs share one time-ordered run, as on the Mac's
  // scheduled line: both are input that reaches this Pickle at a set time.
  const timed: Array<{ at: number; row: JSX.Element }> = [];
  const whenText = (at: number) => `${relativeTitle(now, at)} · ${absoluteDetail(at, now, language)}`;
  for (const scheduled of (!slots?.hidesWaiting && session.scheduledMessages) || []) {
    const dueAt = parseTimestamp(scheduled.dueAt);
    timed.push({
      at: dueAt ?? Number.POSITIVE_INFINITY,
      row: (
        <ScheduledRow
          key={`scheduled-${scheduled.id}`}
          text={scheduled.text}
          when={dueAt === null ? "" : whenText(dueAt)}
          onEdit={() => onEdit({ kind: "scheduled", scheduledId: scheduled.id, text: scheduled.text })}
          onCancel={() => void send({ type: "session.scheduled.cancel", sessionId, scheduledId: scheduled.id })}
          onSendNow={() => void send({ type: "session.scheduled.sendNow", sessionId, scheduledId: scheduled.id })}
        />
      ),
    });
  }
  for (const run of upcomingCronRuns(cronRuns, now)) {
    timed.push({
      at: run.at,
      row: <CronRunRow key={`cron-${run.id}`} name={run.name} when={whenText(run.at)} rule={cronRuleText(run)} />,
    });
  }
  // Stable sort keeps the daemon's message order within the same instant.
  for (const entry of timed.sort((left, right) => left.at - right.at)) rows.push(entry.row);

  const presence = heldPresence ? heldPresence(now) : derivePresence(session, now, autoRetry, streaming);
  if (presence) {
    rows.push(<PresenceRow key="presence" presence={presence} now={now} onOpen={onOpenToolHistory && (slots || presence.phase !== "waitingForInput") ? () => onOpenToolHistory({ kind: "currentTurn" }) : undefined} />);
  }

  return (
    <div class="msgs">
      {rows}
      {report ? (
        <ReportSheet
          onLoadFailed={() => setReport(null)}
          report={report}
          onDismiss={() => setReport(null)}
          onOpenExternal={actions.openExternal}
          onOpenFile={actions.openFile}
        />
      ) : null}
    </div>
  );
}

/** Failures a connected account ends, besides the first (PickyMessagePresentationCopy.swift, `isFixedByConnectingAnAccount`). */
const ACCOUNT_CODES: ReadonlySet<string | undefined> = new Set(["googleAiUltraSignInRequired", "googleAiUltraNotEligible"]);

interface MessageRowProps {
  message: PickySessionMessage;
  kind: Exclude<BubbleKind, "hidden">;
  /** Send time beside the bubble. */
  time: string | null;
  /** "19분 동안 완료": activity summaries only. */
  activityLabel?: string;
  activityRange?: ToolHistoryRange | undefined;
  pendingRequest?: PickyExtensionUiRequest;
  /** An error row: it is the newest error of a failed Pickle, so it may offer recovery. */
  recoverable?: boolean | undefined;
  lastRequest?: PickyAgentSession["lastRequest"];
  env: RowEnvironment;
}

/**
 * One journal message as its bubble. Memoized on the message object, which the
 * projection keeps as long as the message is unchanged, so a streaming reply
 * redraws its own row and the other rows stay as they are.
 */
export const MessageRow = memo(function MessageRow({
  message,
  kind,
  time,
  activityLabel,
  activityRange,
  pendingRequest,
  recoverable,
  lastRequest,
  env,
}: MessageRowProps): JSX.Element | null {
  const { sessionId, actions, send } = env;
  const links = { onOpenExternal: actions.openExternal, onOpenFile: actions.openFile };
  const report = () => env.openReport(message);
  const { slots } = env;
  const aside = (onReply?: () => void) => slots && <slots.Aside message={message} side="agent" time={time} onReply={onReply} onOpenAsReport={report} />;
  switch (kind) {
    case "userText":
      return <UserMessage message={message} time={time} env={env} />;
    case "agentText": {
      const text = messageBodyText(message);
      const onReply = replyAction(env.onReply, "assistant", text);
      return <AgentBubble text={text} time={time} onOpenAsReport={offersReport(message) ? report : undefined} onReply={onReply} {...links} aside={aside(onReply)} />;
    }
    case "question": {
      const copy = message.question;
      if (!copy) return null;
      const { request, active } = resolveQuestionRequest(copy, pendingRequest, message.cancelledAt);
      const onAnswer = (value: unknown) => send({ type: "session.answer", sessionId, requestId: request.id, value });
      const desktop = isVaultUseApproval(request) ? desktopApproval.value : undefined;
      const note = active && slots ? (action?: string, hasOwnDeadline?: boolean) => <slots.QuestionNote request={request} action={action} hasOwnDeadline={hasOwnDeadline} /> : undefined;
      if (desktop && active) return <desktop.Card key={request.id} request={request} onAnswer={onAnswer} note={note} {...links} />;
      return (
        <QuestionBubble
          key={request.id}
          // The Gmail confirmations read in the catalog's words; answers keep the daemon's values. An open Vault approval
          // leaves out "Always allow" unless the Mac lets the phone choose it; an answered one still shows what was chosen.
          request={active ? withoutMacOnlyChoices(localizedForDisplay(request), vaultAlwaysOffered.value) : (desktop?.answered ?? localizedForDisplay)(request)}
          active={active}
          {...(message.answerRows ? { answerRows: message.answerRows } : {})}
          {...(message.answerValues ? { answerValues: message.answerValues } : {})}
          cancelled={message.cancelledAt !== undefined}
          note={note}
          onAnswer={onAnswer}
          {...links}
        />
      );
    }
    case "questionFallback":
      return <AgentBubble text={message.text ?? t("hud.question.empty")} time={time} copyable={message.text !== undefined} {...links} aside={aside()} />;
    case "error":
      return (
        <ErrorBubble
          message={message}
          recovery={recoverable ? errorRecovery(message, lastRequest, t(CONTINUE_PROMPT_KEY)) : null}
          onConnectAccount={actions.connectAccount}
          accountIcon={slots?.accountIcon}
          connectAccountOnMac={recoverable === true && (message.presentation?.code === "providerAuthRequired" || (slots !== undefined && ACCOUNT_CODES.has(message.presentation?.code)))}
          onRecover={(choice: ErrorRecovery) => {
            void send({ type: "session.send", sessionId, text: choice.text, kind: "steer" });
          }}
        />
      );
    case "activitySummary":
      if (slots) return <slots.Activity message={message} label={activityLabel!} range={activityRange ?? {}} />;
      return (
        <ActivitySummary
          label={activityLabel ?? t("hud.activity.summary.completed")}
          counts={visibleActivityCounts(message.activitySnapshot)}
          onOpen={env.openActivity ? () => env.openActivity?.(message.id, activityLabel ?? t("hud.activity.summary.completed")) : undefined}
        />
      );
    case "toolImage": {
      const toolImage = message.toolImage;
      if (!toolImage) return null;
      if (slots) return <slots.ToolImage toolImage={toolImage} />;
      return <ToolImageBubble toolImage={toolImage} src={actions.fileUrl(toolImage.path)} onOpen={() => actions.openFile(toolImage.path)} />;
    }
    case "compactCompletion":
      return <CompactCompletionRow message={message} onOpenAsReport={offersReport(message) ? report : undefined} />;
    case "compactFailure":
      return <CompactFailureBubble message={message} />;
    case "notify":
      return <NotifyBubble message={message} {...links} />;
    case "extensionCustomMessage": {
      const presentation = extensionCustomMessagePresentation(message);
      return presentation ? <ExtensionCustomMessageBubble presentation={presentation} onOpenAsReport={offersReport(message) ? report : undefined} aside={aside()} /> : null;
    }
    case "systemText": {
      // The HUD draws a plain system line through the agent bubble surface.
      // A date divider would not: its label is `white-space: nowrap`.
      const text = messageBodyText(message);
      return text.trim().length > 0 ? <AgentBubble text={text} time={time} onOpenAsReport={offersReport(message) ? report : undefined} {...links} aside={aside()} /> : null;
    }
  }
});

interface UserMessageProps {
  message: PickySessionMessage;
  time: string | null;
  env: RowEnvironment;
}

/**
 * A user message: the bubble with its command or skill chip and its origin, then what hangs
 * under it (screenshots, the inbox item or meeting it was about, pasted `picky://` links). A
 * pull request hand-off draws its one-line reference instead of the model's instruction.
 */
function UserMessage({ message, time, env }: UserMessageProps): JSX.Element {
  const { actions, slots } = env;
  const content = userBubbleContent(message);
  const { actionText } = content;
  const github = message.githubActivity;
  // A desktop quotes what the bubble shows, without the links that are lines of their own.
  const quoted = slots && content.references.length > 0 ? content.expanded : actionText;
  const onReply = quoted !== null ? replyAction(env.onReply, "user", quoted) : undefined;
  const report = () => env.openReport(message);
  return (
    <>
      {message.replyTo && !github ? <ReplyQuoteLine reply={message.replyTo} /> : null}
      {github ? (
        <GithubActivityLine reference={github} onOpenExternal={actions.openExternal} />
      ) : content.onlyReferences ? null : (
        <UserBubble
          folded={content.folded}
          expanded={content.expanded}
          foldable={content.foldable || slots?.cutsCode(content.expanded) === true}
          headerKind={content.headerKind}
          headerTitle={content.headerTitle}
          fromMainAgent={content.fromMainAgent}
          fromPiExtension={content.fromPiExtension}
          time={time}
          actionText={actionText}
          onReuseText={env.onReuseText && actionText !== null ? () => env.onReuseText?.(actionText) : undefined}
          onReply={onReply}
          onOpenAsReport={offersReport(message) ? report : undefined}
          aside={slots && <slots.Aside message={message} side="user" time={time} onReply={onReply} onOpenAsReport={report} />}
          onOpenExternal={actions.openExternal}
          onOpenFile={actions.openFile}
        />
      )}
      {message.screenContext ? slots ? <slots.ScreenContext message={message} screenContext={message.screenContext} /> : (
        <ScreenContextThumbnails screenContext={message.screenContext} fileUrl={actions.fileUrl} onOpen={actions.openFile} />
      ) : null}
      {slots ? (
        <slots.References message={message} links={github ? [] : content.references} grouped={content.onlyReferences} />
      ) : (
        <>
          {message.inboxItem ? <MessageReferenceLine kind="inbox" reference={message.inboxItem} /> : null}
          {github ? null : <MessageReferenceLinks links={content.references} grouped={content.onlyReferences} />}
        </>
      )}
    </>
  );
}

interface HistoryWindow {
  /** Index of the first message drawn. */
  start: number;
  hiddenTurns: number;
  showsTopMarker: boolean;
  loadEarlier: (event: MouseEvent) => void;
}

/**
 * The room's history window (policy/history-window.ts): the newest turns, pinned
 * while the room stays open, plus a question still waiting wherever it was asked.
 * "Show earlier turns" keeps the rows on screen where they were.
 */
function useHistoryWindow(
  sessionId: string,
  messages: readonly PickySessionMessage[],
  pending: PickyExtensionUiRequest | undefined,
  readAnchorId: string | undefined,
): HistoryWindow {
  const anchor = useRef<{ sessionId: string; id: string | null } | null>(null);
  const keepScroll = useRef<HeldPlace | null>(null);
  const letGo = useRef<(() => void) | undefined>(undefined);
  const [, redraw] = useState(0);
  if (anchor.current?.sessionId !== sessionId) anchor.current = { sessionId, id: null };
  const held = anchor.current.id;
  const pendingId = pending?.id;

  const drawn = useMemo(() => {
    let id = pinnedAnchorId(messages, held);
    if (pendingId !== undefined) {
      const asked = messages.findIndex(
        (message) => message.kind === "agent_question" && message.question?.id === pendingId && message.cancelledAt === undefined,
      );
      id = anchorIdIncluding(messages, id, asked);
    }
    // The message the room opened on, however far back reading stopped.
    if (readAnchorId !== undefined) id = anchorIdIncluding(messages, id, messages.findIndex((message) => message.id === readAnchorId));
    const start = visibleStartIndex(messages, id) ?? 0;
    const hiddenTurns = hiddenTurnCount(messages, id);
    return { id, start, hiddenTurns, showsTopMarker: showsTopMarker(hiddenTurns, messages.slice(start)) };
  }, [messages, held, pendingId, readAnchorId]);
  // Pinning is what keeps a new turn from trimming the top while the room is open.
  anchor.current.id = drawn.id;

  useLayoutEffect(() => {
    const keep = keepScroll.current;
    if (!keep) return;
    keepScroll.current = null;
    letGo.current?.();
    letGo.current = holdPlace(keep);
  });
  useEffect(() => () => letGo.current?.(), [sessionId]);

  return {
    start: drawn.start,
    hiddenTurns: drawn.hiddenTurns,
    showsTopMarker: drawn.showsTopMarker,
    loadEarlier: (event: MouseEvent) => {
      const pill = event.currentTarget as Element;
      const node = pill.closest(".room-scroll");
      const row = node && [...node.querySelectorAll(".msgs > :not(.date-divider)")].find((other) => other !== pill && boxOf(other).bottom > node.getBoundingClientRect().top);
      if (row) keepScroll.current = { node, row, top: boxOf(row).top };
      anchor.current = { sessionId, id: anchorIdAfterLoadingMore(messages, drawn.id) };
      redraw((count) => count + 1);
    },
  };
}

interface HeldPlace {
  node: Element;
  /** A row the reader had on screen, and where. */
  row: Element;
  top: number;
}

/** A row may be a box around others that has no size of its own. */
const boxOf = (row: Element): DOMRect => (row.firstElementChild ?? row).getBoundingClientRect();

/**
 * Keeps a row where the reader had it while what came in above it finds its height: a wide table measures itself after it was drawn. The
 * observer runs before the frame is painted, so nothing moves on screen. Ends when the reader or anything else scrolls.
 */
function holdPlace({ node, row, top }: HeldPlace): () => void {
  let at = 0;
  const keep = (): void => {
    if (!row.isConnected) return end();
    node.scrollTop += boxOf(row).top - top;
    at = node.scrollTop;
  };
  const moved = (): void => {
    if (Math.abs(node.scrollTop - at) > 1) end();
  };
  const observer = new ResizeObserver(keep);
  const end = (): void => {
    observer.disconnect();
    node.removeEventListener("scroll", moved);
  };
  keep();
  // The table's second drawing is next in line: with it done, nothing ever sees the row in another place.
  queueMicrotask(keep);
  observer.observe(node.firstElementChild!);
  node.addEventListener("scroll", moved);
  return end;
}

/**
 * The main room has no journal projection: the gateway keeps a short transcript
 * and one activity line, which is what the HUD's main card shows too.
 */
function MainRows({ main, send, actions, now, onReuseText, onReply, pendingSends }: MessageListProps & { main: RemoteMainState }): JSX.Element {
  const language = locale();
  let previousDay: number | null = null;
  const rows: JSX.Element[] = [];
  // Tasks and questions sit in the turn they started in (policy/main-tasks.ts).
  for (const entry of mainTimeline(main)) {
    if (entry.kind !== "message") {
      rows.push(<MainBlock key={entry.key} block={entry} send={send} actions={actions} />);
      continue;
    }
    const message = entry.message;
    const at = parseTimestamp(message.createdAt);
    if (at !== null && crossesDay(previousDay, at)) {
      rows.push(<DateDivider key={`day-${message.id}`} title={dateDividerTitle(at, now, language)} />);
      previousDay = at;
    }
    const time = at === null ? null : timeOfDay(at, language);
    const image = message.image;
    if (image) {
      rows.push(
        <ToolImageBubble
          key={message.id}
          toolImage={{ toolName: image.toolName, path: image.path, ...(image.mimeType ? { mimeType: image.mimeType } : {}) }}
          src={actions.fileUrl(image.path)}
          onOpen={() => actions.openFile(image.path)}
        />,
      );
      continue;
    }
    if (message.role === "user" && message.replyTo) rows.push(<ReplyQuoteLine key={`${message.id}-reply`} reply={message.replyTo} />);
    rows.push(
      message.role === "user" ? (
        <UserBubble
          key={message.id}
          {...plainUserBody(message.text)}
          time={time}
          actionText={message.text.trim().length > 0 ? message.text : null}
          onReuseText={onReuseText && message.text.trim().length > 0 ? () => onReuseText(message.text) : undefined}
          onReply={replyAction(onReply, "user", message.text)}
          onOpenExternal={actions.openExternal}
          onOpenFile={actions.openFile}
        />
      ) : (
        <AgentBubble
          key={message.id}
          text={message.text}
          time={time}
          onReply={replyAction(onReply, "assistant", message.text)}
          onOpenExternal={actions.openExternal}
          onOpenFile={actions.openFile}
        />
      ),
    );
    if (message.role === "user" && message.screenContext) {
      rows.push(
        <ScreenContextThumbnails
          key={`${message.id}-screen`}
          screenContext={message.screenContext}
          fileUrl={actions.fileUrl}
          onOpen={actions.openFile}
        />,
      );
    }
    if (message.role === "user" && message.inboxItem) {
      rows.push(<MessageReferenceLine key={`${message.id}-inbox`} kind="inbox" reference={message.inboxItem} />);
    }
    if (message.role === "user" && message.meeting) {
      rows.push(<MessageReferenceLine key={`${message.id}-meeting`} kind="meeting" reference={message.meeting} />);
    }
  }

  for (const sent of pendingSends ?? []) rows.push(<PendingSendRow key={sent.id} sent={sent} />);

  const request = mainQuestionForm(main);
  if (request) {
    rows.push(
      <QuestionBubble
        key={`question-${request.id}`}
        // Picky's own confirmations read in the catalog's words, as in a Pickle's room.
        request={withoutMacOnlyChoices(localizedForDisplay(request), vaultAlwaysOffered.value)}
        active
        onAnswer={(value) => send({ type: "main.answer", requestId: request.id, value })}
        onOpenExternal={actions.openExternal}
        onOpenFile={actions.openFile}
      />,
    );
  }

  if (main.activity || main.busy) rows.push(<MainActivityRow key="main-activity" activity={main.activity} busy={main.busy} now={now} />);

  return <div class="msgs">{rows}</div>;
}

/**
 * A send on its way: the user bubble dimmed with the "sending" clock, as the HUD draws its optimistic message, and the
 * images that went with it from the phone's own copies (the Mac has the uploads; nothing is fetched back).
 */
function PendingSendRow({ sent }: { sent: PendingSend }): JSX.Element {
  const images = sent.images.filter((image) => image.previewUrl !== undefined);
  // A PDF or a text file has no picture on the phone: its name stands for it until the Mac's message, with its path, arrives.
  const body = [sent.text, ...sent.images.filter((image) => image.previewUrl === undefined).map((file) => file.name)].filter((line) => line.length > 0).join("\n");
  return (
    <div class="steer pending-send">
      {body.length > 0 ? <UserBubble {...plainUserBody(body)} time={null} pending actionText={null} /> : null}
      {images.length > 0 ? (
        <div class="row row--user screen-context pending-send-images">
          <div class="screen-context-body">
            <div class="screen-context-thumbs">
              {images.map((image) => (
                <div class="screen-context-cell" key={image.previewUrl}>
                  <span class={`screen-context-thumb${images.length > 1 ? " is-multi" : ""}`}>
                    <img src={image.previewUrl} alt={image.name} decoding="async" />
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}
      {body.length === 0 ? <span class="sr-only">{t("common.sending")}</span> : null}
    </div>
  );
}

function mainActivityDots(): JSX.Element {
  return (
    <div class="main-activity">
      <span class="presence-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
    </div>
  );
}

/**
 * What the main agent is doing (`MainActivityRow.tsx`). Its wording, marks, and policy load on first use so the first
 * load keeps its budget (web/phone/build.mjs); until then, and when the code does not arrive (offline before it was cached, a
 * page older than the gateway's build), the row shows the dots alone, so a working agent never looks idle.
 */
const MainActivityRow = lazyComponent<ComponentProps<typeof MainActivityRowType>>(
  () => import("./MainActivityRow").then((module) => module.MainActivityRow),
  { loading: mainActivityDots, failed: mainActivityDots },
);

/** Re-exported so the room view can render a bare markdown block (empty states). */
export { Markdown };

/** The bubble's Reply action, when the room offers replies and the message has words to quote. */
function replyAction(onReply: ((reply: PickyReplyReference) => void) | undefined, role: PickyReplyReference["role"], text: string): (() => void) | undefined {
  if (!onReply || text.trim().length === 0) return undefined;
  return () => {
    const reply = replyReference(role, text);
    if (reply) onReply(reply);
  };
}
