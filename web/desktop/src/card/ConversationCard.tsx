/**
 * The open Pickle's card: the shared conversation room in the Mac card's box (Picky/HUD/Conversation/
 * PickyConversationCardView.swift). It is keyed by session, so nothing of one Pickle shows in another.
 */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { computed, signal, type ReadonlySignal } from "@preact/signals";
import { t } from "@ui/i18n";
import { Icon } from "@ui/icon/Icon";
import { Xmark } from "@ui/room/icons";
import { MarkdownPartsContext, markdownRendererState } from "@ui/room/markdown/Markdown";
import { compactionState } from "@ui/room/policy/compaction";
import { draftRestoringQueuedInputs, submitStatus } from "@ui/room/policy/composer";
import type { RoomHandle, RoomSlots } from "@ui/room/contract";
import { RoomView } from "@ui/room/RoomView";
import type { PickyArtifact, PickySessionMessage } from "@src/protocol";
import type { PanelActions } from "@ui/hud-panels/components/parts";
import type { ReportPreferences } from "@ui/hud-panels/components/ReportViewer";
import { openablePath, type PathPlace } from "@ui/hud-panels/model/paths";
import { documentId, openPage, openReportHelp, sidePanelFrame, type PanelPage, type ReportDocument } from "@ui/hud-panels/model/report";
import { toolEntry } from "@ui/hud-panels/model/tool-history";
import { currentTurnRange, type ToolHistoryRange } from "@ui/room/policy/tool-history-scope";
import type { CommandFailure, ConnectionState, DockRow, GithubSession, GithubState, PickleFolders } from "../../../client-core/src/page/protocol";
import type { Rect, Size } from "../dock/layout";
import { topicSignal } from "../page/source";
import { sessionFeed } from "./session-feed";
import { Menu, type MenuItem } from "../hud/Popups";
import { shortcutText } from "../hud/shortcuts";
import { HUD, hudTokens, type DockSide } from "../tokens";
import { cardActions, type CardHost } from "./actions";
import { ArmedNotice, InputNeeded, MissingFolderNotice, PromptCacheNotice } from "./AboveComposer";
import { CompactingOverlay } from "./CompactingOverlay";
import { ContextLine } from "./ContextLine";
import { cardFiles } from "./files";
import { usePullRequest } from "./github/pull-request";
import { followTo, JumpButton, newestReplyId } from "./JumpButton";
import { trayArtifacts } from "./links";
import { messageMenu, pictureMenu, type BubbleMenuActions } from "./BubbleMenu";
import { timingPlugin } from "./composer/plugin";
import { MatchedWord, ReferenceChips, sendHelp } from "./composer/parts";
import { sendTimingOf } from "./composer/SendTiming";
import { settingsParts } from "./composer/Settings";
import { chipLink, referenceTitles } from "./references";
import { activityOf } from "./rows/Activity";
import { asideOf, hasLongCode } from "./rows/Aside";
import type { RowContext } from "./rows/context";
import { markdownParts } from "./rows/Markdown";
import { QuestionNote } from "./rows/QuestionNote";
import { screenContextOf, toolImageOf } from "./rows/Pictures";
import { referencesOf } from "./rows/References";
import { startSelection } from "./rows/selection";
import { animateClosing, animateUnfolding } from "./rows/unfold";
import { cronRunsOf, panelMaxHeight, scheduledGroups, type ScheduledGroup, type ScheduledRow } from "./scheduled";
import { ScheduledMessages } from "./ScheduledMessages";
import { sendDesk, waitsForReply } from "./send-desk";
import { visibleQueue } from "./queue";
import { planFold } from "./disclosure";
import { rejoinedDraft, rejoinedFiles, sendFailureText } from "./send-failure";
import { messageReport, SidePanelHost } from "./SidePanelHost";
import { allTools, olderTools } from "./tools";
import { StatusBadge } from "./StatusBadge";
import type { ToolList } from "./queries";
import { questionKey } from "./question-keys";
import { TitleEditor, type TitleEditorProps } from "./TitleEditor";
import { roomViewModel } from "./view-model";

/** What the page's keys do inside the card. */
export interface CardControls {
  focusComposer(): void;
  /** The completion notification of this Pickle. */
  toggleNotify(): void;
  /** Moves the queued messages into the composer; false when there is nothing to move. */
  restoreQueue(): boolean;
  /** False when nothing is open beside the card. */
  closePanel(): boolean;
  /** Opens the newest reply as a report, or closes it. */
  toggleReport(): boolean;
}

/** What the page around the card does for it. */
export interface CardDesk {
  area: Size;
  github: GithubState | undefined;
  folders: PickleFolders;
  now: number;
  home: string | undefined;
  preferences: ReportPreferences;
  onPreferences(next: ReportPreferences): void;
  copyText(text: string): void;
  /** `itemId`: what the page opens with, as the shell's hub window takes it. */
  openHub(page: string, itemId?: string): void;
  /** False where there is no shell to open the review window. */
  openReview(sessionId: string, show?: "uncommitted" | "branch"): Promise<boolean>;
  openHistory(sessionId: string, range: ToolHistoryRange): void;
  openReport(document: ReportDocument, noRoom?: boolean): void;
  revealReport(document: ReportDocument): void;
  /** Writes the Markdown copy of a report that opens; nothing waits for it. */
  keepReport(document: ReportDocument): void;
  onUnopened(path: string, failure: CommandFailure): void;
  onUnlinked(sessionId: string, repo: string, number: number): void;
  failed(title: string, reason: string): void;
  /** The one toast of an action of the card that did not happen. */
  actionFailed: CardHost["failed"];
}

