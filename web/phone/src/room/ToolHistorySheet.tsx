/**
 * What the Pickle ran, as a sheet: the calls of one activity block, or of the current request while it runs, and one
 * call's saved input and output.
 *
 * Sources: the Mac's tool history list (`PickyToolHistoryEntryView`) for the rows, the tool call side panel
 * (`PickyToolCallPanelView`) for one call, and the work process panel (`PickyWorkProcessPanelModel`) for a running
 * request, which follows the Pickle while the sheet is open. The phone draws everything as plain text: an output that
 * holds HTML is shown as its characters, never as markup.
 *
 * The calls and their text live in this component only. Nothing is written to the saved copy, `localStorage` or a cache,
 * and closing the sheet drops it (docs/remote-pwa-implementation.md 4, "Tool history").
 *
 * Loaded on first use (`ToolHistorySheetLoader` in RoomView), so the first load does not carry it. Its stylesheet
 * (`styles/tool-history.css`) is imported by RoomView: the build links only the entry's stylesheet.
 */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

import type { PickyAgentSession } from "@src/protocol";
import type { RemoteQuery } from "@src/remote/protocol";
import type { RoomActions } from "@ui/room/contract";
import { CodeBlock } from "./markdown/CodeBlock";
import { DrawerResizeHandle } from "./DrawerResize";
import { t } from "@ui/room/i18n";
import { Checkmark, ChevronLeft, ChevronRight, QuestionCircle, Terminal } from "./icons";
import { DocText, EllipsisCircle, Globe, MagnifyingGlass, Pencil, Wrench, XmarkCircle } from "./tool-icons";
import { currentTurnRange, type ToolHistoryRange } from "@ui/room/policy/tool-history-scope";
import {
  detailState,
  durationText,
  inputText,
  parseToolHistory,
  type DetailNote,
  type DetailState,
  type ParsedToolHistory,
  type ToolHistoryIcon,
  type ToolHistoryRow,
} from "@ui/room/policy/tool-history";
import { useBackLayer, useDialog } from "@ui/use-dialog";

/** Which calls the sheet shows: one activity summary's block (its range named by the row), or the request under way. */
export type ToolHistoryRequest = { kind: "activity"; range: ToolHistoryRange; label: string } | { kind: "currentTurn" };

/**
 * The shortest time between two list questions while the request runs. The room's frames say a call started or ended;
 * the list is asked again at most this often, never per frame.
 */
export const TOOL_HISTORY_REFRESH_MS = 1_500;
/** A finished call's output can reach the session file a moment after the call ends (`PickyToolCallLoadPolicy`). */
const PENDING_RETRY_MS = 1_000;
const PENDING_RETRY_LIMIT = 3;

export interface ToolHistorySheetProps {
  sessionId: string;
  session?: PickyAgentSession;
  request: ToolHistoryRequest;
  actions: Pick<RoomActions, "query" | "openFile">;
  /** The phone's socket is open. */
  online: boolean;
  /** The Mac is connected to the gateway. */
  macConnected: boolean;
  onDismiss: () => void;
  /** The wide layout's drawer, whose left edge sets its width (DrawerResize.tsx). */
  resizable?: boolean;
}

type ListState = { kind: "loading" } | { kind: "ready"; history: ParsedToolHistory } | { kind: "failed"; reason: "deviceOffline" | "failed" };

