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
import type { ConnectionState, DockRow } from "../../../client-core/src/page/protocol";
import type { Rect, Size } from "../dock/layout";
import { topicSignal } from "../page/source";
import { sessionFeed } from "./session-feed";
import { shortcutText } from "../hud/shortcuts";
import { HUD, hudTokens, type DockSide } from "../tokens";
import { cardActions, type CardHost } from "./actions";
import { CompactingOverlay } from "./CompactingOverlay";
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
}

export interface CardProps {
  host: Omit<CardHost, "sessionId" | "cwd" | "draft" | "editToken" | "tools">;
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

export function ConversationCard({ host, sessionId, frame, side, row, connection, linked, locale, controls, armed, onArm, showsKeys, onRename, onResize }: CardProps): JSX.Element {
  const node = useRef<HTMLDivElement>(null);
  const { feed, draft } = useMemo(() => ({ feed: sessionFeed(host.source, sessionId), draft: topicSignal(host.source, `draft/${sessionId}`) }), []);
  useEffect(() => () => { feed.dispose(); draft.dispose(); }, []);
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
  const actions = useMemo(() => cardActions({ ...host, sessionId, tools, cwd: () => cwd.current, draft: () => draft.value.peek(), editToken: feed.editToken }), []);
  useEffect(() => () => actions.flushDraft(), []);

  // The room reads the draft once, when it mounts.
  const [mounts, setMounts] = useState(false);
  const known = draft.value.value !== undefined;
  useLayoutEffect(() => { if (known) setMounts(true); }, [known]);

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
  };
  useEffect(() => () => { controls.current = undefined; }, []);

  const ready = mounts && !vm.loading;
  // The composer takes the keyboard once, when the card opened; a later redraw does not take it again.
  useLayoutEffect(() => { if (mounts) composerOf(node.current)?.focus({ preventScroll: true }); }, [mounts]);
  const settled = useSettled(ready);

  // A plan that goes away while its list is open leaves the keyboard to the composer.
  const hasPlan = (vm.session?.todoState?.tasks.length ?? 0) > 0;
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
    <section
      onDblClick={editTitle}
      onClickCapture={(event) => { if ((event.target as Element).closest(".history-pill.is-action")) keepPlace(node.current); }}
      onKeyDown={(event) => { if (questionKey(event)) event.preventDefault(); }}
      ref={node} class={`hud-card status-${vm.room.status} side-${side}${settled ? "" : " is-opening"}${armed ? " is-armed" : ""}`} data-chrome={14} data-card={sessionId} aria-label={vm.room.title}
      style={{ left: `${frame.x}px`, top: `${frame.y}px`, width: `${frame.width}px`, height: `${frame.height}px` }}
    >
      <div class="hud-card-clip">
        {state?.availability === "missing" ? <p class="hud-card-missing">{t("desktop.card.missing")}</p> : mounts ? <RoomView vm={vm} actions={actions} /> : null}
        <button type="button" class="hud-card-close" title={`${t("common.close")} (Esc)`} aria-label={t("common.close")} onClick={() => host.close()}><Xmark size={9} /></button>
        {ready && compactionState(vm.session?.status ?? "queued", vm.session?.lastSummary) === "compacting" ? <CompactingOverlay card={node} /> : null}
        <StatusBadge status={t(STATUS_KEY[vm.room.status])} armed={armed} onArm={onArm} />
        <KeyBadge action="armPickle" shown={showsKeys} />
        <KeyBadge action="closeCard" shown={showsKeys} />
        {titleFrame ? <TitleEditor title={vm.room.title} frame={titleFrame} onSave={onRename} onDone={() => setTitleFrame(undefined)} /> : null}
      </div>
      <ResizeCorner side={side} frame={frame} onResize={onResize} />
    </section>
  );
}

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

/**
 * Earlier turns come in above what is on screen. The room keeps the place when it drew them; a wide table turns into cards after that
 * and pushes everything down, before the frame is painted.
 */
function keepPlace(card: HTMLElement | null): void {
  const scroll = card?.querySelector(".room-scroll");
  if (!scroll) return;
  const fromEnd = scroll.scrollHeight - scroll.scrollTop;
  requestAnimationFrame(() => { scroll.scrollTop = scroll.scrollHeight - fromEnd; });
}

/** As if it was typed: the composer owns its text and hears about it from its field. */
function typeInto(composer: HTMLTextAreaElement, text: string): void {
  composer.value = text;
  composer.dispatchEvent(new InputEvent("input", { bubbles: true }));
  composer.setSelectionRange(text.length, text.length);
  composer.focus();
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
