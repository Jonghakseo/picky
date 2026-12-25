/**
 * The rewind sheet: where a conversation goes back to.
 *
 * Source: `PickyRewindPickerView` and `PickyRewindPickerPresentation` (Picky/HUD/Conversation/). Each row is a message the user
 * sent or the answer that closed a turn. Picking an answer keeps the conversation up to it; picking a message sends it back to
 * the input box. The wording and the effect of a selection live in `policy/rewind.ts`.
 *
 * The room opens it for a Pickle that has a Pi session file (`session.piSessionFilePath`), the Mac's `canRewind`. It owns no
 * room state: the message that goes back to the input box leaves through `onRestoreText`, and a rewind that can be undone leaves
 * through `onRewound`, for the room to show `RewindUndoRow`.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { Fragment } from "preact";
import type { JSX } from "preact";

import type { PickyAgentSession } from "@src/protocol";
import type { RoomActions } from "./contract";
import { locale, t } from "./i18n";
import { PickyMark } from "../icons";
import { PickleGlyph } from "./icons";
import {
  parseRewindOutcome,
  parseRewindTargets,
  rewindDisplayText,
  rewindImageCountText,
  rewindPresentation,
  rewindRelativeTime,
  rewindRoleLabel,
  rewindSelectionMoved,
  rewindShowsImageChip,
  rewindShowsPlaceholder,
  rewindSummaryText,
  type RewindRowState,
  type RewindTarget,
  type RewindUndoNotice,
} from "./policy/rewind";
import { useDialog } from "../use-dialog";
import "./styles/work-parity.css";

export interface RewindSheetProps {
  sessionId: string;
  /** The Picky room: its replies carry Picky's face instead of the Pickle glyph. */
  picky?: boolean;
  session?: PickyAgentSession;
  actions: RoomActions;
  onDismiss: () => void;
  /** The message that went back to the input box. The room adds it to what the user was already writing. */
  onRestoreText: (text: string) => void;
  /** The rewind can be undone for now: the room shows `RewindUndoRow` with this notice. */
  onRewound?: (notice: RewindUndoNotice) => void;
  /** On a desktop the list has the keyboard from the start, and Return on the chosen row goes back to it. */
  keyboard?: boolean;
}

type Loaded = { state: "loading" } | { state: "failed"; offline: boolean } | { state: "ready"; targets: RewindTarget[] };