export interface CardProps {
  host: Omit<CardHost, "sessionId" | "cwd" | "draft" | "editToken" | "tools" | "rewound" | "files" | "onUnopened" | "onFolderMissing" | "attachments" | "onSent" | "openRewind" | "openReport" | "openToolHistory" | "connectAccount" | "sends" | "waits" | "canRewind" | "failed">;
  desk: CardDesk;
  sessionId: string;
  frame: Rect;
  side: DockSide;
  row: DockRow | undefined;
  connection: ConnectionState | undefined;
  linked: ReadonlySignal<boolean>;
  locale: "ko" | "en";
  controls: { current: CardControls | undefined };
  /** This Pickle is the target of the next input. */
  armed: { sticky: boolean } | undefined;
  onArm: (sticky: boolean) => void;
  /** The keys of the header's buttons show, as the dock's numbers do. */
  showsKeys: boolean;
  onRename: (title: string) => void;
  onResize: (size: Size | undefined, ended: boolean) => void;
}

export function ConversationCard({ host, desk, sessionId, frame, side, row, connection, linked, locale, controls, armed, onArm, showsKeys, onRename, onResize }: CardProps): JSX.Element {
  const node = useRef<HTMLDivElement>(null);
  const { feed, draft, files, older, cron } = useMemo(() => ({ cron: topicSignal(host.source, "cronJobs"), feed: sessionFeed(host.source, sessionId), draft: topicSignal(host.source, `draft/${sessionId}`), files: cardFiles(host.source, sessionId), older: olderTools(host.source, sessionId) }), []);
  useEffect(() => () => { feed.dispose(); draft.dispose(); files.dispose(); cron.dispose(); }, []);
  const state = feed.state.value;
  const revision = useRef(0);
  const vm = useMemo(
    () => roomViewModel({ sessionId, state, row, connection, linked: linked.value, locale, untitled: t("pickle.placeholderTitle"), revision: (revision.current += 1) }),
    [state, row, connection, linked.value, locale],
  );
  // A follow-up on a finished Pickle: it runs again before its message is here, and the turn before it gets no working line back.
  const finishedAt = useRef<string | undefined>(undefined);
  const lastAsked = vm.session?.messages?.filter(({ kind }) => kind === "user_text" || kind === "command_receipt").at(-1)?.id;
  if (vm.session && !["running", "queued", "waiting_for_input"].includes(vm.session.status)) finishedAt.current = lastAsked;
  const isBetween = vm.session !== undefined && lastAsked !== undefined && finishedAt.current === lastAsked;
  const cwd = useRef<string | undefined>(undefined);
  cwd.current = vm.session?.cwd ?? row?.cwd;
  const tools = (): ToolList => {
    const now = feed.state.peek();
    return (now?.availability === "ready" ? now.session.tools : null) ?? { items: [], older: 0 };
  };
  const sends = useMemo(() => sendDesk(host.source, sessionId), []);
  const latestView = () => { const now = feed.state.peek(); return now?.availability === "ready" ? now.session : undefined; };
  const [isFolderMissing, setFolderMissing] = useState(false);
  const room = useRef<RoomHandle | null>(null);
  /** Pages, meetings and items pasted as links: they go with the next message, each on a line of its own. */
  const [links, setLinks] = useState<readonly string[]>([]);
  const linkedNow = useRef(links);
  linkedNow.current = links;
  const changeLinks = (next: readonly string[]): void => { setLinks(next); actions.keepAttachments(next); };
  const onDesk = useRef(desk);
  onDesk.current = desk;
  const actions = useMemo(() => cardActions({
    ...host, sessionId, tools, cwd: () => cwd.current, draft: () => draft.value.peek(), editToken: feed.editToken, files,
    rewound: () => { const now = feed.state.peek(); return now?.availability === "ready" ? now.session.rewindUndo?.removedMessageCount : undefined; },
    onUnopened: (path, failure) => onDesk.current.onUnopened(openablePath(path, { home: onDesk.current.home, cwd: cwd.current }) ?? path, failure), onFolderMissing: () => setFolderMissing(true),
    openReport: (message) => onCard.current.openReport(message), openToolHistory: () => onCard.current.openWork(), connectAccount: () => host.openExternal("picky://settings/accounts"), openRewind: () => room.current?.openRewind(),
    attachments: () => linkedNow.current, onSent: () => changeLinks([]),
    sends, canRewind: () => latestView()?.meta.piSessionFilePath !== undefined, failed: (action, failure) => onDesk.current.actionFailed(action, failure),
    waits: (kind) => { const now = latestView(); return now !== undefined && waitsForReply(kind, submitStatus(now.meta.status, now.meta.agentCycle?.phase), (now.messages?.items.length ?? 0) > 0); },
  }), []);
  useEffect(() => () => actions.close(), []);
  // Picky quits, or the window goes: what was typed last does not wait for the pause.
  useEffect(() => { window.addEventListener("pagehide", actions.flushDraft); return () => window.removeEventListener("pagehide", actions.flushDraft); }, []);
  useEffect(() => sends.opened({
    giveBack: ({ text, attachments, replyTo }) => {
      const composer = composerOf(node.current);
      if (!composer || !room.current) return false;
      room.current.setDraft(rejoinedDraft(composer.value, text));
      if (attachments.length > 0) changeLinks(rejoinedFiles(linkedNow.current, attachments));
      if (replyTo && !actions.loadReply?.()) room.current.reply(replyTo);
      return true;
    },
  }), []);
  // The folder is the one at the click: a message is drawn once and may outlive it.
  const inMessages = useMemo(() => markdownParts({
    openAddress: (url) => host.openExternal(url), onUnresolved: (path) => onDesk.current.onUnopened(path, UNRESOLVED),
    openFile: (path) => (path.startsWith("~") || openablePath(path, { cwd: cwd.current }) !== undefined ? actions.openFile(path) : onDesk.current.onUnopened(path, UNRESOLVED)),
  }), []);
  useEffect(() => setFolderMissing(false), [cwd.current]);

  // The room reads the draft once, when it mounts.
  const [mounts, setMounts] = useState(false);
  const known = draft.value.value !== undefined;
  useLayoutEffect(() => { if (known) setMounts(true); }, [known]);

  // A rewind gives its message back to the draft, and another window may write there too. Never under a syllable being composed.
  const isComposing = useRef(false);
  const takeDraft = (): void => {
    const composer = composerOf(node.current);
    const text = composer && !isComposing.current ? actions.draftFromElsewhere(composer.value) : undefined;
    if (composer && text !== undefined) room.current?.setDraft(text);
  };
  const outside = draft.value.value;
  useEffect(() => { if (mounts) takeDraft(); }, [outside, mounts]);
  const kept = outside?.attachments.join("\n");
  useEffect(() => { if (kept !== undefined) setLinks(outside!.attachments); }, [kept]);

  const view = state?.availability === "ready" ? state.session : undefined;
  const messages = vm.session?.messages ?? NO_MESSAGES;
  useEffect(() => { if (vm.session) sends.follow({ messages, queued: [...(vm.session.queuedSteers ?? []), ...(vm.session.queuedFollowUps ?? [])] }); }, [vm.session]);
  const refusal = sends.refusal.value;
  const earlier = older.items.value;
  const newestTools = view?.tools ?? null;
  const calls = useMemo(() => allTools(earlier, newestTools), [earlier, newestTools]);
  const place = useMemo<PathPlace>(() => ({ home: desk.home, cwd: cwd.current }), [desk.home, cwd.current]);

  /* Beside the card */
  const [path, setPath] = useState<readonly PanelPage[]>([]);
  const [call, setCall] = useState<{ id: string; range: ToolHistoryRange } | undefined>(undefined);
  const [listed, setListed] = useState<ReadonlySet<string>>(new Set());
  const beside = sidePanelFrame(frame, { x: 0, y: 0, ...desk.area }, side);
  const isOpenBeside = path.length > 0;
  // A card that grew over the room beside it, or was dragged there.
  useEffect(() => { if (isOpenBeside && !beside) setPath([]); }, [isOpenBeside, beside === undefined]);
  const top = path.at(-1);
  const openCall = (id: string, range: ToolHistoryRange, origin: "panel" | "outside"): void => {
    void older.reach(range, newestTools);
    if (!beside) return desk.openHistory(sessionId, range);
    if (origin === "outside" && top?.kind === "toolCalls" && call?.id === id) return setPath([]);
    const { displayName: backTitle } = toolEntry(calls.find(({ toolCallId }) => toolCallId === id)!, place);
    setCall({ id, range });
    setPath(openPage(path, { kind: "toolCalls", id: documentId.toolCall(sessionId, id), sessionId, backTitle }, origin));
  };
  const openReport = (message: PickySessionMessage | undefined): boolean => {
    const document = message && messageReport(sessionId, message, locale);
    if (!document) return false;
    if (top?.id !== document.id) desk.keepReport(document);
    if (beside) setPath(openPage(path, { kind: "report", id: document.id, sessionId, document }, "outside"));
    else desk.openReport(document, true);
    return true;
  };
  const openWork = (): void => {
    if (beside) setPath(openPage(path, { kind: "workProcess", id: documentId.workProcess(sessionId), sessionId }, "outside"));
    else desk.openHistory(sessionId, currentTurnRange(messages));
  };
  const toggleCalls = (message: PickySessionMessage, range: ToolHistoryRange): void => {
    void older.reach(range, newestTools);
    setListed((held) => { const next = new Set(held); if (!next.delete(message.id)) next.add(message.id); return next; });
  };
  const topReport = top?.kind === "report" ? top.id : undefined;
  const reportOf = topReport === undefined ? undefined : messages.find(({ id }) => documentId.message(sessionId, id) === topReport)?.id;

  const revealFile = (path: string): void => void files.reveal(path).then((result) => { if (!result.ok) desk.onUnopened(path, result.error); });

  /* Inside the room's rows. The parts stay the same for as long as the card is open; what changes is in signals. */
  const onCard = useRef({ openReport: (message: PickySessionMessage): void => void openReport(message), openWork, toggleCalls, openCall, revealFile });
  onCard.current = { openReport: (message) => void openReport(message), openWork, toggleCalls, openCall, revealFile };
  const inRows = useMemo(() => {
    const signals = { reportSide: signal<"left" | "right" | undefined>(undefined), reportId: signal<string | undefined>(undefined), tools: signal(calls), listed: signal(listed), selectedCall: signal<string | undefined>(undefined), place: signal(place), detailsOf: signal<string | undefined>(undefined) };
    const titles = referenceTitles(host.source);
    const context: RowContext = {
      ...signals, titles, toggleCalls: (message, range) => onCard.current.toggleCalls(message, range), openCall: (id, range) => onCard.current.openCall(id, range, "outside"),
      openHistory: (range) => onDesk.current.openHistory(sessionId, range), openLink: (url) => host.openExternal(url),
      picture: files.picture, lookAgain: files.lookAgain, openFile: actions.openFile, revealFile: (path) => onCard.current.revealFile(path),
    };
    return { signals, titles, rows: { Activity: activityOf(context), Aside: asideOf(context), References: referencesOf(context), QuestionNote, ToolImage: toolImageOf(context), ScreenContext: screenContextOf(context), accountIcon: <Icon name="person.crop.circle.badge.plus" size={11} />, offersAccount, cutsCode: hasLongCode, hidesWaiting: true } };
  }, []);
  useEffect(() => () => inRows.titles.dispose(), []);
  useLayoutEffect(() => {
    const { signals } = inRows;
    [signals.reportSide.value, signals.reportId.value, signals.tools.value, signals.listed.value, signals.selectedCall.value, signals.place.value] = [beside?.side, reportOf, calls, listed, top?.kind === "toolCalls" ? call?.id : undefined, place];
  });

  /* The composer's own parts */
  const plugin = useMemo(() => timingPlugin(host.source), []);
  useEffect(() => { plugin.watch(); return () => plugin.dispose(); }, []);
  const isArmed = useMemo(() => signal(armed !== undefined), []);
  isArmed.value = armed !== undefined;
  const parts = useMemo(() => {
    const anchorOf = (selector: string) => () => node.current?.querySelector(selector)?.getBoundingClientRect();
    const latestMeta = () => { const now = feed.state.peek(); return now?.availability === "ready" ? now.session.meta : undefined; };
    return {
      ...settingsParts({ source: host.source, sessionId, meta: latestMeta, anchor: anchorOf(".settings-chip"), hints: { notify: shortcutText("toggleNotify") } }),
      SendTiming: sendTimingOf({ blocked: computed(() => (plugin.isInstalled.value === false ? "plugin" : isArmed.value ? "textOnly" : undefined)), install: plugin, anchor: anchorOf(".send"), hint: "Alt+Enter" }),
    };
  }, []);

  /* The menu of the right button */
  const [menu, setMenu] = useState<{ items: MenuItem[]; at: { x: number; y: number } } | undefined>(undefined);
  const menuFor = (target: Element): MenuItem[] => {
    const id = target.closest<HTMLElement>("[data-message-id]")?.dataset.messageId;
    const message = messages.find((held) => held.id === id);
    if (!message) return [];
    const does: BubbleMenuActions = {
      copyText: desk.copyText, reply: (reply) => room.current?.reply(reply), editInComposer: (text) => { room.current?.setDraft(text); room.current?.focusComposer(); }, openReport: (held) => void openReport(held),
      openFile: actions.openFile, revealFile,
    };
    const shot = target.closest<HTMLElement>(".screen-context-cell")?.dataset.path;
    if (shot !== undefined) return pictureMenu(shot, () => { inRows.signals.detailsOf.value = message.id; }, does);
    if (message.toolImage && target.closest(".tool-image")) return pictureMenu(message.toolImage.path, undefined, does);
    const selected = getSelection();
    return target.closest(".bubble, .xmsg") ? messageMenu(message, selected && selected.rangeCount > 0 && target.closest("[data-message-id]")!.contains(selected.anchorNode) ? selected.toString() : "", does) : [];
  };

  const pull = usePullRequest(host.source, sessionId, desk.github);
  // The Host is asked once per opening whether what it holds is still so.
  const isFollowed = pull !== undefined && pull.summary.state === "open" && !pull.summary.unreadable;
  useEffect(() => { if (isFollowed) void host.source.command("github.refresh", { sessionId }); }, [isFollowed]);
  const openReview = async (show?: "uncommitted" | "branch"): Promise<void> => {
    // Without a window of its own the room's panel shows the changes.
    if (!(await desk.openReview(sessionId, show))) node.current?.querySelector<HTMLElement>(".context-chip, .context-summary, .hdr-work")?.click();
  };
  const panelActions = useMemo<PanelActions>(() => ({
    copyText: (text) => onDesk.current.copyText(text), openUrl: (url) => host.openExternal(url), readImage: files.image,
    openFile: async (path) => (await files.open(path)).ok, revealFile: async (path) => (await files.reveal(path)).ok,
  }), []);
  const hasPlan = (vm.session?.todoState?.tasks.length ?? 0) > 0;
  const waiting = vm.session && !vm.room.archived ? scheduledGroups(vm.session, cronRunsOf(cron.value.value?.snapshot, { id: sessionId, piSessionFilePath: view?.meta.piSessionFilePath }, desk.now), desk.now, locale, sends.waiting.value) : NO_GROUPS;
  const editWaiting = (row: ScheduledRow): void => {
    if (row.kind !== "cron") room.current?.editQueued(row.kind === "timed" ? { kind: "scheduled", scheduledId: row.id, text: row.text } : { kind: "queue", itemId: row.id, text: row.text });
    room.current?.focusComposer();
  };
  const sentCount = messages.filter(({ kind }) => kind === "user_text").length + (vm.session?.queuedFollowUps?.length ?? 0);

  const restoring = useRef(false);
  controls.current = {
    focusComposer: () => composerOf(node.current)?.focus(),
    toggleNotify: () => { if (vm.session) void host.source.command("session.setNotify", { sessionId, channel: "system", enabled: vm.session.notifyMacOSOnCompletion !== true }); },
    restoreQueue: () => {
      const lists = state && "session" in state ? state.session.queue : null;
      const composer = composerOf(node.current);
      if (!lists || !composer || restoring.current) return false;
      const queued = visibleQueue([...lists.steers.items, ...lists.followUps.items], messages);
      // Clearing the queue is final, so nothing moves unless all of it can: no images, nothing shortened, nothing left out.
      const whole = lists.steers.older === 0 && lists.followUps.older === 0 && queued.every((item) => !item.cut && !item.attachedImagesCount);
      if (!whole || draftRestoringQueuedInputs("", queued) === null) return false;
      restoring.current = true;
      void host.source.command("session.queue.clear", { sessionId, kind: "all" }).then((outcome) => {
        restoring.current = false;
        // An unknown outcome counts as cleared: a message twice is better than one lost.
        if (!outcome.ok && !outcome.error.uncertain) return;
        // With what was typed meanwhile.
        const text = draftRestoringQueuedInputs(composer.value, queued)!;
        if (composer.isConnected) return room.current?.setDraft(text), room.current?.focusComposer();
        actions.saveDraft(text);
        actions.flushDraft();
      });
      return true;
    },
    closePanel: () => { if (path.length === 0) return false; setPath([]); return true; },
    toggleReport: () => openReport(latestReply(messages)),
  };
  useEffect(() => () => { controls.current = undefined; }, []);

  const ready = mounts && !vm.loading;
  // A redraw can take the field that had the keyboard away: the next letter still goes to the composer. A click beside it means that.
  useEffect(() => {
    let isLetGo = false;
    const pressed = (): void => { isLetGo = true; };
    const focused = (): void => { isLetGo = false; };
    const typed = (event: KeyboardEvent): void => {
      if (isLetGo || document.activeElement !== document.body || [...event.key].length !== 1 || event.key === " " || event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) return;
      composerOf(node.current)?.focus({ preventScroll: true });
    };
    window.addEventListener("pointerdown", pressed, true);
    window.addEventListener("focusin", focused);
    window.addEventListener("keydown", typed);
    return () => { window.removeEventListener("pointerdown", pressed, true); window.removeEventListener("focusin", focused); window.removeEventListener("keydown", typed); };
  }, []);
  // The composer takes the keyboard once, when the card opened; a later redraw does not take it again.
  useLayoutEffect(() => { if (mounts) composerOf(node.current)?.focus({ preventScroll: true }); }, [mounts]);
  const isPlaced = usePlaced(ready, files.looking.value > 0);
  const settled = useSettled(isPlaced);
  /** The newest reply when the conversation was first shown. */
  const shownReply = useRef<{ id: string | undefined } | undefined>(undefined);
  useEffect(() => { const scroll = node.current?.querySelector(".room-scroll"); if (settled && scroll) shownReply.current ??= { id: newestReplyId(scroll) }; }, [settled]);
  const wanted = useEditorGrowth(node, mounts);
  const growth = Math.max(0, Math.min(wanted, side === "bottom" ? frame.y - HUD.screenMargin : desk.area.height - HUD.screenMargin - frame.y - frame.height));

  // A plan that goes away while its list is open leaves the keyboard to the composer.
  const planOpen = useRef(false);
  planOpen.current = node.current?.querySelector(".todo-list") != null || (planOpen.current && !hasPlan);
  useEffect(() => {
    if (hasPlan || !planOpen.current) return;
    planOpen.current = false;
    composerOf(node.current)?.focus({ preventScroll: true });
  }, [hasPlan]);

  // The room draws the newest turns and counts the hidden ones, so the page before them is there before it is asked for.
  const hasOlder = feed.older.value;
  useEffect(() => {
    if (!ready || !hasOlder) return;
    void feed.loadOlder();
    const scroll = node.current?.querySelector(".room-scroll");
    const near = (): void => { if (scroll && scroll.scrollTop < OLDER_AHEAD) void feed.loadOlder(); };
    scroll?.addEventListener("scroll", near, { passive: true });
    return () => scroll?.removeEventListener("scroll", near);
  }, [ready, hasOlder]);

  const question = vm.session?.pendingExtensionUiRequest;
  const askedLast = useRef(question?.id);
  if (askedLast.current !== question?.id) {
    if (askedLast.current !== undefined && node.current) animateClosing(node.current, askedLast.current);
    askedLast.current = question?.id;
  }
  const plan = useMemo(() => planFold(host.source, sessionId), []);
  const slots: RoomSlots = {
    contextLine: (
      <ContextLine
        source={host.source} sessionId={sessionId} cwd={cwd.current} status={vm.session?.status} updatedAt={view?.meta.updatedAt} artifacts={vm.session?.artifacts ?? NO_ARTIFACTS} pull={pull} unlinked={desk.github?.sessions[sessionId]?.unlinked ?? NO_PULLS}
        files={files} place={place} now={desk.now} locale={locale} openUrl={(url) => host.openExternal(url)} copyText={desk.copyText} openReview={(show) => void openReview(show)} openIntegrations={(styleId) => desk.openHub("integrations", styleId)}
        onUnlinked={(repo, number) => desk.onUnlinked(sessionId, repo, number)} onUnopened={desk.onUnopened}
        onRemoteFailed={(action) => desk.failed(action === "push" ? t("hud.gitRemote.push.failed.title") : t("hud.gitRemote.pull.failed.title"), t("hud.gitRemote.failed.body"))}
      />
    ),
    liveStep: question ? <InputNeeded onGo={() => room.current?.showQuestion()} /> : null,
    jumpButton: <JumpButton card={node} isRunning={vm.session?.status === "running"} newestText={newestText(messages)} />,
    aboveComposer: (
      <div class="hud-card-above">
        {view ? <PromptCacheNotice meta={view.meta} sentCount={sentCount} onCompact={() => void host.source.command("session.compact", { sessionId })} /> : null}
        <ScheduledMessages source={host.source} sessionId={sessionId} groups={waiting} maxHeight={panelMaxHeight(frame.height)} onEdit={editWaiting} openCalendar={() => desk.openHub("calendar")} />
        {plugin.state.value.failure !== undefined && !plugin.isWatched.value ? <p class="sm-failure" role="alert">{plugin.state.value.failure}</p> : null}
        {armed ? <ArmedNotice onCancel={() => onArm(armed.sticky)} /> : null}
        {refusal?.text && !refusal.isFolderMissing ? <p class="composer-note is-error" role="alert">{refusal.text}</p> : null}
        {(isFolderMissing || refusal?.isFolderMissing) && cwd.current ? <MissingFolderNotice source={host.source} sessionId={sessionId} cwd={cwd.current} folders={desk.folders} place={place} onRecovered={() => { setFolderMissing(false); sends.refusal.value = undefined; }} /> : null}
      </div>
    ),
    rows: inRows.rows,
    followTo: (scroll) => (shownReply.current === undefined ? scroll.scrollHeight : followTo(scroll, shownReply.current.id)),
    plan,
    failureText: (command, error) => (command === "session.send" || command === "session.schedule" ? sendFailureText(error, command === "session.schedule") : undefined),
    composer: {
      rejoin: rejoinedDraft,
      isSending: sends.isSending.value, waits: (kind, status) => waitsForReply(kind, status, messages.length > 0),
      top: <><ReferenceChips links={links} titles={inRows.titles} onRemove={(link) => changeLinks(links.filter((other) => other !== link))} /><MatchedWord card={node} /></>,
      hasContent: links.length > 0, sendHelp, Settings: parts.Settings, settingsNote: <parts.Note />, SendTiming: parts.SendTiming,
      ...(view?.resourcesRevision === undefined ? {} : { resourcesRevision: view.resourcesRevision }),
    },
  };
  const [titleFrame, setTitleFrame] = useState<TitleEditorProps["frame"] | undefined>(undefined);
  const editTitle = (event: MouseEvent): void => {
    const title = event.target instanceof Element ? event.target.closest(".hdr-title") : null;
    if (!title || !node.current || vm.room.archived) return;
    const [at, card] = [title.getBoundingClientRect(), node.current.getBoundingClientRect()];
    setTitleFrame({ left: at.left - card.left, top: at.top - card.top, width: at.width, height: at.height });
  };
  useEffect(() => {
    const title = node.current?.querySelector<HTMLElement>(".hdr-title");
    if (title) title.title = t("hud.header.title.rename.help");
  }, [mounts, locale]);

  return (
    <>
    <section
      onDblClick={editTitle} onPointerDownCapture={startSelection} onClickCapture={(event) => animateUnfolding(event.target as Element)}
      onContextMenu={(event) => {
        // The composer keeps the field's own menu.
        if ((event.target as Element).closest("input, textarea")) return;
        event.preventDefault();
        const items = menuFor(event.target as Element);
        if (items.length > 0) setMenu({ items, at: { x: event.clientX, y: event.clientY } });
      }}
      // Text wins over a picture beside it, as Office copies both: the room would take the picture.
      onPasteCapture={(event) => {
        const text = event.clipboardData?.getData("text/plain") ?? "";
        if (!text.trim()) return;
        event.stopPropagation();
        const link = (event.target as Element).matches(".composer-editor") ? chipLink(text, (event.target as HTMLTextAreaElement).value) : undefined;
        if (link === undefined) return;
        event.preventDefault();
        if (!links.includes(link)) changeLinks([...links, link]);
      }}
      onWheel={(event) => {
        // Most mice have no sideways wheel.
        const chips = (event.target as Element).closest(".composer-attachments");
        if (!chips || chips.scrollWidth <= chips.clientWidth || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
        event.preventDefault();
        chips.scrollLeft += event.deltaY;
      }}
      onCompositionStart={() => { isComposing.current = true; }} onCompositionEnd={() => { isComposing.current = false; setTimeout(takeDraft); }}
      onKeyDown={(event) => { if (questionKey(event)) event.preventDefault(); }}
      ref={node} class={`hud-card status-${vm.room.status} side-${side}${settled ? "" : " is-opening"}${armed ? " is-armed" : ""}${frame.height < LOW_CARD ? " is-low" : ""}${cwd.current || trayArtifacts(vm.session?.artifacts ?? []).length > 0 ? " has-context" : ""}`} data-chrome={14} data-card={sessionId} aria-label={vm.room.title}
      style={{ left: `${frame.x}px`, top: `${frame.y - (side === "bottom" ? growth : 0)}px`, width: `${frame.width}px`, height: `${frame.height + growth}px`, "--card-height": `${frame.height}px` }}
    >
      <div class="hud-card-clip">
        {state?.availability === "missing" ? <p class="hud-card-missing">{t("desktop.card.missing")}</p> : mounts ? <MarkdownPartsContext.Provider value={inMessages}><RoomView vm={{ ...vm, live: isPlaced, ...(isBetween && vm.session?.status !== "waiting_for_input" ? { presence: () => null } : {}) }} actions={actions} slots={slots} handle={room} /></MarkdownPartsContext.Provider> : null}
        <button type="button" class="hud-card-close" title={`${t("common.close")} (Esc)`} aria-label={t("common.close")} onClick={() => host.close()}><Xmark size={9} /></button>
        {ready && compactionState(vm.session?.status ?? "queued", vm.session?.lastSummary) === "compacting" ? <CompactingOverlay card={node} /> : null}
        <StatusBadge status={t(STATUS_KEY[vm.room.status])} armed={armed} onArm={onArm} />
        <KeyBadge action="armPickle" shown={showsKeys} />
        <KeyBadge action="closeCard" shown={showsKeys} />
        {titleFrame ? <TitleEditor title={vm.room.title} frame={titleFrame} onSave={onRename} onDone={() => setTitleFrame(undefined)} /> : null}
      </div>
      <ResizeCorner side={side} frame={frame} onResize={onResize} />
    </section>
    {menu ? <Menu items={menu.items} at={{ left: menu.at.x, right: menu.at.x, top: menu.at.y, bottom: menu.at.y }} label={t("hud.conversation.menu")} onClose={() => setMenu(undefined)} /> : null}
    {isOpenBeside && beside ? (
      <SidePanelHost
        source={host.source} sessionId={sessionId} frame={beside.frame} path={path} onPath={setPath} call={call} messages={messages} tools={calls} sessionFile={view?.meta.piSessionFilePath} isRunning={vm.session?.status === "running"}
        onOpenCall={(id, range) => openCall(id, range, "panel")} onSelectCall={(id) => setCall((held) => (held ? { ...held, id } : held))} presence={view?.presence ?? NO_PRESENCE} place={place} locale={locale} actions={panelActions}
        preferences={desk.preferences} onPreferences={desk.onPreferences} onOpenPath={actions.openFile} onRevealReport={desk.revealReport} openHistory={(range) => desk.openHistory(sessionId, range)} openReportWindow={(document) => desk.openReport(document)}
      />
    ) : null}
    </>
  );
}

/** What a link without a place on this computer fails with, as a file that would not open does. */
const UNRESOLVED: CommandFailure = { code: "unresolvedPath", message: "", uncertain: false };
const NO_MESSAGES: readonly PickySessionMessage[] = [];
const NO_ARTIFACTS: readonly PickyArtifact[] = [];
const NO_PULLS: GithubSession["unlinked"] = [];
const NO_GROUPS: ScheduledGroup[] = [];
const NO_PRESENCE = { writing: false, preparingTool: false };

const STATUS_KEY = {
  running: "hud.conversation.status.running",
  queued: "hud.conversation.status.queued",
  waiting_for_input: "hud.conversation.status.waiting",
  blocked: "hud.conversation.status.blocked",
  failed: "hud.conversation.status.failed",
  completed: "hud.conversation.status.completed",
  cancelled: "hud.conversation.status.cancelled",
  idle: "hud.conversation.status.completed",
} as const;

/** The last key of a shortcut over its button (`PickyShortcutKeyBadge`); the held one needs no name. */
function KeyBadge({ action, shown }: { action: "armPickle" | "closeCard"; shown: boolean }): JSX.Element | null {
  const key = shortcutText(action)?.split("+").at(-1);
  return key ? <span class={`hud-card-key is-${action}${shown ? " is-shown" : ""}`} aria-hidden="true">{key}</span> : null;
}

function composerOf(card: HTMLElement | null): HTMLTextAreaElement | null {
  return card?.querySelector<HTMLTextAreaElement>(".composer-editor") ?? null;
}

/** The card grows with a long message, so the conversation keeps its height, and shrinks back when the text goes. */
function useEditorGrowth(card: { current: HTMLElement | null }, mounts: boolean): number {
  const [growth, setGrowth] = useState(0);
  useLayoutEffect(() => {
    const editor = composerOf(card.current);
    if (!editor) return;
    const observer = new ResizeObserver(() => setGrowth(Math.max(0, editor.offsetHeight - (parseFloat(getComputedStyle(editor).minHeight) || editor.offsetHeight))));
    observer.observe(editor);
    return () => observer.disconnect();
  }, [mounts]);
  return growth;
}

/** Failures a connected account ends (PickyMessagePresentationCopy.swift, `isFixedByConnectingAnAccount`). */
const ACCOUNT_CODES: ReadonlySet<string | undefined> = new Set(["providerAuthRequired", "googleAiUltraSignInRequired", "googleAiUltraNotEligible"]);
const offersAccount = ({ presentation }: PickySessionMessage): boolean => ACCOUNT_CODES.has(presentation?.code);

/** For the key that opens it as a report. */
const latestReply = (messages: readonly PickySessionMessage[]): PickySessionMessage | undefined => messages.filter(({ kind, text }) => kind === "agent_text" && (text ?? "").trim() !== "").at(-1);

/** `PickyRunningTaskFooterView`: under this height its list has no room of its own. */
const LOW_CARD = 440;

/** Of what the Pickle said: thinking has no row, and the user knows their own words. */
function newestText(messages: readonly PickySessionMessage[]): string {
  const newest = messages.filter(({ kind }) => kind !== "agent_thinking" && kind !== "user_text").at(-1);
  return newest ? `${newest.id} ${newest.text?.length ?? 0}` : "";
}

/** `openingRevealFallbackNanoseconds`: a conversation that has not found its place by then shows as it is. */
const REVEAL_FALLBACK_MS = hudTokens.conversationScroll.openingRevealFallback;

/** True once every picture in view has its size: the room finds where it opens on rows that stay as high as they are. */
function usePlaced(ready: boolean, isLooking: boolean): boolean {
  const [placed, setPlaced] = useState(false);
  useEffect(() => {
    if (!ready || placed) return;
    const fallback = setTimeout(() => setPlaced(true), REVEAL_FALLBACK_MS);
    return () => clearTimeout(fallback);
  }, [ready, placed]);
  // The first drawing asks for them, so nobody is looking yet when it is done; a layout effect takes its frame back in time.
  useLayoutEffect(() => {
    if (!ready || placed || isLooking) return;
    const frame = requestAnimationFrame(() => setPlaced(true));
    return () => cancelAnimationFrame(frame);
  }, [ready, placed, isLooking]);
  return placed;
}

/**
 * True once the room has scrolled to where it opens: its end, or the first unread message. It does so after it drew, and once more
 * when the Markdown renderer changed the height, and neither may show.
 */
function useSettled(ready: boolean): boolean {
  const [settled, setSettled] = useState(false);
  const drawn = markdownRendererState.value !== "loading";
  useEffect(() => {
    if (!ready || settled) return;
    const reveal = (): void => setSettled(true);
    const fallback = setTimeout(reveal, REVEAL_FALLBACK_MS);
    let frame = drawn ? requestAnimationFrame(() => { frame = requestAnimationFrame(reveal); }) : 0;
    return () => {
      clearTimeout(fallback);
      cancelAnimationFrame(frame);
    };
  }, [ready, drawn, settled]);
  return settled;
}

/** How close to the top earlier messages are fetched. */
const OLDER_AHEAD = 600;

/** The corner away from the dock. Sizes move in steps of 8; a double click goes back to the default. */
function ResizeCorner({ side, frame, onResize }: { side: DockSide; frame: Rect; onResize: CardProps["onResize"] }): JSX.Element {
  const start = useRef<{ x: number; y: number; width: number; height: number } | undefined>(undefined);
  const resize = (event: PointerEvent, ended: boolean): void => {
    const from = start.current;
    if (!from) return;
    const [dx, dy] = [event.screenX - from.x, event.screenY - from.y];
    if (ended) start.current = undefined;
    // A press that never moved keeps the default a default.
    if (dx === 0 && dy === 0) return;
    const snap = (value: number): number => Math.round(value / HUD.resizeStep) * HUD.resizeStep;
    onResize({ width: snap(from.width + (side === "right" ? -dx : dx)), height: snap(from.height + (side === "bottom" ? -dy : dy)) }, ended);
  };
  return (
    <div
      class="hud-card-resize" title={t("hud.card.resize.help")} onDblClick={() => onResize(undefined, true)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        start.current = { x: event.screenX, y: event.screenY, width: frame.width, height: frame.height };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => resize(event, false)} onPointerUp={(event) => resize(event, true)} onPointerCancel={(event) => resize(event, true)}
    >
      <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true"><path d="M4.5 1H1V4.5M1 1 10 10M6.5 10H10V6.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg>
    </div>
  );
}