export function ToolHistorySheet({ sessionId, session, request, actions, online, macConnected, onDismiss, resizable = false }: ToolHistorySheetProps): JSX.Element {
  const [list, setList] = useState<ListState>({ kind: "loading" });
  // "Retry" after a failed list asks again at once.
  const [retries, setRetries] = useState(0);
  // The open call as it was last listed: a newer list without it (the next request started) keeps it on screen.
  const [selection, setSelection] = useState<ToolHistoryRow | null>(null);
  const selectedId = selection?.id ?? null;
  // Esc on a call goes back to the list first, as a sub-page of the other sheets does; on the list it closes the sheet.
  const dialog = useDialog<HTMLDivElement>({ onDismiss: () => (selectedId ? back() : onDismiss()) });
  const returnTo = useRef<string | null>(null);
  const back = (): void => {
    returnTo.current = selectedId;
    setSelection(null);
  };
  // An open call is a step of its own for the phone's back: back returns to the list, then closes the sheet.
  useBackLayer(selectedId !== null, () => back());
  // A call opens with focus on its back button (the row that had it is gone); back on the list, focus goes to the call
  // that was open, so a keyboard keeps its place.
  useEffect(() => {
    if (selectedId !== null) {
      dialog.current?.querySelector<HTMLElement>(".tool-back")?.focus({ preventScroll: true });
      return;
    }
    if (returnTo.current === null) return;
    const id = returnTo.current;
    returnTo.current = null;
    [...(dialog.current?.querySelectorAll<HTMLElement>(".tool-row") ?? [])].find((row) => row.dataset.toolId === id)?.focus({ preventScroll: false });
  }, [selectedId]);
  const live = request.kind === "currentTurn";

  // An activity block is fixed once its summary is written; the request under way is read again as it grows.
  const range = request.kind === "activity" ? request.range : currentTurnRange(session?.messages ?? []);
  const rangeKey = `${range.start ?? ""}|${range.end ?? ""}`;

  // What moves the list of a running request: a call started or ended (the room keeps the running calls and the last one).
  const tools = session?.tools ?? [];
  const last = tools.at(-1);
  const signature = live ? `${rangeKey}|${tools.length}|${last?.toolCallId ?? ""}|${last?.status ?? ""}|${session?.status ?? ""}` : rangeKey;

  const latest = useRef({ actions, sessionId, range, online });
  latest.current = { actions, sessionId, range, online };
  const lastAsked = useRef(0);
  const inFlight = useRef(false);
  // Bumped when the phone comes back online: a question sent on the socket that dropped may never be answered (the store
  // waits 30 s for it), so it no longer holds the next one back and its late answer is dropped.
  const generation = useRef(0);
  const again = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  useEffect(() => {
    const ask = async (): Promise<void> => {
      timer.current = null;
      if (inFlight.current) {
        again.current = true;
        return;
      }
      const { actions: current, sessionId: room, range: asked, online: reachable } = latest.current;
      if (!reachable) {
        setList((held) => (held.kind === "ready" ? held : { kind: "failed", reason: "deviceOffline" }));
        return;
      }
      inFlight.current = true;
      lastAsked.current = Date.now();
      const mine = generation.current;
      const query: RemoteQuery = { type: "session.toolHistory", sessionId: room, ...(asked.start ? { start: asked.start } : {}), ...(asked.end ? { end: asked.end } : {}) };
      const result = await current.query(query);
      if (!alive.current || mine !== generation.current) return;
      inFlight.current = false;
      if (result.ok) setList({ kind: "ready", history: parseToolHistory(result.data) });
      // A list already on screen stays; the next change asks again.
      else setList((held) => (held.kind === "ready" ? held : { kind: "failed", reason: result.error.code === "timeout" && !latest.current.online ? "deviceOffline" : "failed" }));
      if (again.current) {
        again.current = false;
        schedule();
      }
    };
    const schedule = (): void => {
      if (timer.current !== null) return;
      const wait = Math.max(0, lastAsked.current + TOOL_HISTORY_REFRESH_MS - Date.now());
      timer.current = setTimeout(() => void ask(), wait);
    };
    schedule();
  }, [signature, online, retries]);

  useEffect(() => {
    if (!online) return;
    generation.current += 1;
    inFlight.current = false;
    again.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  const rows = list.kind === "ready" ? list.history.rows : [];
  const selected = selection ? (rows.find((row) => row.id === selection.id) ?? selection) : undefined;
  const heading = live ? t("hud.workProcess.title") : t("remote.room.toolHistory.title");

  return (
    <div class="sheet-backdrop work-sheet tool-sheet" onClick={onDismiss}>
      <div
        class="sheet-panel tool-panel"
        role="dialog"
        aria-modal="true"
        aria-label={heading}
        ref={dialog}
        onClick={(event: MouseEvent) => event.stopPropagation()}
      >
        <div class="sheet-head">
          {selected ? (
            <button class="sheet-close tool-back" type="button" onClick={back}>
              <ChevronLeft size={13} />
              <span class="sr-only">{t("remote.room.toolHistory.back")}</span>
            </button>
          ) : null}
          {selected ? <ToolIcon icon={selected.icon} failed={selected.status === "failed"} /> : null}
          <span class="sheet-title tool-sheet-title">{selected ? selected.title : heading}</span>
          <button class="sheet-close" type="button" onClick={onDismiss}>
            <span aria-hidden="true">✕</span>
            <span class="sr-only">{t("common.close")}</span>
          </button>
        </div>
        <div class="sheet-body tool-body">
          {selected ? (
            <ToolCallDetail key={selected.id} sessionId={sessionId} row={selected} cwd={list.kind === "ready" ? list.history.cwd : undefined} actions={actions} online={online} macConnected={macConnected} />
          ) : (
            <ToolList
              state={list}
              request={request}
              onSelect={setSelection}
              onRetry={() => {
                setList({ kind: "loading" });
                setRetries((count) => count + 1);
              }}
            />
          )}
        </div>
        {/* Last, so a sheet opening puts focus on its own first control. */}
        {resizable ? <DrawerResizeHandle /> : null}
      </div>
    </div>
  );
}

function ToolList({
  state,
  request,
  onSelect,
  onRetry,
}: {
  state: ListState;
  request: ToolHistoryRequest;
  onSelect: (row: ToolHistoryRow) => void;
  onRetry: () => void;
}): JSX.Element {
  if (state.kind === "loading") return <div class="tool-note">{t("remote.room.toolHistory.loading")}</div>;
  if (state.kind === "failed") {
    // Offline asks again by itself once the phone is back; a failed answer waits for this button.
    return state.reason === "deviceOffline" ? (
      <div class="tool-note is-error" role="alert">{t("remote.room.toolHistory.deviceOffline")}</div>
    ) : (
      <div class="tool-failure" role="alert">
        <span class="tool-note is-error">{t("remote.room.toolHistory.failed")}</span>
        <button class="tool-retry" type="button" onClick={onRetry}>
          {t("hud.toolHistory.detail.retry")}
        </button>
      </div>
    );
  }
  const { rows, omitted, toolsIncomplete } = state.history;
  // The gateway holds only the calls since a snapshot left the list out: none of them is "no history".
  if (toolsIncomplete && rows.length === 0) return <div class="tool-note">{t("remote.room.toolHistory.onMac")}</div>;
  const count = rows.length + omitted;
  const summary = [
    request.kind === "activity" ? request.label : t("hud.workProcess.thisRequest"),
    t(count === 1 ? "hud.activity.summary.toolCount.one" : "hud.activity.summary.toolCount.other", count),
  ].join(" · ");
  return (
    <div class="tool-list">
      <div class="tool-summary">{summary}</div>
      {toolsIncomplete ? <div class="tool-note">{t("remote.room.toolHistory.earlierOnMac")}</div> : null}
      {omitted > 0 ? <div class="tool-note">{t(omitted === 1 ? "remote.room.toolHistory.omitted.one" : "remote.room.toolHistory.omitted.other", omitted)}</div> : null}
      {rows.length === 0 ? <div class="tool-note">{t("hud.toolHistory.empty")}</div> : null}
      <ul class="tool-rows">
        {rows.map((row) => (
          <li key={row.id}>
            <button class="tool-row" type="button" data-tool-id={row.id} onClick={() => onSelect(row)}>
              <StatusIcon status={row.status} />
              <span class="tool-row-name" title={row.name}>
                {row.displayName}
              </span>
              <span class="tool-row-title">{row.title}</span>
              {/* Cut from its start like the Mac's `truncationMode(.head)`; the path itself reads left to right. */}
              {row.context ? (
                <span class="tool-row-context">
                  <bdi dir="ltr">{row.context}</bdi>
                </span>
              ) : null}
              <span class="tool-row-trail">
                {row.status === "running" ? <span class="tool-row-running">{t("hud.conversation.status.running")}</span> : <span class="tool-row-duration">{durationText(row.durationMs) ?? ""}</span>}
              </span>
              <ChevronRight size={9} class="tool-row-chevron" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const STATUS_LABEL_KEY = {
  running: "hud.conversation.status.running",
  succeeded: "hud.conversation.status.completed",
  failed: "hud.conversation.status.failed",
} as const;

/** `PickyToolHistoryStatusIcon`: checkmark, `xmark.circle` in the destructive tint, `ellipsis.circle` in the info tint. */
function StatusIcon({ status }: { status: ToolHistoryRow["status"] }): JSX.Element {
  return (
    <span class={`tool-status is-${status}`}>
      {status === "succeeded" ? <Checkmark size={11} /> : status === "failed" ? <XmarkCircle size={11} /> : <EllipsisCircle size={11} />}
      <span class="sr-only">{t(STATUS_LABEL_KEY[status])}</span>
    </span>
  );
}

/** The card's icon (`PickyToolCallCardText.symbol`); a failed call shows `xmark.circle`, as the panel header does. */
function ToolIcon({ icon, failed }: { icon: ToolHistoryIcon; failed: boolean }): JSX.Element {
  const className = `tool-head-icon${failed ? " is-failed" : ""}`;
  if (failed) return <XmarkCircle size={13} class={className} />;
  switch (icon) {
    case "terminal":
      return <Terminal size={13} class={className} />;
    case "read":
      return <DocText size={13} class={className} />;
    case "edit":
    case "write":
      return <Pencil size={13} class={className} />;
    case "search":
      return <MagnifyingGlass size={13} class={className} />;
    case "web":
      return <Globe size={13} class={className} />;
    case "question":
      return <QuestionCircle size={13} class={className} />;
    default:
      return <Wrench size={13} class={className} />;
  }
}

type Part = "arguments" | "result";

function ToolCallDetail({
  sessionId,
  row,
  cwd,
  actions,
  online,
  macConnected,
}: {
  sessionId: string;
  row: ToolHistoryRow;
  cwd: string | undefined;
  actions: Pick<RoomActions, "query" | "openFile">;
  online: boolean;
  macConnected: boolean;
}): JSX.Element {
  const [parts, setParts] = useState<Record<Part, DetailState>>({ arguments: LOADING, result: LOADING });
  const [retries, setRetries] = useState(0);
  // A command typed in the composer (`user-bash-…`) is not in the Pi session file: its preview is all there is.
  const hasOriginal = !row.id.startsWith("user-bash-");
  const running = row.status === "running";

  useEffect(() => {
    let cancelled = false;
    const read = async (part: Part, attempt: number): Promise<void> => {
      if (!hasOriginal) return setPart(part, { kind: "note", note: "unsupported" });
      // A part already read stays while the connection drops; only a part not read yet says why it cannot be.
      if (!online || !macConnected) {
        const note = !online ? "deviceOffline" : "macOffline";
        return setParts((held) => (held[part].kind === "ready" ? held : { ...held, [part]: { kind: "note", note } }));
      }
      const state = detailState(await actions.query({ type: "session.toolDetail", sessionId, toolCallId: row.id, part }));
      if (cancelled) return;
      // A finished call's result can be a moment behind it in the session file: asked again a few times, as on the Mac.
      if (state.kind === "note" && state.note === "pending" && !running && attempt < PENDING_RETRY_LIMIT) {
        setTimeout(() => {
          if (!cancelled) void read(part, attempt + 1);
        }, PENDING_RETRY_MS);
        return;
      }
      setPart(part, state);
    };
    const setPart = (part: Part, state: DetailState): void => {
      if (!cancelled) setParts((held) => ({ ...held, [part]: state }));
    };
    void read("arguments", 0);
    void read("result", 0);
    return () => {
      cancelled = true;
    };
    // The call's status moving on (running to finished) reads its output again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.id, row.status, online, macConnected, retries]);

  const duration = durationText(row.durationMs);
  const retry = (): void => {
    setParts((held) => ({
      arguments: held.arguments.kind === "note" && held.arguments.note === "failed" ? LOADING : held.arguments,
      result: held.result.kind === "note" && held.result.note === "failed" ? LOADING : held.result,
    }));
    setRetries((count) => count + 1);
  };
  return (
    <div class="tool-detail">
      <div class="tool-facts">
        <StatusIcon status={row.status} />
        <span class={`tool-fact is-${row.status}`}>{t(STATUS_LABEL_KEY[row.status])}</span>
        <span class="tool-fact-name" title={row.name}>
          {row.displayName}
        </span>
        {duration ? <span class="tool-fact">{duration}</span> : null}
      </div>
      {row.filePath ? (
        <button class="tool-file" type="button" onClick={() => actions.openFile(row.filePath!)} aria-label={t("remote.room.toolHistory.openFile", row.filePath)}>
          {row.filePath}
        </button>
      ) : cwd && row.icon === "terminal" ? (
        <div class="tool-cwd">{cwd.replace(/^\/Users\/[^/]+(?=\/|$)/, "~")}</div>
      ) : null}
      <DetailSection label={t("hud.toolHistory.detail.arguments")} onRetry={retry} state={parts.arguments} preview={row.argsPreview} previewTruncated={row.previewTruncated} format={(text) => inputText(row, text)} />
      <DetailSection
        label={t(row.icon === "read" ? "hud.toolCall.section.content" : row.icon === "terminal" ? "hud.toolCall.section.output" : "hud.toolCall.section.result")}
        state={parts.result}
        onRetry={retry}
        running={running}
        preview={row.resultPreview}
        previewTruncated={row.previewTruncated}
        format={(text) => text}
      />
    </div>
  );
}

const LOADING: DetailState = { kind: "note", note: "loading" };

const NOTE_KEY: Record<DetailNote, string> = {
  loading: "hud.toolHistory.detail.loading",
  macOffline: "remote.room.toolHistory.macOffline",
  deviceOffline: "remote.room.toolHistory.deviceOffline",
  pending: "hud.toolHistory.detail.pending",
  unsupported: "hud.toolHistory.detail.unsupported",
  sourceChanged: "hud.toolHistory.detail.sourceChanged",
  unavailable: "hud.toolHistory.detail.unavailable",
  failed: "hud.toolHistory.detail.failed",
};

function DetailSection({
  label,
  state,
  running = false,
  onRetry,
  preview,
  previewTruncated,
  format,
}: {
  label: string;
  state: DetailState;
  /** The call is still running: an output not saved yet is expected, and its preview so far is shown without a note. */
  running?: boolean;
  /** Reads the call again after a failed read (the Mac's "Retry"). */
  onRetry: () => void;
  preview: string | undefined;
  previewTruncated: boolean;
  format: (text: string) => string;
}): JSX.Element {
  if (state.kind === "ready") {
    return (
      <section class="tool-section" aria-label={label}>
        <div class="tool-section-label">{label}</div>
        <div class="md tool-text">
          <CodeBlock text={state.text.length > 0 ? format(state.text) : t("hud.toolHistory.detail.empty")} />
        </div>
        {state.attachmentsOmitted ? <div class="tool-note">{t("hud.toolHistory.detail.attachmentsOmitted")}</div> : null}
        {state.truncated ? <div class="tool-note is-truncated">{t("remote.room.toolHistory.truncated")}</div> : null}
      </section>
    );
  }
  // While the original is loading or cannot be read, the stored preview stands in, labelled as one (the Mac's note).
  const showsPreview = state.note !== "loading" && preview !== undefined && preview.length > 0;
  const quiet = running && state.note === "pending";
  return (
    <section class="tool-section" aria-label={label}>
      <div class="tool-section-label">{label}</div>
      {quiet ? null : (
        <div class={`tool-note${state.note === "loading" ? "" : " is-muted"}`} role={state.note === "loading" ? undefined : "status"}>
          {t(NOTE_KEY[state.note])}
          {state.note === "failed" ? (
            <button class="tool-retry" type="button" onClick={onRetry}>
              {t("hud.toolHistory.detail.retry")}
            </button>
          ) : null}
        </div>
      )}
      {quiet && !showsPreview ? <div class="tool-note is-muted">{t("hud.conversation.status.running")}</div> : null}
      {showsPreview ? (
        <>
          {quiet ? null : <div class="tool-note is-muted">{t(previewTruncated ? "hud.toolHistory.detail.storedPreviewTruncated" : "hud.toolHistory.detail.storedPreview")}</div>}
          <div class="md tool-text">
            <CodeBlock text={format(preview)} />
          </div>
        </>
      ) : null}
    </section>
  );
}
