/**
 * The conversation room: the HUD's conversation card, on a phone screen.
 *
 * The shell (`src/screens/RoomScreen.tsx`) resolves `picky:room` to this file
 * and hands over a `RoomViewModel` plus `RoomActions`; everything below renders
 * from those two alone, so the gallery can drive the same view from fixtures.
 */
import type { JSX, RefObject, TargetedEvent } from "preact";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";

import type { PickyExtensionUiRequest, PickyQueueItem, PickySessionMessage } from "../../../src/protocol";
import type { PickyReplyReference } from "../../../src/protocol-reply-reference";
import type { RemoteCommand, RemoteError } from "../../../src/remote/protocol";
import { BackgroundWorkFooter } from "./BackgroundWorkFooter";
import { Composer, type EditFiles } from "./composer/Composer";
import { StopChoiceSheet } from "./composer/StopChoiceSheet";
import { ContextLine } from "./ContextLine";
import { ArchiveToggle, showsRestoreBar } from "./policy/archived-room";
import { compactionSendKind, compactionState, contextUsageDetail } from "./policy/compaction";
import { draftRestoringQueuedInputs } from "./policy/composer";
import { contextLine, runJustEnded } from "./policy/context-line";
import { parseGitSummary, type GitSummary } from "./policy/git-summary";
import { mainQuestionForm, mainTimeline, waitingDecision } from "./policy/main-tasks";
import { pendingSend, reconcilePendingSends, settlePendingSends, ACCEPTED_LINGER_MS, type PendingImage, type PendingReconciliation, type PendingSend, type PendingTarget } from "./policy/pending-send";
import { READING_ANCHOR_LEAD_PX, lastDurableMessageId, openingAnchorId } from "./policy/read-position";
import { answerableMethod } from "./policy/question";
import { beginEdit, draftAfterSentDuringEdit, editedRowExists, type EditInProgress } from "./policy/queue-edit";
import { recoveryBanner } from "./policy/runtime-recovery";
import { roomMenuAvailability } from "./policy/room-menu";
import { sendFailureKey } from "./policy/send-failure";
import { draftAfterFailedSend } from "./policy/submit";
import { stopChoiceForSession, type AbortScope, type StopChoice } from "./policy/stop";
import { todoProgress } from "./policy/todo-progress";
import { trackKeyboardInset } from "./keyboard-inset-tracker";
import type { RoomViewProps } from "./contract";
import { Header } from "./Header";
import { NEAR_BOTTOM, distanceFromEnd, holdReadingPosition } from "./image-hold";
import { ArrowDown, QuestionCircle } from "./icons";
import { setLocale, t } from "./i18n";
import type { QueueEdit } from "./MessageList";
import { MessageList } from "./MessageList";
import { loadMarkdownRenderer, markdownRendererState } from "./markdown/Markdown";
import type { NotifyTarget } from "./RoomMenu";
import { ContextUsageSheet, MainRoomMenu, RenameSheet, RewindSheet, RoomMenu } from "./lazy-sheets";
import { RewindUndoRow } from "./RewindUndoRow";
import { rewindUndoTail, type RewindUndoNotice } from "./policy/rewind";
import { RuntimeRecoveryBanner } from "./RuntimeRecoveryBanner";
import { TodoProgress } from "./TodoProgress";
import type { ToolHistoryRequest, ToolHistorySheetProps } from "./ToolHistorySheet";
import type { WorkPanelProps } from "./WorkPanel";
import { lazyComponent, lazyFailureIsNewBuild, lazyLoadFailure } from "../ui/lazy";
import { drawerWidthStyle } from "./DrawerResize";
import { startPresenceClock } from "./presence-clock";
import "./styles/room.css";
import "./styles/chrome-parity.css";
import "./styles/tool-history.css";
// The work panel is loaded on first use (`WorkPanel` below); the build links only the entry's stylesheet.
import "./styles/work-parity.css";

/** Commands that put input into the Pickle: the daemon refuses a rewind undo after any of them. */
const ENDS_REWIND_UNDO: ReadonlySet<RemoteCommand["type"]> = new Set([
  "session.send",
  "session.schedule",
  "session.queue.sendNow",
  "session.scheduled.sendNow",
]);

/** The end counts as read within this distance (`PickyConversationScrollPolicy.bottomPinThreshold`). */
const READ_END_SLACK = 28;

function deletesEditedRow(command: RemoteCommand, edited: QueueEdit | undefined): boolean {
  if (command.type === "session.queue.remove") return edited?.kind === "queue" && edited.itemId === command.itemId;
  return command.type === "session.scheduled.cancel" && edited?.kind === "scheduled" && edited.scheduledId === command.scheduledId;
}

