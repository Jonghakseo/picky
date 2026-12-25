/**
 * The open Pickle's card: the shared conversation room in the Mac card's box (Picky/HUD/Conversation/
 * PickyConversationCardView.swift). It is keyed by session, so nothing of one Pickle shows in another.
 */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ReadonlySignal } from "@preact/signals";
import { t } from "@ui/i18n";
import { Xmark } from "@ui/room/icons";
import { markdownRendererState } from "@ui/room/markdown/Markdown";
import { compactionState } from "@ui/room/policy/compaction";
import { draftRestoringQueuedInputs } from "@ui/room/policy/composer";
import { RoomView } from "@ui/room/RoomView";
import type { PickyArtifact, PickySessionMessage } from "@src/protocol";
import type { PanelActions } from "@ui/hud-panels/components/parts";
import type { ReportPreferences } from "@ui/hud-panels/components/ReportViewer";
import type { PathPlace } from "@ui/hud-panels/model/paths";
import { documentId, openPage, openReportHelp, sidePanelFrame, type PanelPage, type ReportDocument } from "@ui/hud-panels/model/report";
import { toolEntry } from "@ui/hud-panels/model/tool-history";
import { activityRange, currentTurnRange, type ToolHistoryRange } from "@ui/room/policy/tool-history-scope";
import type { CommandFailure, ConnectionState, DockRow, GithubSession, GithubState, PickleFolders } from "../../../client-core/src/page/protocol";
import type { Rect, Size } from "../dock/layout";
import { topicSignal } from "../page/source";
import { sessionFeed } from "./session-feed";
import { shortcutText } from "../hud/shortcuts";
import { HUD, hudTokens, type DockSide } from "../tokens";
import { cardActions, type CardHost } from "./actions";
import { AboveComposer, ArmedNotice, MissingFolderNotice, PromptCacheNotice } from "./AboveComposer";
import { ActivityCalls } from "./ActivityCalls";
import { CompactingOverlay } from "./CompactingOverlay";
import { ContextLine } from "./ContextLine";
import { cardFiles } from "./files";
import { usePullRequest } from "./github/pull-request";
import { JumpButton } from "./JumpButton";
import { trayArtifacts } from "./links";
import { activityMessage, editButton, latestReply, reportMessage } from "./room-rows";
import { panelMaxHeight, scheduledGroups, type CronRun, type ScheduledGroup, type ScheduledRow } from "./scheduled";
import { ScheduledMessages } from "./ScheduledMessages";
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
  openHub(page: string): void;
  /** False where there is no shell to open the review window. */
  openReview(sessionId: string, show?: "uncommitted" | "branch"): Promise<boolean>;
  openHistory(sessionId: string, range: ToolHistoryRange): void;
  openReport(document: ReportDocument, noRoom?: boolean): void;
  revealReport(document: ReportDocument): void;
  onUnopened(path: string, failure: CommandFailure): void;
  onUnlinked(sessionId: string, repo: string, number: number): void;
  failed(title: string, reason: string): void;
}