export function RewindSheet({ sessionId, picky = false, session, actions, onDismiss, onRestoreText, onRewound, keyboard = false }: RewindSheetProps): JSX.Element {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const dialog = useDialog<HTMLDivElement>({ onDismiss, initialFocus: ".rewind-actions .q-btn.is-secondary" });

  useEffect(() => {
    let cancelled = false;
    void actions.query({ type: "session.rewindTargets", sessionId }).then((result) => {
      if (cancelled) return;
      setLoaded(
        result.ok
          ? { state: "ready", targets: parseRewindTargets(result.data) }
          : { state: "failed", offline: result.error.code === "macOffline" },
      );
    });
    return () => {
      cancelled = true;
    };
    // `actions` is rebuilt each render by the shell; the session is the identity here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // Opens on the newest rows: that is where nearly every rewind happens.
  useEffect(() => {
    const body = bodyRef.current;
    if (loaded.state === "ready" && body) body.scrollTop = body.scrollHeight;
    if (loaded.state === "ready" && keyboard) [...(body?.querySelectorAll<HTMLElement>(".rewind-row:not(:disabled)") ?? [])].at(-1)?.focus({ preventScroll: true });
  }, [loaded.state]);

  const targets = loaded.state === "ready" ? loaded.targets : [];
  const presentation = rewindPresentation(targets, selectedId);

  const select = (entryId: string | undefined, focus = false): void => {
    if (!entryId) return;
    setSelectedId(entryId);
    setFailure(null);
    if (!focus) return;
    const row = bodyRef.current?.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(entryId)}"]`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView?.({ block: "nearest" });
  };

  const onListKeyDown = (event: KeyboardEvent): void => {
    if (keyboard && event.key === "Enter" && presentation.selectedId !== undefined && (event.target as HTMLElement).dataset.entryId === presentation.selectedId) {
      event.preventDefault();
      void confirm();
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    select(rewindSelectionMoved(targets, presentation.selectedId, event.key === "ArrowUp" ? -1 : 1), true);
  };

  const confirm = async (): Promise<void> => {
    const entryId = presentation.selectedId;
    if (!entryId || submitting) return;
    setSubmitting(true);
    setFailure(null);
    const result = await actions.command({ type: "session.rewind", sessionId, entryId });
    if (!result.ok) {
      setSubmitting(false);
      setFailure(result.error.code === "macOffline" ? t("remote.mac.offline.title") : t("hud.actionFailure.rewind"));
      actions.feedback?.("error");
      return;
    }
    const outcome = parseRewindOutcome(result.data, presentation.removedUserMessageCount);
    if (outcome.editorText) onRestoreText(outcome.editorText);
    if (outcome.notice) onRewound?.(outcome.notice);
    actions.feedback?.("success");
    onDismiss();
  };

  const now = Date.now();
  const lang = locale();
  const ready = loaded.state === "ready" && targets.length > 0;

  return (
    <div class="sheet-backdrop rewind-sheet" onClick={onDismiss}>
      <div
        class="sheet-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t("hud.rewind.title")}
        aria-busy={loaded.state === "loading" || submitting}
        ref={dialog}
        onClick={(event: MouseEvent) => event.stopPropagation()}
      >
        <div class="sheet-head">
          <span class="sheet-title">{t("hud.rewind.title")}</span>
          <button class="sheet-close" type="button" onClick={onDismiss}>
            <span aria-hidden="true">✕</span>
            <span class="sr-only">{t("common.close")}</span>
          </button>
        </div>
        <div class="rewind-head">
          {session?.title ? <span class="rewind-session">{session.title}</span> : null}
          <span class="rewind-intro">{t("hud.rewind.intro")}</span>
        </div>
        <div class="sheet-body" ref={bodyRef}>
          {loaded.state === "loading" ? <div class="rewind-message" role="status">{t("remote.room.rewind.loading")}</div> : null}
          {loaded.state === "failed" ? (
            <div class="rewind-message is-error" role="alert">
              {loaded.offline ? t("remote.mac.offline.title") : t("remote.room.rewind.loadFailed")}
            </div>
          ) : null}
          {loaded.state === "ready" && targets.length === 0 ? <div class="rewind-message">{t("hud.rewind.empty")}</div> : null}
          {ready ? (
            <div class="rewind-list" role="group" aria-label={t("hud.rewind.title")} onKeyDown={onListKeyDown}>
              {targets.map((target, index) => {
                const state = presentation.rowStates[index] ?? "normal";
                const divider = presentation.divider;
                return (
                  <Fragment key={target.entryId}>
                    {divider?.placement === "above" && divider.entryId === target.entryId ? <KeptDivider /> : null}
                    <RewindRow
                      target={target}
                      picky={picky}
                      state={state}
                      createdAtText={rewindRelativeTime(target.createdAt, now, lang)}
                      onSelect={() => select(target.entryId)}
                    />
                    {divider?.placement === "below" && divider.entryId === target.entryId ? <KeptDivider /> : null}
                  </Fragment>
                );
              })}
            </div>
          ) : null}
        </div>
        {ready ? (
          <div class="rewind-footer">
            <span class={presentation.mode === "none" ? "is-none" : undefined}>{rewindSummaryText(presentation.summary)}</span>
            <span class="is-hint">{t("hud.rewind.undoHint")}</span>
          </div>
        ) : null}
        {failure ? (
          <div class="rewind-failure" role="alert">
            {failure}
          </div>
        ) : null}
        <div class="rewind-actions">
          <button class="q-btn is-secondary" type="button" onClick={onDismiss}>
            {t("hud.rewind.cancel")}
          </button>
          <button class="q-btn is-primary" type="button" disabled={presentation.mode === "none" || submitting} onClick={() => void confirm()}>
            {t(presentation.confirmTitleKey)}
          </button>
        </div>
      </div>
    </div>
  );
}

function KeptDivider(): JSX.Element {
  return (
    <div class="rewind-divider" aria-hidden="true">
      {t("hud.rewind.keptDivider")}
    </div>
  );
}

function PersonGlyph(): JSX.Element {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
      <circle cx="8" cy="5" r="3" />
      <path d="M2.5 14c0-3 2.5-5 5.5-5s5.5 2 5.5 5z" />
    </svg>
  );
}

/** One bubble in the list. The label under the text names the speaker too, so the bubble color is never the only cue. */
function RewindRow({
  target,
  picky,
  state,
  createdAtText,
  onSelect,
}: {
  target: RewindTarget;
  picky: boolean;
  state: RewindRowState;
  createdAtText: string | undefined;
  onSelect: () => void;
}): JSX.Element {
  const isUser = target.role === "user";
  const text = rewindDisplayText(target);
  const meta = [rewindRoleLabel(target), createdAtText].filter((part): part is string => Boolean(part)).join(" · ");
  const label = [
    meta,
    text,
    state === "chosen" ? t(isUser ? "hud.rewind.badge.backToInput" : "hud.rewind.a11y.keptUpToHere") : "",
    state === "removed" ? t("hud.rewind.badge.removed") : "",
    state === "current" ? t("hud.rewind.currentPosition") : "",
  ]
    .filter((part) => part !== "")
    .join(", ");
  return (
    <button
      class={`rewind-row is-${isUser ? "user" : "assistant"} is-${state}`}
      type="button"
      data-entry-id={target.entryId}
      aria-pressed={state === "chosen"}
      aria-label={label}
      disabled={state === "current"}
      title={target.detail}
      onClick={onSelect}
    >
      <span class="rewind-role" aria-hidden="true">
        {isUser ? <PersonGlyph /> : picky ? <PickyMark size={12} /> : <PickleGlyph size={12} />}
      </span>
      <span class="rewind-bubble">
        <span class={`rewind-text${rewindShowsPlaceholder(target) ? " is-placeholder" : ""}`}>{text}</span>
        <span class="rewind-meta" aria-hidden="true">
          <span>{meta}</span>
          {rewindShowsImageChip(target) ? <span class="rewind-badge">{rewindImageCountText(target.imageCount ?? 0)}</span> : null}
          {state === "removed" ? <span class="rewind-badge">{t("hud.rewind.badge.removed")}</span> : null}
          {state === "chosen" && isUser ? <span class="rewind-badge">{t("hud.rewind.badge.backToInput")}</span> : null}
          {state === "current" ? <span class="rewind-badge">{t("hud.rewind.currentPosition")}</span> : null}
        </span>
      </span>
    </button>
  );
}