export function RoomView({ vm, actions }: RoomViewProps): JSX.Element {
  const scroll = useRef<HTMLDivElement | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [hasNew, setHasNew] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [draft, setDraft] = useState(() => actions.loadDraft());
  // The edit and the draft the composer had before it began, so cancel and save give the writing back.
  const [startedEdit, setEditing] = useState<(EditInProgress<QueueEdit> & { roomId: string }) | null>(null);
  // The message the next send replies to (a bubble's "답장"); it belongs to this room only.
  const [replyTo, setReplyTo] = useState<PickyReplyReference | null>(null);
  // This view goes on with another room in the wide layout, and its first render there still holds the last room's edit.
  const editing = startedEdit?.roomId === vm.room.id ? startedEdit : null;
  const edit = editing?.target ?? null;
  const editFiles = useRef<EditFiles>({ count: 0, discard: () => {} });
  const [notice, setNotice] = useState<string | null>(null);
  const [workOpen, setWorkOpen] = useState(false);
  // What the tool history sheet shows; its calls and their text live in the sheet and go when it closes.
  const [toolHistory, setToolHistory] = useState<ToolHistoryRequest | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [rewindOpen, setRewindOpen] = useState(false);
  // Set right after a rewind the daemon can still undo, with the conversation's last message then. A new last message, from
  // here or anywhere else (the Mac's input box, voice, the CLI), or another rewind ends that.
  const [rewindUndo, setRewindUndo] = useState<{ notice: RewindUndoNotice; tail: string | undefined } | null>(null);
  const [stopSheet, setStopSheet] = useState<Exclude<StopChoice, "immediate"> | null>(null);
  const [dismissedRecovery, setDismissedRecovery] = useState<string | undefined>(undefined);
  const [gitSummary, setGitSummary] = useState<GitSummary | null>(null);
  const [gitTick, setGitTick] = useState(0);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const archiveToggle = useRef<ArchiveToggle | null>(null);
  // Sends not yet in the conversation, per room: the wide layout keeps this view while the open room changes.
  const [pendingByRoom, setPendingByRoom] = useState<ReadonlyMap<string, readonly PendingSend[]>>(new Map());
  const now = useNow(isLive(vm.room.status) || vm.main?.busy === true, vm.autoRetry?.retryAt);

  setLocale(vm.locale);

  const roomId = vm.room.id;
  // A sheet whose code did not arrive (ui/lazy.tsx) has closed itself; the room says why, as for the work panel.
  const sheetFailure = lazyLoadFailure.value;
  useEffect(() => {
    if (sheetFailure?.place !== "room") return;
    lazyLoadFailure.value = undefined;
    const lines = [t("remote.lazy.sheetUpdated"), t("remote.lazy.sheetFailed")];
    // The sheet's code arrived on a later tap: its failure line goes, any other line stays.
    if (sheetFailure.recovered) {
      setFailure((shown) => (shown !== null && lines.includes(shown) ? null : shown));
      return;
    }
    setFailure(lines[lazyFailureIsNewBuild() ? 0 : 1]!);
    actions.feedback?.("error");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetFailure]);
  useEffect(() => {
    setDraft(actions.loadDraft());
    setEditing(null);
    setReplyTo(null);
    setFailure(null);
    setNotice(null);
    setWorkOpen(false);
    setToolHistory(null);
    setMenuOpen(false);
    setRenameOpen(false);
    setUsageOpen(false);
    setRewindOpen(false);
    setRewindUndo(null);
    setStopSheet(null);
    setDismissedRecovery(undefined);
    setGitSummary(null);
    setArchiveBusy(false);
    archiveToggle.current = null;
    // A different room is a different conversation: start at its latest message, or where reading stopped (below).
    setAtBottom(true);
    setHasNew(false);
    // The shell builds `actions` once per room; the room id is the identity here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId]);

  const onDraft = useCallback(
    (text: string) => {
      setDraft(text);
      actions.saveDraft(text);
    },
    [actions],
  );
  // The transcript reads the draft only when a withdrawn steer comes back, so it gets the latest
  // draft through a ref: typing redraws the composer, not every message above it.
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const latestEditing = useRef(editing);
  latestEditing.current = editing;
  // A save in flight can drop the edited row for a moment (a timed message is cancelled and scheduled again).
  // The room whose save it is: the wide layout can open another one before the answer.
  const savingEdit = useRef<string | null>(null);
  // The edit whose save got no answer. Not part of `editing`: a change there looks for the row again, and a timed message
  // can be off the list just then.
  const unconfirmedEdit = useRef<QueueEdit | null>(null);
  const onEditQueued = useCallback(
    (next: QueueEdit) => {
      // The answer to a save on its way is about what the composer holds now.
      if (savingEdit.current === roomId) return;
      // Another row's edit is abandoned with the files added to it.
      editFiles.current.discard();
      setEditing(() => ({ ...beginEdit(latestEditing.current, next, latestDraft.current), roomId }));
      setNotice(null);
      onDraft(next.text);
    },
    [onDraft, roomId],
  );
  const onRestoreQueued = useCallback(
    (item: PickyQueueItem) => {
      const next = draftRestoringQueuedInputs(latestDraft.current, [item]);
      if (next !== null) onDraft(next);
    },
    [onDraft],
  );
  // Ends the edit, cancelled or saved, and gives the composer back the writing it had before the edit began.
  const onEndEdit = useCallback(() => {
    const current = latestEditing.current;
    setEditing(null);
    if (current) onDraft(current.restoredDraft);
  }, [onDraft]);

  // A bubble's "edit" puts its text in the composer: it replaces the draft, as the HUD's `replaceComposerDraftText` does.
  const onReuseText = useCallback(
    (text: string) => {
      const incoming = text.trim();
      if (incoming.length > 0) onDraft(incoming);
    },
    [onDraft],
  );

  // A refused send comes back: to the draft, which an edit begun meanwhile has set aside.
  const onSendBack = useCallback(
    (text: string) => {
      const current = latestEditing.current;
      if (current) setEditing({ ...current, restoredDraft: draftAfterFailedSend(current.restoredDraft, text) });
      else onDraft(draftAfterFailedSend(latestDraft.current, text));
    },
    [onDraft],
  );

  const onReply = useCallback((reply: PickyReplyReference) => setReplyTo(reply), []);

  // A rewound message joins what the user was already writing (`appendComposerDraftText`), and leaves again on undo.
  const onRewindRestoreText = useCallback(
    (text: string) => {
      const incoming = text.trim();
      if (incoming.length === 0) return;
      const existing = latestDraft.current;
      onDraft(existing.trim().length === 0 ? incoming : `${existing}\n\n${incoming}`);
    },
    [onDraft],
  );
  const onRewindUndone = useCallback(
    (undone: RewindUndoNotice) => {
      setRewindUndo(null);
      const inserted = undone.insertedEditorText?.trim();
      const trimmed = latestDraft.current.trim();
      if (inserted && trimmed.endsWith(inserted)) onDraft(trimmed.slice(0, trimmed.length - inserted.length).trim());
    },
    [onDraft],
  );

  const [refusedSaves, setRefusedSaves] = useState(0);

  const send = useCallback(
    async (command: RemoteCommand): Promise<boolean> => {
      const saves = command.type === "session.queue.edit" || command.type === "session.scheduled.edit";
      // Deleting the message being edited ends the edit, as on the Mac.
      if (deletesEditedRow(command, latestEditing.current?.target)) {
        editFiles.current.discard();
        onEndEdit();
      }
      if (saves) savingEdit.current = command.sessionId;
      let result: Awaited<ReturnType<typeof actions.command>>;
      try {
        result = await actions.command(command);
      } finally {
        if (saves && savingEdit.current === command.sessionId) savingEdit.current = null;
      }
      if (result.ok) {
        setFailure(null);
        setNotice(null);
        // The daemon refuses an undo once anything was sent after the rewind.
        if (ENDS_REWIND_UNDO.has(command.type)) setRewindUndo(null);
        actions.feedback?.("success");
        return true;
      }
      // The gateway's error text is English diagnostics; the phone shows its own copy by code.
      setFailure(t(sendFailureKey(result.error)));
      actions.feedback?.("error");
      // The message can have gone out while the save was on its way. A timed one may only be off the list until the Mac puts
      // it back, so for that one only the Mac's word that it is gone counts.
      if (saves && result.error.code === "timeout" && latestEditing.current?.roomId === command.sessionId) unconfirmedEdit.current = latestEditing.current.target;
      if (command.type === "session.queue.edit" || (saves && result.error.reason === "queueItemNotFound")) setRefusedSaves((count) => count + 1);
      return false;
    },
    [actions, onEndEdit],
  );

  // The row being edited was taken by the Pickle (a follow-up) or fired (a timer): the edit ends and says so. What was not
  // sent stays; the composer moves the added files to the draft.
  const session = vm.session;
  useEffect(() => {
    if (!editing || savingEdit.current === editing.roomId) return;
    if (editedRowExists(editing.target, session)) return;
    const unconfirmed = unconfirmedEdit.current === editing.target;
    const left = draftAfterSentDuringEdit({ ...editing, unconfirmed }, latestDraft.current, editFiles.current.count);
    setEditing(null);
    onDraft(left.draft);
    setFailure(null);
    setNotice(t(unconfirmed ? "hud.composer.sendError.unconfirmed" : left.unsent ? "hud.scheduled.edit.alreadySent.unsaved" : "hud.scheduled.edit.alreadySent"));
  }, [session, editing, refusedSaves, onDraft]);

  // Sends on their way (policy/pending-send.ts). The bubble hands over to the conversation's own row as soon as it exists,
  // and a handed-over send is forgotten for good, so a queued row that is later edited or removed never brings it back.
  const pendingTarget = useMemo<PendingTarget>(
    () =>
      vm.main
        ? { mainMessages: vm.main.messages }
        : { messages: session?.messages ?? [], queued: [...(session?.queuedSteers ?? []), ...(session?.queuedFollowUps ?? [])] },
    [vm.main, session],
  );
  const latestTarget = useRef(pendingTarget);
  latestTarget.current = pendingTarget;
  const roomPending = pendingByRoom.get(roomId) ?? NO_PENDING;
  const [pendingTick, setPendingTick] = useState(0);
  const reconciled = useMemo(
    () => (roomPending.length === 0 ? NO_RECONCILIATION : reconcilePendingSends(roomPending, pendingTarget, Date.now())),
    // `pendingTick` re-reads the clock when a send's wait (after acceptance, or after its queued row left) ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [roomPending, pendingTarget, pendingTick],
  );
  const shownPending = reconciled.visible;
  useEffect(() => {
    if (reconciled.kept === roomPending) return;
    // On the list as it is when this runs (a bubble may have been added or accepted since this render), against the room
    // as it is now.
    setPendingByRoom((all) => withRoomPending(all, roomId, (list) => settlePendingSends(list, latestTarget.current, Date.now())));
    if (reconciled.kept.some((sent) => sent.queueLeftAt !== undefined)) {
      window.setTimeout(() => setPendingTick((tick) => tick + 1), ACCEPTED_LINGER_MS + 50);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reconciled]);
  // Your own send returns to the very end, wherever you were reading (`returnsToConversationEnd` on the Mac).
  const lastPendingId = useRef<string | undefined>(undefined);
  useEffect(() => {
    const newest = shownPending.at(-1)?.id;
    if (newest === undefined || newest === lastPendingId.current) return;
    lastPendingId.current = newest;
    const node = scroll.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
    setAtBottom(true);
    setHasNew(false);
  }, [shownPending]);
  const onSendStart = useCallback(
    (text: string, images: readonly PendingImage[]): string => {
      const id = `pending-${(pendingCounter += 1)}`;
      const sent = pendingSend(id, text, images, latestTarget.current);
      setPendingByRoom((all) => withRoomPending(all, roomId, (list) => [...list, sent]));
      return id;
    },
    [roomId],
  );
  const onSendEnd = useCallback(
    (id: string, ok: boolean): void => {
      if (!ok) {
        // Refused: the composer takes the text and images back, so the bubble goes.
        setPendingByRoom((all) => withRoomPending(all, roomId, (list) => list.filter((sent) => sent.id !== id)));
        return;
      }
      const acceptedAt = Date.now();
      setPendingByRoom((all) => withRoomPending(all, roomId, (list) => list.map((sent) => (sent.id === id ? { ...sent, acceptedAt } : sent))));
      window.setTimeout(() => setPendingTick((tick) => tick + 1), ACCEPTED_LINGER_MS + 50);
    },
    [roomId],
  );

  // One side column at a time (contract `filePreviewOpen`): a preview opening beside the room closes the panel and the
  // sheet, and either of them opening closes the preview.
  const filePreviewOpen = vm.filePreviewOpen === true;
  const closePreview = useRef<(() => void) | undefined>(undefined);
  closePreview.current = filePreviewOpen ? actions.closeFilePreview : undefined;
  useEffect(() => {
    if (!filePreviewOpen) return;
    setWorkOpen(false);
    setToolHistory(null);
  }, [filePreviewOpen]);
  const openWork = (): void => {
    closePreview.current?.();
    setToolHistory(null);
    setWorkOpen(true);
  };

  // Stable, so the transcript's rows keep their memo; the work panel and the sheet take the same place, one at a time.
  const openToolHistory = useCallback((request: ToolHistoryRequest) => {
    closePreview.current?.();
    setWorkOpen(false);
    setToolHistory(request);
  }, []);

  // The archive toggle outlives renders (it holds the in-flight request), while `send` is rebuilt with `actions`.
  const latestSend = useRef(send);
  latestSend.current = send;

  // The keyboard shrinks the visual viewport; the room shrinks with it so the
  // composer stays above the keyboard instead of hiding behind it.
  const root = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    return trackKeyboardInset(window, (inset) => root.current?.style.setProperty("--keyboard-inset", `${inset}px`));
  }, []);

  // Where a Pickle's room opens (policy/read-position.ts): decided once per opening, from the Mac's current snapshot (what
  // the phone held from before has none of what arrived meanwhile), and drawn as a marker before that message. Until then
  // the room sits at its end and records nothing. The Picky room opens at its end, as before.
  // The journal as it is, as the Mac reads it: the transcript folds a turn's earlier activity summaries away, and a
  // position remembered on one of them would be lost the next time the turn grew.
  const messages = vm.session?.messages ?? NO_MESSAGES;
  // Bubbles drawn as plain text change height when the markdown renderer arrives, so the opening waits for it (at most
  // MARKDOWN_WAIT_MS, room/markdown/Markdown.tsx) and the end stays in view when it arrives later.
  const markdown = markdownRendererState.value;
  useEffect(() => {
    void loadMarkdownRenderer();
  }, []);
  // The rewind sheet answers after the render it was confirmed in, so the undo row reads the conversation as it is by then.
  const latestMessages = useRef(messages);
  latestMessages.current = messages;
  useEffect(() => {
    // The daemon refuses the undo once the last message changed, so the row goes with it.
    if (rewindUndo && rewindUndoTail(messages, rewindUndo.notice.removedIds) !== rewindUndo.tail) setRewindUndo(null);
  }, [messages, rewindUndo]);
  const opening = useRef<Opening>({ roomId, decided: false, applied: false, readerMoved: false });
  if (opening.current.roomId !== roomId) opening.current = { roomId, decided: false, applied: false, readerMoved: false };
  if (!opening.current.decided && markdown !== "loading" && !vm.loading && vm.live !== false && (vm.main !== undefined || vm.session !== undefined)) {
    const anchorId = vm.main ? undefined : openingAnchorId(messages, actions.loadReadPosition?.());
    opening.current = { ...opening.current, decided: true, ...(anchorId ? { anchorId } : {}) };
  }
  // The reader scrolled before the opening position was known (a slow snapshot): they are reading, so it is not applied.
  const readerMoves = (): void => {
    if (!opening.current.applied) opening.current.readerMoved = true;
  };
  const readAnchorId = opening.current.anchorId;

  // Auto-scroll only from the bottom: reading older messages is never interrupted.
  const signature = conversationSignature(vm);
  useEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const open = opening.current;
    if (open.decided && !open.applied) {
      open.applied = true;
      open.openedPlain = markdown !== "ready";
      if (open.readerMoved) return;
      const marker = open.anchorId ? node.querySelector<HTMLElement>("[data-read-anchor]") : null;
      if (marker) {
        // The new message's first line a little below the top, the end of the one before it still in view.
        const markerTop = marker.getBoundingClientRect().top - node.getBoundingClientRect().top + node.scrollTop;
        node.scrollTop = Math.max(0, markerTop - READING_ANCHOR_LEAD_PX);
        const bottom = node.scrollHeight - node.scrollTop - node.clientHeight <= NEAR_BOTTOM;
        setAtBottom(bottom);
        setHasNew(false);
        return;
      }
      // Opening at the end, as before. Nothing arrived that the reader has not seen yet.
      if (atBottom) node.scrollTop = node.scrollHeight;
      return;
    }
    if (atBottom) {
      node.scrollTop = node.scrollHeight;
      setHasNew(false);
    } else {
      setHasNew(true);
    }
    // `decided` too: the current snapshot can match what was held, and then the signature does not change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, opening.current.decided]);

  // The renderer arrived after the room opened with plain text: the bubbles grew, so a reader at the end stays there.
  // A room that opened in the render the renderer arrived in has its position already, measured on the final height.
  useEffect(() => {
    const node = scroll.current;
    if (!node || markdown !== "ready" || !opening.current.openedPlain || !atBottom) return;
    node.scrollTop = node.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markdown]);

  // The end is on screen, so everything up to the last message has been shown: that is where the room opens next time.
  // Not before the opening position is settled, or opening at the end on the way to it would mark the new reply read.
  const lastDurableId = vm.main ? undefined : lastDurableMessageId(messages);
  const latestDurableId = useRef(lastDurableId);
  latestDurableId.current = lastDurableId;
  const recordIfEndInView = useCallback(() => {
    const node = scroll.current;
    const id = latestDurableId.current;
    if (!node || !id || !opening.current.applied) return;
    if (node.scrollHeight - node.scrollTop - node.clientHeight > READ_END_SLACK) return;
    actions.saveReadPosition?.(id);
  }, [actions]);
  useEffect(recordIfEndInView, [recordIfEndInView, lastDurableId, signature, atBottom]);

  const measureEnd = (node: HTMLDivElement): void => {
    const bottom = distanceFromEnd(node) <= NEAR_BOTTOM;
    setAtBottom(bottom);
    if (bottom) setHasNew(false);
    recordIfEndInView();
  };
  // An image that took its size can move the end without a scroll event. Before the opening position is applied the room
  // only waits at its end, so nothing is concluded from it.
  const onImageHeld = useRef<() => void>(() => {});
  onImageHeld.current = () => {
    if (scroll.current && opening.current.applied) measureEnd(scroll.current);
  };
  useLayoutEffect(() => (scroll.current ? holdReadingPosition(scroll.current, () => onImageHeld.current()) : undefined), []);

  function toBottom(): void {
    const node = scroll.current;
    if (!node) return;
    node.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
    setAtBottom(true);
    setHasNew(false);
  }

  // Archiving hides the Pickle from the dock, so the room has nothing left to
  // show: return to the list the way the HUD closes the card. A restore keeps
  // the room open; the composer returns when the room's state flips. One request
  // at a time (the header button and the restore bar share it), or a second tap
  // would arrive after the list flipped and undo the first.
  async function toggleArchive(): Promise<void> {
    archiveToggle.current ??= new ArchiveToggle((command) => latestSend.current(command), setArchiveBusy);
    const outcome = await archiveToggle.current.press(vm.room);
    if (outcome === "busy" || !outcome.ok || !outcome.archiving) return;
    // The room closes with the archive, so the undo is offered by the shell, which outlives it.
    actions.offerArchiveUndo?.(roomId, vm.room.title);
    actions.back();
  }

  // Repository, branch and uncommitted counts: asked when the room opens and again when a run ends (its work has landed), never polled.
  const isMain = vm.room.kind === "main";
  const status = vm.session?.status;
  const lastStatus = useRef(status);
  useEffect(() => {
    if (runJustEnded(lastStatus.current, status)) setGitTick((tick) => tick + 1);
    lastStatus.current = status;
  }, [status]);
  const folder = vm.session?.cwd ?? vm.room.cwd;
  const gitReady = !isMain && !vm.loading && vm.macConnected;
  useEffect(() => {
    if (!gitReady) return;
    let cancelled = false;
    void actions.query({ type: "session.gitSummary", sessionId: roomId }).then((result) => {
      if (!cancelled) setGitSummary(result.ok ? parseGitSummary(result.data) : null);
    });
    return () => {
      cancelled = true;
    };
    // `actions` is built once per room; the query inputs are the identity here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, gitReady, gitTick]);
  const line = isMain ? null : contextLine(gitSummary, folder);
  const progress = isMain ? null : todoProgress(vm.session?.todoState);

  /** This device's pushes for the room; the room list marks a room that is off. */
  async function togglePushMuted(): Promise<void> {
    setMenuOpen(false);
    if (!actions.setPushMuted || vm.pushMuted === undefined) return;
    const result = await actions.setPushMuted(!vm.pushMuted);
    if (result.ok) {
      setFailure(null);
      actions.feedback?.("success");
      return;
    }
    setFailure(t("remote.room.menu.pushMuteFailed"));
    actions.feedback?.("error");
  }

  /** Telegram's `/new` in the Picky room: refused while something is under way, which the phone says in its own words. */
  async function newConversation(): Promise<void> {
    setMenuOpen(false);
    const result = await actions.command({ type: "main.new" });
    if (result.ok) {
      setFailure(null);
      setNotice(t("agent.summary.newConversation"));
      actions.feedback?.("success");
      return;
    }
    const error = result.error;
    setFailure(t(error.code === "macOffline" ? "remote.room.composer.macOffline" : error.reason === "mainBusy" ? "remote.room.newConversation.busy" : "settings.remote.error.newConversationFailed"));
    actions.feedback?.("error");
  }

  async function setNotify(target: NotifyTarget, enabled: boolean): Promise<void> {
    await send({ type: "session.setNotify", sessionId: roomId, target, enabled });
  }

  /** `/compact` goes the way the Mac sends it: steer after a failure or stop, follow-up otherwise. */
  async function compact(): Promise<void> {
    setMenuOpen(false);
    setUsageOpen(false);
    const session = vm.session;
    const kind = session ? compactionSendKind(session.status, session.lastSummary) : null;
    if (kind) await send({ type: "session.send", sessionId: roomId, text: "/compact", kind });
  }

  /** The stop item and the stop sheet. As on the Mac, the stop holds queued messages in the list for the user to send or delete. */
  function stopSession(): void {
    setMenuOpen(false);
    const session = vm.session;
    if (!session) return;
    const choice = stopChoiceForSession(session);
    if (choice === "immediate") void abort("all");
    else setStopSheet(choice);
  }

  async function abort(scope: AbortScope): Promise<void> {
    setStopSheet(null);
    // The Pickle's stop holds queued messages, with their images, for the user to send or delete.
    await send({ type: "session.abort", sessionId: roomId, scope });
  }

  /** A copy of this Pickle from its Pi transcript; the new room opens when the Host has made it. */
  async function duplicate(): Promise<void> {
    setMenuOpen(false);
    const result = await actions.command({ type: "session.duplicate", sessionId: roomId });
    if (!result.ok) {
      setFailure(t(result.error.code === "macOffline" ? "remote.room.composer.macOffline" : "hud.actionFailure.duplicate"));
      actions.feedback?.("error");
      return;
    }
    setFailure(null);
    actions.feedback?.("success");
    const created = (result.data as { sessionId?: unknown } | undefined)?.sessionId;
    if (typeof created === "string") actions.openRoom(created);
  }

  async function rename(title: string): Promise<RemoteError | null> {
    const result = await actions.command({ type: "session.rename", sessionId: roomId, title });
    if (!result.ok) {
      actions.feedback?.("error");
      return result.error;
    }
    actions.feedback?.("success");
    setRenameOpen(false);
    return null;
  }

  /** Permanent deletion of an archived Pickle. The room is gone once it succeeds, so the phone goes back to the list. */
  async function deleteArchived(): Promise<boolean> {
    const result = await actions.command({ type: "session.delete", sessionId: roomId });
    setMenuOpen(false);
    if (!result.ok) {
      setFailure(t(result.error.code === "macOffline" ? "remote.room.composer.macOffline" : "remote.room.menu.deleteFailed"));
      actions.feedback?.("error");
      return false;
    }
    actions.feedback?.("success");
    actions.back();
    return true;
  }

  // A phone screen is short, so a waiting question scrolls away quickly. The bar
  // above the composer only points back at it; answering still happens in the bubble.
  // In the Picky room a "hand this to a Pickle?" question waiting in the
  // conversation gets the same bar when no other question is open.
  const pending = vm.main ? mainQuestionForm(vm.main) : vm.session?.pendingExtensionUiRequest;
  const waiting = pending && answerableMethod(pending) ? pending : undefined;
  const waitingChoice = !waiting && vm.main ? waitingDecision(vm.main) : undefined;
  const pinnedId = waiting?.id ?? waitingChoice?.id;
  const pinnedTitle = waiting ? questionTitle(waiting) : (waitingChoice?.question ?? waitingChoice?.title ?? "");
  const questionOffscreen = useOffscreenQuestion(pinnedId, scroll, signature);

  function openQuestion(): void {
    const bubble = questionElement(scroll.current, pinnedId);
    if (!bubble) return;
    bubble.scrollIntoView({ behavior: "smooth", block: "center" });
    // A delegation card takes the focus itself: focusing its primary button
    // would let a stray Enter create a Pickle.
    if (waitingChoice) {
      bubble.focus({ preventScroll: true });
      return;
    }
    const control = bubble.querySelector<HTMLElement>(".q-opt, .q-field, .q-chip-btn, .q-btn.is-primary");
    control?.focus({ preventScroll: true });
  }

  const restoreBar = showsRestoreBar(vm.room);
  const availability = roomMenuAvailability(vm.session);
  const banner = isMain ? null : recoveryBanner(vm.session?.runtimeRecovery, dismissedRecovery, availability.duplicate);
  const wide = vm.layout === "wide";
  const usage = vm.session?.contextUsage ? contextUsageDetail(vm.session.contextUsage) : undefined;
  return (
    <div class={`room-view${wide ? " is-wide" : ""}`} ref={root} style={wide ? drawerWidthStyle() : undefined}>
      <Header
        title={vm.room.title}
        picky={isMain}
        status={vm.room.status}
        connectionNotice={vm.connectionNotice}
        contextUsage={vm.session?.contextUsage ? { percent: vm.session.contextUsage.percent } : undefined}
        showArchive={!isMain}
        archived={vm.room.archived}
        archiveBusy={archiveBusy}
        showWork={!isMain}
        showMenu={!isMain || vm.newConversation === true || vm.pushMuted !== undefined}
        showBack={!wide}
        otherAttention={vm.otherRoomsAttention}
        onBack={actions.back}
        onWork={openWork}
        onArchive={() => void toggleArchive()}
        onMenu={() => setMenuOpen(true)}
        onContext={usage ? () => setUsageOpen(true) : undefined}
      />
      {line ? <ContextLine line={line} onOpen={openWork} /> : null}
      {progress ? <TodoProgress progress={progress} running={status === "running"} /> : null}
      <div
        class="room-scroll"
        ref={scroll}
        onWheel={readerMoves}
        onTouchMove={readerMoves}
        onPointerDown={readerMoves}
        onKeyDown={readerMoves}
        onScroll={(event: TargetedEvent<HTMLDivElement>) => measureEnd(event.currentTarget)}
      >
        {vm.loading ? (
          <div class="room-state">{t("remote.room.loading")}</div>
        ) : (
          <MessageList
            readAnchorId={readAnchorId}
            pendingSends={shownPending}
            sessionId={vm.room.id}
            session={vm.session}
            cronRuns={vm.room.cronRuns}
            main={vm.main}
            actions={actions}
            send={send}
            onEdit={onEditQueued}
            onRestore={onRestoreQueued}
            now={now}
            onReuseText={onReuseText}
            onReply={onReply}
            autoRetry={vm.autoRetry}
            onOpenToolHistory={vm.toolHistory && !isMain ? openToolHistory : undefined}
          />
        )}
      </div>
      <div class="room-foot">
        {hasNew ? (
          <button class="new-messages" type="button" onClick={toBottom}>
            <ArrowDown />
            <span>{t("remote.room.newMessages")}</span>
          </button>
        ) : null}
        {failure ? <div class="composer-note is-error" role="alert">{failure}</div> : null}
        {notice && !failure ? <div class="composer-note" role="status">{notice}</div> : null}
        {banner ? (
          <RuntimeRecoveryBanner
            banner={banner}
            onDismiss={() => setDismissedRecovery(vm.session?.runtimeRecovery?.updatedAt)}
            onDuplicate={duplicate}
          />
        ) : null}
        {isMain ? null : <BackgroundWorkFooter session={vm.session} now={now} />}
        {rewindUndo && !isMain ? (
          <RewindUndoRow
            sessionId={roomId}
            notice={rewindUndo.notice}
            actions={actions}
            onUndone={onRewindUndone}
            onDismiss={() => setRewindUndo(null)}
          />
        ) : null}
        {questionOffscreen && pinnedId ? (
          <div class="q-pin">
            <QuestionCircle class="q-head-icon" />
            <span class="q-pin-text">
              <span class="q-pin-status">{t("hud.question.needed")}</span>
              <span class="q-pin-title">{pinnedTitle}</span>
            </span>
            <button class="q-btn is-primary" type="button" onClick={openQuestion}>
              {t("remote.room.question.answer")}
            </button>
          </div>
        ) : null}
        {restoreBar ? (
          <div class="restore-bar">
            <span class="restore-bar-text">{t("hud.session.error.archived")}</span>
            <button
              class="q-btn is-primary"
              type="button"
              disabled={archiveBusy || !vm.online || !vm.macConnected}
              aria-busy={archiveBusy}
              onClick={() => void toggleArchive()}
            >
              {t("hud.archivedList.restore")}
            </button>
          </div>
        ) : (
        <Composer
          sessionId={vm.room.id}
          isMain={isMain}
          session={vm.session}
          mainBusy={vm.main?.busy === true}
          macConnected={vm.macConnected}
          online={vm.online}
          connectionNotice={vm.connectionNotice}
          dictationAvailability={vm.dictation}
          draft={draft}
          onDraft={onDraft}
          edit={edit}
          restoredDraft={editing?.restoredDraft}
          onEndEdit={onEndEdit}
          onSendBack={onSendBack}
          editFiles={editFiles}
          replyTo={replyTo}
          onReplyChange={setReplyTo}
          actions={actions}
          send={send}
          onSendStart={onSendStart}
          onSendEnd={onSendEnd}
        />
        )}
      </div>
      {workOpen ? (
        <WorkPanel
          sessionId={vm.room.id}
          session={vm.session}
          actions={actions}
          onDismiss={() => setWorkOpen(false)}
          resizable={wide}
          onLoadFailed={() => {
            setWorkOpen(false);
            setFailure(t("remote.room.work.openFailed"));
            actions.feedback?.("error");
          }}
        />
      ) : null}
      {toolHistory && !isMain ? (
        <ToolHistorySheetLoader
          // Another block (the wide drawer leaves the conversation tappable) is a new sheet: its list starts loading, nothing selected.
          key={toolHistory.kind === "activity" ? `${toolHistory.range.start ?? ""}|${toolHistory.range.end ?? ""}` : "currentTurn"}
          sessionId={roomId}
          session={vm.session}
          request={toolHistory}
          actions={actions}
          online={vm.online}
          macConnected={vm.macConnected}
          resizable={wide}
          onDismiss={() => setToolHistory(null)}
          onLoadFailed={() => {
            setToolHistory(null);
            setFailure(t("remote.room.toolHistory.openFailed"));
            actions.feedback?.("error");
          }}
        />
      ) : null}
      {rewindOpen ? (
        <RewindSheet
          onLoadFailed={() => setRewindOpen(false)}
          sessionId={roomId}
          picky={isMain}
          session={vm.session}
          actions={actions}
          onDismiss={() => setRewindOpen(false)}
          onRestoreText={onRewindRestoreText}
          onRewound={(notice) => setRewindUndo({ notice, tail: rewindUndoTail(latestMessages.current, notice.removedIds) })}
        />
      ) : null}
      {menuOpen && !isMain ? (
        <RoomMenu
          onLoadFailed={() => setMenuOpen(false)}
          archived={vm.room.archived}
          availability={availability}
          notifyMain={vm.session?.notifyMainOnCompletion === true}
          notifyMacOS={vm.session?.notifyMacOSOnCompletion === true}
          marksUnread={vm.session?.muteCompletionUnread !== true}
          disabled={!vm.online || !vm.macConnected}
          pushMuted={vm.pushMuted}
          offline={!vm.online}
          onTogglePushMuted={() => void togglePushMuted()}
          onRename={() => {
            setMenuOpen(false);
            setRenameOpen(true);
          }}
          onDuplicate={() => void duplicate()}
          onRewind={() => {
            setMenuOpen(false);
            setRewindOpen(true);
          }}
          onCompact={() => void compact()}
          onStop={stopSession}
          onArchive={() => {
            setMenuOpen(false);
            void toggleArchive();
          }}
          onToggleNotify={(target, enabled) => void setNotify(target, enabled)}
          onDelete={deleteArchived}
          onDismiss={() => setMenuOpen(false)}
        />
      ) : null}
      {menuOpen && isMain ? (
        <MainRoomMenu
          onLoadFailed={() => setMenuOpen(false)}
          newConversation={vm.newConversation === true}
          pushMuted={vm.pushMuted}
          disabled={!vm.online || !vm.macConnected}
          offline={!vm.online}
          onNewConversation={() => void newConversation()}
          onTogglePushMuted={() => void togglePushMuted()}
          onDismiss={() => setMenuOpen(false)}
        />
      ) : null}
      {renameOpen ? <RenameSheet title={vm.room.title} onSave={rename} onDismiss={() => setRenameOpen(false)} onLoadFailed={() => setRenameOpen(false)} /> : null}
      {usageOpen && usage ? (
        <ContextUsageSheet
          onLoadFailed={() => setUsageOpen(false)}
          usage={usage}
          state={vm.session ? compactionState(vm.session.status, vm.session.lastSummary) : "unavailable"}
          onCompact={() => void compact()}
          onDismiss={() => setUsageOpen(false)}
        />
      ) : null}
      {stopSheet ? <StopChoiceSheet choice={stopSheet} onStop={(scope) => void abort(scope)} onDismiss={() => setStopSheet(null)} /> : null}
    </div>
  );
}

/** The work panel (and its diff reader) arrives on first use; the service worker precaches the chunk. */
const WorkPanel = lazyComponent<WorkPanelProps>(() => import("./WorkPanel").then((module) => module.WorkPanel));

type ToolHistorySheetModule = typeof import("./ToolHistorySheet");
let toolHistorySheet: Promise<ToolHistorySheetModule> | undefined;
let loadedToolHistorySheet: ToolHistorySheetModule | undefined;

/** The sheet's code arrives on first use, so the first load does not carry it; the service worker precaches the chunk. */
function ToolHistorySheetLoader({ onLoadFailed, ...props }: ToolHistorySheetProps & { onLoadFailed: () => void }): JSX.Element | null {
  const [module, setModule] = useState(loadedToolHistorySheet);
  useEffect(() => {
    if (module) return;
    let cancelled = false;
    toolHistorySheet ??= import("./ToolHistorySheet").then((loaded) => (loadedToolHistorySheet = loaded));
    toolHistorySheet.then(
      (loaded) => {
        if (!cancelled) setModule(loaded);
      },
      () => {
        // A chunk that could not load (offline before it was ever cached) is asked again on the next tap; the room says so.
        toolHistorySheet = undefined;
        if (!cancelled) onLoadFailed();
      },
    );
    return () => {
      cancelled = true;
    };
  }, [module]);
  return module ? <module.ToolHistorySheet {...props} /> : null;
}

interface Opening {
  roomId: string;
  /** The opening position is known (from the Mac's current snapshot). */
  decided: boolean;
  anchorId?: string;
  /** The room has scrolled to it, or left it alone; from here on reading is recorded. */
  applied: boolean;
  readerMoved: boolean;
  /** Applied while the markdown renderer had not arrived, so the bubbles were plain text and grow when it does. */
  openedPlain?: boolean;
}

const NO_PENDING: readonly PendingSend[] = [];
const NO_RECONCILIATION: PendingReconciliation = { kept: NO_PENDING, visible: [] };
const NO_MESSAGES: readonly PickySessionMessage[] = [];
let pendingCounter = 0;

function withRoomPending(
  all: ReadonlyMap<string, readonly PendingSend[]>,
  roomId: string,
  change: (list: readonly PendingSend[]) => readonly PendingSend[],
): ReadonlyMap<string, readonly PendingSend[]> {
  const before = all.get(roomId) ?? NO_PENDING;
  const after = change(before);
  if (after === before || (after.length === before.length && after.every((sent, index) => sent === before[index]))) return all;
  const next = new Map(all);
  if (after.length === 0) next.delete(roomId);
  else next.set(roomId, after);
  return next;
}

function questionElement(scroll: HTMLDivElement | null, questionId: string | undefined): HTMLElement | null {
  if (!scroll || !questionId) return null;
  const bubbles = scroll.querySelectorAll<HTMLElement>("[data-question-id]");
  for (const bubble of Array.from(bubbles)) {
    if (bubble.dataset.questionId === questionId) return bubble;
  }
  return null;
}

function questionTitle(request: PickyExtensionUiRequest): string {
  const first = request.questions?.[0];
  return request.title ?? request.prompt ?? first?.prompt ?? first?.label ?? "";
}

/**
 * Whether the waiting question's bubble is out of the transcript's view. The
 * signature re-runs the lookup after the transcript redraws, so the bar also
 * appears for a question that arrives while the user is reading older messages.
 */
function useOffscreenQuestion(questionId: string | undefined, scroll: RefObject<HTMLDivElement | null>, signature: string): boolean {
  const [offscreen, setOffscreen] = useState(false);
  useEffect(() => {
    const root = scroll.current;
    const target = questionElement(root, questionId);
    if (!root || !target || typeof IntersectionObserver === "undefined") {
      setOffscreen(false);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (entry) setOffscreen(!entry.isIntersecting);
      },
      // A question peeking over the bottom edge is not answerable yet, so the
      // last 64px of the transcript do not count as "in view".
      { root, threshold: 0, rootMargin: "0px 0px -64px 0px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questionId, signature]);
  return questionId === undefined ? false : offscreen;
}

/** Wall clock for elapsed times and a retry countdown; it only ticks while something is actually live. */
function useNow(active: boolean, retryAt: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    // A retry that just arrived counts from now, not from the last tick.
    setNow(Date.now());
    return startPresenceClock(setNow, retryAt);
  }, [active, retryAt]);
  return now;
}

function isLive(status: string): boolean {
  return status === "running" || status === "queued";
}

/**
 * Changes that should pull the view to the newest row. The revision covers every
 * projected mutation; the main room has no revision, so its transcript length
 * and activity stand in.
 */
function conversationSignature(vm: RoomViewProps["vm"]): string {
  // A Task or question that starts joins the end of the conversation like a message
  // does (the list itself is bounded, so its length can stay the same). A question
  // that starts or stops waiting re-runs the pinned bar's lookup.
  if (vm.main) {
    const main = vm.main;
    const last = mainTimeline(main).at(-1)?.key ?? "";
    return `main:${main.messages.length}:${main.busy}:${main.pendingQuestion?.id ?? ""}:${last}:${waitingDecision(main)?.id ?? ""}`;
  }
  return `session:${vm.session?.revision ?? 0}:${(vm.session?.messages ?? []).length}`;
}