export interface CardProps {
  host: Omit<CardHost, "sessionId" | "cwd" | "draft" | "editToken" | "tools" | "rewound" | "files" | "onUnopened" | "onFolderMissing">;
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
  const { feed, draft, files, older } = useMemo(() => ({ feed: sessionFeed(host.source, sessionId), draft: topicSignal(host.source, `draft/${sessionId}`), files: cardFiles(host.source, sessionId), older: olderTools(host.source, sessionId) }), []);
  useEffect(() => () => { feed.dispose(); draft.dispose(); files.dispose(); }, []);
  const state = feed.state.value;
  const revision = useRef(0);
  const vm = useMemo(
    () => roomViewModel({ sessionId, state, row, connection, linked: linked.value, locale, untitled: t("pickle.placeholderTitle"), revision: (revision.current += 1) }),
    [state, row, connection, linked.value, locale],
  );
  const cwd = useRef<string | undefined>(undefined);
  cwd.current = vm.session?.cwd ?? row?.cwd;
  const tools = (): ToolList => {
    const now = feed.state.peek();
    return (now?.availability === "ready" ? now.session.tools : null) ?? { items: [], older: 0 };
  };
  const [isFolderMissing, setFolderMissing] = useState(false);
  const onDesk = useRef(desk);
  onDesk.current = desk;
  const actions = useMemo(() => cardActions({
    ...host, sessionId, tools, cwd: () => cwd.current, draft: () => draft.value.peek(), editToken: feed.editToken, files,
    rewound: () => { const now = feed.state.peek(); return now?.availability === "ready" ? now.session.rewindUndo?.removedMessageCount : undefined; },
    onUnopened: (path, failure) => onDesk.current.onUnopened(path, failure), onFolderMissing: () => setFolderMissing(true),
  }), []);
  useEffect(() => () => actions.flushDraft(), []);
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
    if (composer && text !== undefined) typeInto(composer, text, false);
  };
  const outside = draft.value.value;
  useEffect(() => { if (mounts) takeDraft(); }, [outside, mounts]);

  const view = state?.availability === "ready" ? state.session : undefined;
  const messages = vm.session?.messages ?? NO_MESSAGES;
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
    if (beside) setPath(openPage(path, { kind: "report", id: document.id, sessionId, document }, "outside"));
    else desk.openReport(document, true);
    return true;
  };
  const openWork = (): void => {
    if (beside) setPath(openPage(path, { kind: "workProcess", id: documentId.workProcess(sessionId), sessionId }, "outside"));
    else desk.openHistory(sessionId, currentTurnRange(messages));
  };
  const toggleCalls = (id: string): void => {
    void older.reach(activityRange(id, messages), newestTools);
    setListed((held) => { const next = new Set(held); if (!next.delete(id)) next.add(id); return next; });
  };
  /** The room would open these inside itself. True when the click was one of them. */
  const roomClick = (target: Element): boolean => {
    const room = node.current?.querySelector(".msgs");
    if (!room?.contains(target)) return false;
    if (target.closest(".presence--opens")) return openWork(), true;
    const line = target.closest(".activity-head")?.closest(".activity");
    if (line) {
      const message = activityMessage(line, room, messages);
      if (message) toggleCalls(message.id);
      return message !== undefined;
    }
    const report = target.closest(".open-report, .compact-done-report, .bubble-action");
    return report !== null && (!report.matches(".bubble-action") || report.textContent === t("hud.extensionMessage.openAsReport")) && openReport(reportMessage(report, room, messages));
  };
  // The bubble whose report is beside the card keeps its button in sight.
  const reportId = top?.kind === "report" ? top.id : undefined;
  useEffect(() => {
    const room = node.current?.querySelector(".msgs");
    for (const button of room?.querySelectorAll<HTMLElement>(".open-report") ?? []) {
      const message = reportId === undefined ? undefined : reportMessage(button, room!, messages);
      button.classList.toggle("is-shown-beside", message !== undefined && documentId.message(sessionId, message.id) === reportId);
      button.dataset.side = beside?.side ?? "none";
      button.title = openReportHelp(beside?.side);
    }
  });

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
  const waiting = vm.session && !vm.room.archived ? scheduledGroups(vm.session, NO_RUNS, desk.now, locale) : NO_GROUPS;
  const editWaiting = (row: ScheduledRow): void => {
    const room = node.current?.querySelector(".room-view");
    const index = waiting.flatMap(({ rows }) => rows).filter(({ kind }) => kind === row.kind).findIndex(({ id }) => id === row.id);
    if (room && row.kind !== "cron") editButton(room, row.kind, index, { steers: vm.session?.queuedSteers?.length ?? 0, held: vm.session?.heldInputs?.length ?? 0 })?.click();
    composerOf(node.current)?.focus({ preventScroll: true });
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
      const queued = [...lists.steers.items, ...lists.followUps.items];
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
        if (composer.isConnected) return typeInto(composer, text);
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
  const settled = useSettled(ready);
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
      onDblClick={editTitle}
      onClickCapture={(event) => {
        const target = event.target as Element;
        if (target.closest(".history-pill.is-action")) keepPlace(node.current);
        else if (roomClick(target)) event.stopPropagation();
      }}
      // Text wins over a picture beside it, as Office copies both: the room would take the picture.
      onPasteCapture={(event) => { if (event.clipboardData?.getData("text/plain").trim()) event.stopPropagation(); }}
      onWheel={(event) => {
        // Most mice have no sideways wheel.
        const chips = (event.target as Element).closest(".composer-attachments");
        if (!chips || chips.scrollWidth <= chips.clientWidth || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
        event.preventDefault();
        chips.scrollLeft += event.deltaY;
      }}
      onCompositionStart={() => { isComposing.current = true; }} onCompositionEnd={() => { isComposing.current = false; setTimeout(takeDraft); }}
      onKeyDown={(event) => { if (questionKey(event)) event.preventDefault(); }}
      ref={node} class={`hud-card status-${vm.room.status} side-${side}${settled ? "" : " is-opening"}${armed ? " is-armed" : ""}${view && !view.presence.line ? " has-no-line" : ""}${cwd.current || trayArtifacts(vm.session?.artifacts ?? []).length > 0 ? " has-context" : ""}`} data-chrome={14} data-card={sessionId} aria-label={vm.room.title}
      style={{ left: `${frame.x}px`, top: `${frame.y - (side === "bottom" ? growth : 0)}px`, width: `${frame.width}px`, height: `${frame.height + growth}px` }}
    >
      <div class="hud-card-clip">
        {state?.availability === "missing" ? <p class="hud-card-missing">{t("desktop.card.missing")}</p> : mounts ? <RoomView vm={vm} actions={actions} /> : null}
        <button type="button" class="hud-card-close" title={`${t("common.close")} (Esc)`} aria-label={t("common.close")} onClick={() => host.close()}><Xmark size={9} /></button>
        {ready && compactionState(vm.session?.status ?? "queued", vm.session?.lastSummary) === "compacting" ? <CompactingOverlay card={node} /> : null}
        {mounts && state?.availability !== "missing" ? (
          <>
            <ContextLine
              card={node} source={host.source} sessionId={sessionId} cwd={cwd.current} status={vm.session?.status} updatedAt={view?.meta.updatedAt} artifacts={vm.session?.artifacts ?? NO_ARTIFACTS} pull={pull} unlinked={desk.github?.sessions[sessionId]?.unlinked ?? NO_PULLS}
              files={files} place={place} now={desk.now} locale={locale} openUrl={(url) => host.openExternal(url)} copyText={desk.copyText} openReview={(show) => void openReview(show)} openIntegrations={() => desk.openHub("integrations")}
              onUnlinked={(repo, number) => desk.onUnlinked(sessionId, repo, number)} onUnopened={desk.onUnopened}
              onRemoteFailed={(action) => desk.failed(action === "push" ? t("hud.gitRemote.push.failed.title") : t("hud.gitRemote.pull.failed.title"), t("hud.gitRemote.failed.body"))}
            />
            <JumpButton card={node} isRunning={vm.session?.status === "running"} newestText={newestText(messages)} />
            <AboveComposer card={node}>
              {view ? <PromptCacheNotice meta={view.meta} sentCount={sentCount} onCompact={() => void host.source.command("session.compact", { sessionId })} /> : null}
              <ScheduledMessages source={host.source} sessionId={sessionId} groups={waiting} maxHeight={panelMaxHeight(frame.height, hasPlan)} onEdit={editWaiting} openCalendar={() => desk.openHub("calendar")} />
              {armed ? <ArmedNotice onCancel={() => onArm(armed.sticky)} /> : null}
              {isFolderMissing && cwd.current ? <MissingFolderNotice source={host.source} sessionId={sessionId} cwd={cwd.current} folders={desk.folders} place={place} onRecovered={() => setFolderMissing(false)} /> : null}
            </AboveComposer>
            <ActivityCalls card={node} messages={messages} tools={calls} open={listed} selectedId={top?.kind === "toolCalls" ? call?.id : undefined} place={place} onOpenCall={(id, range) => openCall(id, range, "outside")} onOpenHistory={(range) => desk.openHistory(sessionId, range)} />
          </>
        ) : null}
        <StatusBadge status={t(STATUS_KEY[vm.room.status])} armed={armed} onArm={onArm} />
        <KeyBadge action="armPickle" shown={showsKeys} />
        <KeyBadge action="closeCard" shown={showsKeys} />
        {titleFrame ? <TitleEditor title={vm.room.title} frame={titleFrame} onSave={onRename} onDone={() => setTitleFrame(undefined)} /> : null}
      </div>
      <ResizeCorner side={side} frame={frame} onResize={onResize} />
    </section>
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

const NO_MESSAGES: readonly PickySessionMessage[] = [];
const NO_ARTIFACTS: readonly PickyArtifact[] = [];
const NO_PULLS: GithubSession["unlinked"] = [];
const NO_GROUPS: ScheduledGroup[] = [];
/** No topic names the Pickle's Cron runs yet; the dock's row has only the time of the next one. */
const NO_RUNS: readonly CronRun[] = [];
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

const SETTLES_MS = 150;

/**
 * Earlier turns come in above what is on screen. The room keeps the place when it drew them; a wide table turns into cards after that
 * and pushes everything down, which is put right before it is painted.
 */
function keepPlace(card: HTMLElement | null): void {
  const scroll = card?.querySelector(".room-scroll");
  if (!scroll) return;
  const messages = scroll.querySelector(".msgs")!;
  const fromEnd = scroll.scrollHeight - scroll.scrollTop;
  const observer = new ResizeObserver(() => { scroll.scrollTop = scroll.scrollHeight - fromEnd; });
  observer.observe(messages);
  setTimeout(() => observer.disconnect(), SETTLES_MS);
}

/** Of what the Pickle said: thinking has no row, and the user knows their own words. */
function newestText(messages: readonly PickySessionMessage[]): string {
  const newest = messages.filter(({ kind }) => kind !== "agent_thinking" && kind !== "user_text").at(-1);
  return newest ? `${newest.id} ${newest.text?.length ?? 0}` : "";
}

/** As if it was typed: the composer owns its text and hears about it from its field. */
function typeInto(composer: HTMLTextAreaElement, text: string, takesKeyboard = true): void {
  composer.value = text;
  composer.dispatchEvent(new InputEvent("input", { bubbles: true }));
  composer.setSelectionRange(text.length, text.length);
  if (takesKeyboard) composer.focus();
}

/** `openingRevealFallbackNanoseconds`: a conversation that has not found its place by then shows as it is. */
const REVEAL_FALLBACK_MS = hudTokens.conversationScroll.openingRevealFallback;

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
