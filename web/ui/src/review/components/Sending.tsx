/** The bar under the viewer and the sheet that sends the review. Ports from PickyReviewWindowView.swift and PickyReviewSending.swift. */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { hudTokens } from "../../desktop/tokens/hud";
import { counted, t, versionedAnchorLabel } from "../copy";
import { canSend, sendBar, type SendState } from "../model/message";
import type { ReviewComment } from "../model/types";
import { TextButton } from "./controls";
import { ReviewIcon } from "./ReviewIcon";

export function SendBar({ pendingCount, overallNote, sendState, onOpen }: { pendingCount: number; overallNote: string; sendState: SendState; onOpen: () => void }): JSX.Element {
  const { status, action } = sendBar(pendingCount, overallNote.trim() !== "", sendState);
  const text = status.kind === "hint" ? t("hud.review.hint") : status.kind === "failed" ? t("hud.review.send.failed", status.text) : status.text;
  return (
    <footer class="rv-send-bar">
      <span class="rv-send-status" data-status={status.kind} title={status.kind === "summary" ? undefined : text} role={status.kind === "failed" ? "alert" : undefined}>
        <ReviewIcon name={status.kind === "failed" ? "exclamationmark.circle" : "text.bubble"} size={16} /><span>{text}</span>
      </span>
      {action.kind === "send"
        ? <button type="button" class="rv-send" disabled={!action.isEnabled} title={t("hud.review.send.help")} onClick={onOpen}><ReviewIcon name="arrow.up" size={14} />{t("hud.review.send")}</button>
        : <TextButton quiet title={t("hud.review.send.help")} onClick={onOpen}>{t("hud.review.send.overallOnly")}</TextButton>}
    </footer>
  );
}

const { rowsWithoutScrolling, listHeight } = hudTokens.reviewSendSheet;

export interface SendSheetProps {
  /** Unsent comments of every scope, in writing order: nothing is sent unseen. */
  readonly pending: readonly ReviewComment[];
  readonly overallNote: string;
  readonly sendState: SendState;
  readonly isPickleRunning: boolean;
  readonly shortHash: (hash: string) => string;
  /** The exact text the Pickle would get with this note. */
  readonly message: (note: string) => string | undefined;
  readonly onNote: (note: string) => void;
  readonly onDelete: (id: string) => void;
  readonly onSend: (note: string) => void;
  readonly onClose: () => void;
}

/**
 * The note lives here while it is typed and reaches the page 300 ms after typing pauses, before a send, and when the sheet
 * closes. A note the page changes by itself (cleared after delivery) comes back unless newer typing is still on its way.
 */
function useNote(overallNote: string, onNote: (note: string) => void): { note: string; type: (note: string) => void; push: () => void } {
  const [note, setNote] = useState(overallNote);
  const held = useRef({ note, synced: overallNote, timer: undefined as ReturnType<typeof setTimeout> | undefined });
  const push = (): void => {
    const state = held.current;
    clearTimeout(state.timer);
    if (state.note === state.synced) return;
    state.synced = state.note;
    onNote(state.note);
  };
  const latest = useRef(push);
  latest.current = push;
  useEffect(() => {
    const flush = (): void => latest.current();
    // A window that closes or reloads takes the pending words with it unless they go now, and one that is left may be closed next.
    for (const event of ["pagehide", "blur"]) addEventListener(event, flush);
    return () => {
      for (const event of ["pagehide", "blur"]) removeEventListener(event, flush);
      flush();
    };
  }, []);
  useEffect(() => {
    const state = held.current;
    if (overallNote === state.synced) return;
    const hasNewerTyping = state.note !== state.synced;
    state.synced = overallNote;
    if (hasNewerTyping) return;
    state.note = overallNote;
    setNote(overallNote);
  }, [overallNote]);
  return {
    note, push,
    type(next) {
      held.current.note = next;
      setNote(next);
      clearTimeout(held.current.timer);
      held.current.timer = setTimeout(() => latest.current(), hudTokens.reviewOverallNoteEditor.pushDelay);
    },
  };
}

export function SendSheet(props: SendSheetProps): JSX.Element {
  const { pending, sendState, onClose } = props;
  const { note, type, push } = useNote(props.overallNote, props.onNote);
  const [showsMessage, setShowsMessage] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const sheet = useRef<HTMLDialogElement>(null);
  const isSending = sendState.kind === "sending";
  const isReady = canSend(pending.length, note, sendState);

  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    sheet.current!.showModal();
    // Opened to write an overall comment: start in the box.
    (pending.length === 0 ? box.current : sheet.current)?.focus();
    return () => before?.focus?.({ preventScroll: true });
  }, []);
  // The box is as tall as its text, between 3 and 8 lines; CSS holds the limits.
  useLayoutEffect(() => {
    box.current!.style.height = "0";
    box.current!.style.height = `${box.current!.scrollHeight + 2}px`;
  }, [note]);

  const send = (): void => {
    if (!isReady) return;
    push();
    props.onSend(note);
  };
  const typed = (event: KeyboardEvent): void => {
    if (event.isComposing || event.key !== "Enter") return;
    const isCommand = event.ctrlKey || event.metaKey;
    // Return starts a line in the box and sends everywhere else, except on a control that has its own meaning for it.
    if (event.target === box.current ? !isCommand : (event.target as Element).closest("button, summary")) return;
    event.preventDefault();
    send();
  };
  return (
    <dialog class="rv-sheet" ref={sheet} aria-label={t("hud.review.send.confirm.title")} onKeyDown={typed} onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <h2>{t("hud.review.send.confirm.title")}</h2>
      <p>{t(props.isPickleRunning ? "hud.review.send.confirm.running" : "hud.review.send.confirm.idle")}</p>
      {pending.length > 0 && <>
        <h3>{counted.commentsHeading(pending.length)}</h3>
        <ul class="rv-sheet-comments" style={pending.length > rowsWithoutScrolling ? { height: `${listHeight}px` } : {}}>
          {pending.map((comment) => {
            const lines = versionedAnchorLabel(comment.anchor, props.shortHash);
            return (
              <li key={comment.id}>
                <div><strong>{comment.anchor.path}</strong><span>{lines}</span><p>{comment.text}</p></div>
                <TextButton quiet label={t("hud.review.send.confirm.delete.accessibilityLabel", comment.anchor.path, lines)} onClick={() => props.onDelete(comment.id)}>{t("hud.review.comment.delete")}</TextButton>
              </li>
            );
          })}
        </ul>
      </>}
      <h3>{t("hud.review.send.confirm.overallHeading")}</h3>
      <textarea ref={box} value={note} disabled={isSending} aria-label={t("hud.review.send.confirm.overallHeading")} spellcheck={false} onInput={(event) => type(event.currentTarget.value)} />
      <details open={showsMessage} onToggle={(event) => setShowsMessage(event.currentTarget.open)}>
        <summary><ReviewIcon name="chevron.right" size={12} />{t("hud.review.send.confirm.showMessage")}</summary>
        {showsMessage && <pre>{props.message(note)}</pre>}
      </details>
      {sendState.kind === "failed" && <p class="rv-sheet-error" role="alert">{t("hud.review.send.failed", sendState.message)}</p>}
      <div class="rv-sheet-buttons">
        <button type="button" class="rv-sheet-button" onClick={onClose}>{t("hud.review.draft.cancel")}</button>
        <button type="button" class="rv-sheet-button" data-primary disabled={!isReady} onClick={send}>{pending.length > 0 ? counted.sendComments(pending.length) : t("hud.review.send.confirm.overall")}</button>
      </div>
    </dialog>
  );
}
