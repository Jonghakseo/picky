/**
 * The HUD of one display: dock, one conversation card, menus, dialogs and notices in one page (client-architecture, decision 2).
 * Topics say what exists; what belongs to the display (which card is open, minimized, sizes) is kept here.
 */
import { Fragment, type JSX } from "preact";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { t } from "@ui/i18n";
import { dockUnreadBadgeCount } from "@src/remote/status-presentation";
import type { CommandArgs, CommandFailure, CommandName, CommandOutcome, DockEntry, GithubState, PickleFolders, ReportCopy, ShellWindow } from "../../../client-core/src/page/protocol";
import { archiveError as wordsFor, type ArchiveError, type AsyncOutcome } from "@ui/hud-panels/model/archive";
import { ThemeImages } from "@ui/desktop/ThemePicture";
import { ToastSlot, type HudToast } from "@ui/hud-panels/model/notices";
import { ConversationCard, type CardControls, type CardDesk } from "../card/ConversationCard";
import { managedState } from "../card/github/presentation";
import { placeGroup, placeSession } from "../dock/drop";
import { canCompact, canStop, openAfterClick, openAfterCycle, openAfterNumber } from "../dock/interaction";
import { cycleOrder, groupWithId, projectDock, railLayout, railSize, shortcutSessionIds, withCollapse, withPlaceholders, type DockLayout, type Rect } from "../dock/layout";
import type { Anchor, DockModel, WorktreeNotice } from "../dock/model";
import { MinimizedDock, Rail } from "../dock/Rail";
import { MeetingPanel } from "./MeetingPanel";
import { ArchivedPopover } from "./ArchivedPopover";
import { CornerNotices } from "./CornerNotices";
import { useArrivalHover } from "./arrival-hover";
import { ALARM_SNOOZE_MINUTES, dockAlarm, dockMail, firstAlarm, serviceNotice } from "./notices";
import { PanelWindowView, usePanelWindows } from "./Windows";
import { GROUP_COLOR_ORDER, groupAccent, groupColorName, groupName, NO_GROUP_ACCENT, pickleName } from "../dock/text";
import { connectionText } from "../page/connection-text";
import { DOWNLOAD_PAGE } from "../page/service-health";
import type { HudShell } from "../page/shell";
import { topicSignal, type PageSource } from "../page/source";
import { readReport, reportedMessage } from "../report/documents";
import type { ReportDocument } from "@ui/hud-panels/model/report";
import { preferenceStore } from "../report/preferences";
import { dockMetrics, dockSizeKey, orientationOf } from "../tokens";
import { useLook } from "../page/look";
import { isTextSizeAction, nextFontScale, textSize } from "../page/text-size";
import type { DisplayStore } from "./display-state";
import { NewPicklePopover } from "./NewPickle";
import { availableRailLength, cardFrame, clampedAnchor, minimizedButtonOrigin, railFrame, sideAt, toggledSide } from "./placement";
import { Dialog, Menu, RenameDialog, type MenuItem } from "./Popups";
import { actionFailure, actionOf, refusedName, type FailedAction } from "./action-failure";
import { followPlan } from "../card/disclosure";
import { followRequests } from "../card/github/pull-request";
import { prefetchGit } from "../card/git";
import { reportHitShapes } from "./hit-shapes";
import { useShortcuts } from "./shortcuts";
import { useMeetings } from "./use-meetings";

type Popup =
  | { kind: "row" | "group"; id: string; at: Anchor }
  | { kind: "color"; id: string; at: Anchor }
  | { kind: "new"; group: string | undefined; at: Anchor }
  | { kind: "archive"; at: Anchor };

type Question =
  | { kind: "rename" | "removeGroup"; groupId: string }
  | { kind: "archiveWork"; sessionId: string; answer: (mode: "continue" | "stopThenArchive" | undefined) => void }
  | { kind: "stopWork"; sessionId: string }
  /** `stopOf`: a stop that failed. It is no news once that Pickle stopped by itself. */
  | { kind: "failure"; error: ArchiveError; stopOf?: string }
  | { kind: "unopened"; path: string; why: "gone" | "unresolved" | "refused" }
  /** Another Picky's work ends with its Host. */
  | { kind: "stopOtherHost" };

export interface HudPageProps {
  source: PageSource;
  shell: HudShell;
  display: DisplayStore;
  positions: { get(sessionId: string): string | undefined; set(sessionId: string, messageId: string): void };
  locale: "ko" | "en";
  /** Drawings only: a fixed clock, and an expanded dock at rest. */
  recorded?: { now?: number; expanded?: boolean };
}

const point = ({ x, y }: { x: number; y: number }): Anchor => ({ left: x, top: y, right: x, bottom: y });

export function HudPage({ source, shell, display, positions, locale, recorded }: HudPageProps): JSX.Element {
  const topics = useMemo(() => ({ connection: topicSignal(source, "connection"), dock: topicSignal(source, "dock"), ui: topicSignal(source, "ui"), alarms: topicSignal(source, "alarms"), inbox: topicSignal(source, "inbox"), vault: topicSignal(source, "vault"), github: topicSignal(source, "github"), settings: topicSignal(source, "settings") }), []);
  useEffect(() => () => { for (const topic of Object.values(topics)) topic.dispose(); }, []);
  const connection = topics.connection.value.value;
  const dock = topics.dock.value.value;
  const ui = topics.ui.value.value;
  const settings = topics.settings.value.value;
  const { position, preset, collapsed, pinned, cardSize, fontScale: ownScale } = display.state.value;
  const kept = useMemo(() => ({
    text: textSize(source, (failure) => say(failure)),
  }), []);
  useLayoutEffect(() => {
    display.follow(settings);
    for (const setting of Object.values(kept)) setting.follow(settings);
  }, [settings]);
  const fontScale = kept.text.value.value ?? ownScale;
  const { images } = useLook(settings, fontScale);
  const area = shell.workArea.value;
  const metrics = useMemo(() => dockMetrics(preset, fontScale), [preset, fontScale]);

  const [openId, setOpenId] = useState<string | undefined>(undefined);
  /** Asked to open and not in the dock yet: its card opens when it is, and the one that is open stays until then. */
  const [awaited, setAwaited] = useState<{ sessionId: string; created: boolean } | undefined>(undefined);
  const [minimized, setMinimized] = useState(false);
  const [popup, setPopup] = useState<Popup | undefined>(undefined);
  const [question, setQuestion] = useState<Question | undefined>(undefined);
  const [toast, setToast] = useState<HudToast | undefined>(undefined);
  const toasts = useMemo(() => new ToastSlot(setToast), []);
  useEffect(() => () => toasts.close(), []);
  const [worktrees, setWorktrees] = useState<readonly WorktreeNotice[]>([]);
  const [onMeeting, setOnMeeting] = useState(false);
  /** Where no shell opens a window of its own for them. */
  const windows = usePanelWindows(display, area);
  const reading = useMemo(() => preferenceStore(source, topics.settings.value), []);
  const [flashing, setFlashing] = useState<ReadonlySet<string>>(new Set());
  const [showsNumbers, setShowsNumbers] = useState(false);
  const now = useNow(recorded?.now);

  const failed = useCallback((title: string, reason: string) => toasts.show({ id: crypto.randomUUID(), kind: "error", title, reason }), []);
  const say = useCallback((failure: { message: string; uncertain: boolean }, title = t("desktop.toast.failed")) => (failure.uncertain ? failed(t("desktop.toast.uncertain"), t("desktop.toast.uncertain.detail")) : failed(title, failure.message)), []);
  /** Sends a change and says when it failed; what really happened shows in the topics. */
  const change = useCallback(async <N extends CommandName>(name: N, args: CommandArgs<N>): Promise<CommandOutcome<N>> => {
    const outcome = await source.command(name, args);
    const action = actionOf(name);
    if (!outcome.ok) action ? actionFailed(action, outcome.error) : say(outcome.error);
    return outcome;
  }, []);
  /** `submit` of the Mac's dock: without a layout the Host can change nothing is asked, and what comes of it shows in the dock. */
  const changeDock = <N extends CommandName>(name: N, args: CommandArgs<N>): void => { if (topics.dock.value.peek()?.canEdit === true) void source.command(name, args); };
  const changeFolders = <N extends CommandName>(name: N, args: CommandArgs<N>): void => {
    if (topics.dock.value.peek()?.canEditFolders === true) void change(name, args);
    else actionFailed("updateFolderList", { code: "notReady", message: FOLDERS_NOT_READY, uncertain: false });
  };
  const actionFailed = useCallback((action: FailedAction, failure: CommandFailure): void => { const { title, reason } = actionFailure(action, failure); failed(title, reason); }, []);
  const rename = async (sessionId: string, title: string): Promise<void> => {
    const refused = refusedName(title);
    if (refused) return failed(refused.title, refused.reason);
    const outcome = await source.command("session.rename", { sessionId, title });
    if (!outcome.ok) actionFailed("rename", outcome.error);
  };

  const moves = usePendingMoves();
  const entries: DockEntry[] = dock?.entries ?? [];
  const rows = dock?.rows ?? {};
  const layout = moves.apply(withCollapse(entries, collapsed));
  const ids = Object.keys(rows);
  const shown = openId !== undefined && rows[openId] ? openId : undefined;

  /* Cards ------------------------------------------------------------------------------------------------------------------ */

  const requests = useRef({ outstanding: 0, revision: 0 });
  /** Every window of this display shows the same card, so the choice goes through client-core. */
  const showCard = useCallback((next: string | undefined, current: string | undefined): void => {
    setOpenId(next);
    setAwaited(undefined);
    if (next !== undefined) setMinimized(false);
    const sessionId = next ?? current;
    if (sessionId === undefined) return;
    requests.current.outstanding += 1;
    void source.command(next === undefined ? "ui.closeCard" : "ui.openCard", { sessionId, display: shell.display }).finally(() => { requests.current.outstanding -= 1; });
  }, []);
  const request = ui?.cardRequest;
  useEffect(() => {
    if (!request || request.revision === requests.current.revision) return;
    requests.current.revision = request.revision;
    // This page's own requests come back; a later click may already have gone further.
    if (requests.current.outstanding > 0 || (request.display !== undefined && request.display !== shell.display)) return;
    if (request.action === "close") {
      setAwaited((held) => (held?.sessionId === request.sessionId ? undefined : held));
      return setOpenId((held) => (held === request.sessionId ? undefined : held));
    }
    setMinimized(false);
    setAwaited({ sessionId: request.sessionId, created: false });
  }, [request]);
  const arrived = awaited !== undefined && rows[awaited.sessionId] !== undefined;
  useLayoutEffect(() => {
    if (!arrived) return;
    setAwaited(undefined);
    if (awaited.created) showCard(awaited.sessionId, shown);
    else setOpenId(awaited.sessionId);
  }, [arrived, awaited]);
  // Removed or archived: the card goes with it, and does not come back with the Pickle.
  useEffect(() => { if (shown === undefined) setOpenId((held) => (held !== undefined && !rows[held] ? undefined : held)); }, [shown]);
  // Arming a Pickle puts its card away, so the next words can come from another app.
  const armedRevision = useRef<number | undefined>(undefined);
  const armed = ui?.armedTarget ?? undefined;
  useEffect(() => {
    if (!ui) return;
    if (armed && armedRevision.current !== undefined && armed.revision !== armedRevision.current) setOpenId(undefined);
    armedRevision.current = armed?.revision ?? 0;
  }, [ui]);
  // Read while the card is open and the page has the keyboard. The card is not the only way a mark can arrive.
  const focused = useFocused();
  const unread = shown !== undefined && rows[shown]?.unread === true;
  useEffect(() => { if (shown !== undefined && unread && focused && !minimized) void source.command("session.markRead", { sessionId: shown }); }, [shown, unread, focused, minimized]);
  useEffect(() => { if (shown !== undefined) void source.command("session.warm", { sessionId: shown }); }, [shown]);

  useEffect(() => followRequests(source), []);
  const plans = useRef(new Map<string, boolean>());
  useEffect(() => { for (const id of ids) { const { todo } = rows[id]!; followPlan(source, plans.current, id, todo && todo.done === todo.total); } }, [dock?.rows]);
  // A Pickle that completes while this page watches flashes; one that was already done does not.
  const statuses = useRef(new Map<string, string>());
  useEffect(() => {
    const done = ids.filter((id) => rows[id]!.status === "completed" && statuses.current.has(id) && statuses.current.get(id) !== "completed");
    statuses.current = new Map(ids.map((id) => [id, rows[id]!.status]));
    if (done.length > 0) setFlashing((held) => new Set([...held, ...done]));
  }, [dock?.rows]);

  // A card that opens for the first time has its line at once: the folder and the branch's pull request were looked up before.
  useEffect(() => {
    if (connection?.status !== "connected") return;
    for (const id of ids) prefetchGit(source, rows[id]!.cwd, { hasPullRequest: (topics.github.value.peek()?.sessions[id]?.pullRequests.length ?? 0) > 0 });
  }, [connection?.status, ids.map((id) => rows[id]!.cwd ?? "").join("\n")]);

  /* Pickle and group actions ------------------------------------------------------------------------------------------------ */

  /** `isOwn`: the caller says itself why it failed. */
  const archive = useCallback(async (sessionId: string, isOwn = false): Promise<CommandOutcome | "kept"> => {
    let chosen: "continue" | "stopThenArchive" | undefined;
    let outcome = await source.command("session.archive", { sessionId });
    if (!outcome.ok && outcome.error.code === "archive_mode_required") {
      const mode = await new Promise<"continue" | "stopThenArchive" | undefined>((answer) => setQuestion({ kind: "archiveWork", sessionId, answer }));
      if (!mode) return "kept";
      chosen = mode;
      outcome = await source.command("session.archive", { sessionId, mode });
    }
    if (outcome.ok) toasts.show({ id: crypto.randomUUID(), kind: "archived", sessionId, pickleTitle: names.current(sessionId) });
    else if (!isOwn) setQuestion({ kind: "failure", error: archiveError(outcome.error, { kind: "archive", stoppedFirst: chosen === "stopThenArchive" }) });
    return outcome;
  }, []);
  const abort = async (sessionId: string, scope: "response" | "all"): Promise<void> => {
    const outcome = await source.command("session.abort", { sessionId, scope });
    if (!outcome.ok) setQuestion({ kind: "failure", error: archiveError(outcome.error, { kind: "stop" }), stopOf: sessionId });
  };
  const stop = (sessionId: string): void => {
    if (rows[sessionId]?.backgroundWork) setQuestion({ kind: "stopWork", sessionId });
    else void abort(sessionId, "all");
  };
  const failedStop = question?.kind === "failure" ? question.stopOf : undefined;
  const isStopOver = failedStop !== undefined && ["completed", "failed", "cancelled"].includes(rows[failedStop]?.status ?? "cancelled");
  useEffect(() => { if (isStopOver) setQuestion(undefined); }, [isStopOver]);
  const removeGroup = (groupId: string): void => {
    const group = groupWithId(layout, groupId);
    if (group?.memberIds.some((id) => rows[id])) setQuestion({ kind: "removeGroup", groupId });
    else void deleteGroup(groupId);
  };
  const deleteGroup = async (groupId: string): Promise<void> => {
    for (const sessionId of (groupWithId(layout, groupId)?.memberIds ?? []).filter((id) => rows[id])) {
      const outcome = await archive(sessionId, true);
      if (outcome === "kept") return;
      if (!outcome.ok) return actionFailed("archiveGroup", outcome.error);
    }
    // A Host that cannot change the dock is not asked, and one that does not answer comes to the same (`perform` of the Mac's dock).
    const outcome = topics.dock.value.peek()?.canEdit === true ? await source.command("dock.removeGroup", { groupId }) : undefined;
    if (!outcome?.ok) actionFailed("archiveGroup", !outcome || DOCK_AWAY.has(outcome.error.code) ? { code: "notReady", message: DOCK_NOT_READY, uncertain: false } : outcome.error);
  };
  const moveSession = (sessionId: string, destination: Parameters<typeof placeSession>[2]): void => {
    if (dock?.canEdit !== true) return;
    // Refused or unanswered, the row goes back where it was, which says enough.
    moves.hold((held) => placeSession(held, sessionId, destination), source.command("dock.moveSession", { sessionId, ...destination }));
  };

  /* Around the dock --------------------------------------------------------------------------------------------------------- */

  const alarm = firstAlarm(topics.alarms.value.value);
  const mail = dockMail(topics.inbox.value.value, MAIN_AGENT);
  useArrivalHover(source, shell.display, mail !== undefined);
  const service = serviceNotice(connection?.service);
  const groupOf = (sessionId: string) => layout.entries.flatMap((entry) => (entry.kind === "group" && entry.group.memberIds.includes(sessionId) ? [entry.group] : []))[0];
  const names = useRef((_: string): string => "");
  // One without a name keeps the English word the Mac shows.
  names.current = (sessionId) => (rows[sessionId] ? pickleName(rows[sessionId]) : "Session");
  const openWindow = async (window: ShellWindow): Promise<CommandFailure | undefined> => {
    const outcome = await source.command("shell.openWindow", { window });
    return outcome.ok ? undefined : outcome.error;
  };
  const openHub = (page?: string, more: { itemId?: string } = {}): void => void openWindow({ kind: "hub", ...(page ? { page } : {}), ...more }).then((failure) => { if (failure) say(failure, t("desktop.window.failed")); });
  /** A `picky://` address leads inside Picky; every other one to the browser. */
  const openUrl = (url: string): void => {
    if (!/^picky:/i.test(url)) return shell.openExternal(url);
    void source.command("shell.openLink", { url }).then((outcome) => { if (!outcome.ok) say(outcome.error, t("hud.markdownLink.cannotOpen")); });
  };
  const chooseFolder = async (use?: "newPickle"): Promise<string | undefined> => {
    const outcome = await source.command("shell.chooseFolder", use ? { use } : {});
    if (!outcome.ok) say(outcome.error, t("desktop.window.failed"));
    return outcome.ok ? (outcome.value.path ?? undefined) : undefined;
  };
  const copyText = (text: string): void => void source.command("shell.writeClipboard", { text }).then((outcome) => { if (!outcome.ok) void navigator.clipboard?.writeText(text).catch(() => undefined); });
  const unopened = (path: string, failure: CommandFailure): void => setQuestion({ kind: "unopened", path, why: failure.code === "notFound" || failure.code === "fileMissing" ? "gone" : failure.code === "unresolvedPath" ? "unresolved" : "refused" });
  const copies = useRef(new Map<string, ReportCopy>());
  /** Read anew: what the card holds of a long message may be cut. A message that is gone since has the file it was given. */
  const copyOf = async (document: ReportDocument): Promise<ReportCopy | undefined> => {
    const copy = (await readReport(source, { kind: "report", sessionId: document.sessionId, messageId: reportedMessage(document) ?? "" }, locale))?.copy;
    if (copy) copies.current.set(document.id, copy);
    return copy ?? copies.current.get(document.id);
  };
  const desk: CardDesk = {
    area, github: topics.github.value.value, folders: dock?.folders ?? NO_FOLDERS, now, home: shell.home, copyText, openHub: (page, itemId) => openHub(page, itemId === undefined ? {} : { itemId }), onUnopened: unopened, failed, actionFailed,
    preferences: reading.value.value, onPreferences: reading.set,
    openReview: async (sessionId, show) => {
      const failure = await openWindow({ kind: "review", sessionId, ...(show ? { show } : {}) });
      if (failure && failure.code !== "noShell") say(failure, t("desktop.window.failed"));
      return failure?.code !== "noShell";
    },
    openHistory: (sessionId, range) => void openWindow({ kind: "toolHistory", sessionId, ...range }).then((failure) => { if (failure) windows.openHistory(sessionId, range); }),
    openReport: (document, noRoom) => {
      const inPage = (): void => windows.openReport(document, noRoom);
      const messageId = reportedMessage(document);
      if (messageId === undefined) return inPage();
      void openWindow({ kind: "report", sessionId: document.sessionId, messageId, ...(noRoom ? { noRoom } : {}) }).then((failure) => { if (failure) inPage(); });
    },
    keepReport: (document) => void copyOf(document).then((copy) => { if (copy) void source.command("report.keep", copy); }),
    revealReport: async (document) => {
      const copy = await copyOf(document);
      const outcome = copy && await source.command("report.reveal", copy);
      if (!outcome?.ok) failed(t("hud.markdownLink.cannotOpen"), outcome?.error.message ?? t("desktop.report.missing"));
    },
    onUnlinked: (sessionId, repo, number) => void change("github.unlink", { sessionId, repo, number }).then((outcome) => { if (outcome.ok) toasts.show({ id: crypto.randomUUID(), kind: "pullRequestUnlinked", sessionId, repo, number }); }),
  };
  const undo = async (held: HudToast): Promise<void> => {
    toasts.act(held.id);
    if (held.kind === "archived") void change("session.restore", { sessionId: held.sessionId });
    if (held.kind !== "pullRequestUnlinked") return;
    const { sessionId, repo, number } = held;
    const outcome = await source.command("github.relink", { sessionId, repo, number });
    if (!outcome.ok) toasts.show({ id: crypto.randomUUID(), kind: "relinkFailed", sessionId, number, reason: outcome.error.message });
  };
  // The alarm stays where it is when a button did not work: that says enough.
  const snooze = (alarmId: string): void => void source.command("alarm.snooze", { alarmId, minutes: ALARM_SNOOZE_MINUTES });
  const dismissAlarm = (alarmId: string): void => void source.command("alarm.dismiss", { alarmId });
  const openMail = (): void => {
    if (!mail) return;
    openHub("inbox", { itemId: mail.itemId });
    void source.command("inbox.dismissArrival", { itemId: mail.itemId });
  };
  const dismissMail = (): void => { if (mail) void source.command("inbox.dismissArrival", { itemId: mail.itemId }); };
  const meetings = useMeetings({
    source, display: shell.display, fixedNow: recorded?.now, isMinimized: minimized, failed, openHub, openUrl,
    openPickle: (id) => { 
      if (rows[id]) return showCard(id, shown);
      // Archived: its card opens when it is back in the dock.
      void change("session.restore", { sessionId: id }).then((outcome) => { if (outcome.ok) setAwaited({ sessionId: id, created: true }); });
    }, pickleTitle: (id) => (rows[id] ? pickleName(rows[id]) : undefined),
  });
  const meeting = meetings.notice;
  const checkouts = useRef(new Map<string, Promise<boolean>>());
  const isCheckout = (cwd: string): Promise<boolean> => {
    const known = checkouts.current.get(cwd) ?? source.command("repository.query", { cwd, query: { kind: "probe" } }).then((outcome) => {
      const { isGitRepository, root } = (outcome.ok ? outcome.value.document : {}) as { isGitRepository?: boolean; root?: string };
      const same = (path: string): string => path.replace(/[\\/]+$/, "").replaceAll("\\", "/").toLowerCase();
      return isGitRepository === true && root !== undefined && same(root) === same(cwd);
    });
    checkouts.current.set(cwd, known);
    return known;
  };

  const firstFolder = async (): Promise<string | undefined> => {
    for (const cwd of [...(dock?.folders.pinned ?? []), ...(dock?.folders.recent ?? [])]) {
      const outcome = await source.command("repository.query", { cwd, query: { kind: "probe" } });
      if (outcome.ok || outcome.error.code !== "folderMissing") return cwd;
    }
    return undefined;
  };

  const dragFrom = useRef<{ x: number; y: number } | undefined>(undefined);
  const making = worktrees.filter(({ id }) => !rows[id]);
  const rail = railLayout(projectDock(withPlaceholders(layout, making), [...ids, ...making.map(({ id }) => id)]), position.side, metrics, availableRailLength(area, position), { alarm: alarm !== undefined, mail: mail !== undefined, meeting: meeting?.needsDetailLine ? "tall" : meeting !== undefined });
  const size = railSize(position.side, metrics, rail.railLength);
  const frame = railFrame(area, position, size);
  const dragDock = (delta: { x: number; y: number }, ended: boolean): void => {
    const vertical = orientationOf(position.side) === "vertical";
    dragFrom.current ??= { x: frame.x + frame.width / 2, y: frame.y };
    const from = dragFrom.current;
    if (ended) dragFrom.current = undefined;
    const side = vertical ? sideAt(from.x + delta.x, area.width, position.side) : sideAt(from.y + frame.height / 2 + delta.y, area.height, position.side);
    const anchorPercent = vertical ? clampedAnchor(((from.y + delta.y) / area.height) * 100, area.height, metrics.listWidth) : position.anchorPercent;
    if (side !== position.side || anchorPercent !== position.anchorPercent) display.update({ position: { side, anchorPercent } });
  };

  const model: DockModel = {
    layout, rows, metrics, side: position.side, available: availableRailLength(area, position), flashing, pinned, showsNumbers, now, locale,
    canEdit: dock?.canEdit === true,
    ...(shown === undefined ? {} : { openId: shown }),
    ...(popup?.kind === "row" ? { menuId: popup.id } : {}),
    ...(armed ? { armed } : {}),
    worktrees: making,
    managed: managedOf(topics.github.value.value),
    ...(alarm ? { alarm: dockAlarm(alarm) } : {}),
    ...(mail ? { mail } : {}),
    ...(meeting ? { meeting } : {}),
  };

  const cardControls = useRef<CardControls | undefined>(undefined);
  useShortcuts({
    showNumbers: (on) => setShowsNumbers(on && !minimized),
    run: (action, { editing, number }) => {
      if (action === "escape" && !minimized && question === undefined && cardControls.current?.closePanel()) return true;
      if (isTextSizeAction(action)) {
        if (kept.text.value.peek() === undefined) display.update({ fontScale: nextFontScale(fontScale, action) });
        else kept.text.change(action);
        return true;
      }
      if (minimized || question !== undefined) return false;
      const inLayer = document.activeElement?.closest("[role=dialog], [role=menu]") !== null && document.activeElement !== document.body;
      switch (action) {
        case "openNumber": showCard(openAfterNumber(shown, shortcutSessionIds(projectDock(layout, ids)), number ?? 0), shown); return true;
        case "openNext": showCard(openAfterCycle(shown, cycleOrder(layout, ids), 1), shown); return true;
        case "openPrevious": showCard(openAfterCycle(shown, cycleOrder(layout, ids), -1), shown); return true;
        default: break;
      }
      if (shown === undefined) return false;
      const { status: now } = rows[shown]!;
      switch (action) {
        case "closeCard": showCard(undefined, shown); return true;
        case "escape":
          if (inLayer) return false;
          if (now === "running" || now === "queued" || now === "blocked") stop(shown);
          // The composer keeps the card: Esc there only ever stops the run.
          else if (!editing) showCard(undefined, shown);
          else return false;
          return true;
        case "focusComposer":
          if (editing || document.activeElement !== document.body) return false;
          cardControls.current?.focusComposer();
          return true;
        // Not from another field, such as the title's.
        case "armPickle":
          if (editing && !editing.matches(".composer-editor")) return false;
          void change("ui.toggleArmed", { sessionId: shown, sticky: false });
          return true;
        case "archivePickle":
          if (editing && (editing as HTMLTextAreaElement).value !== "") return false;
          void archive(shown);
          return true;
        case "openReport": return cardControls.current?.toggleReport() === true;
        case "toggleNotify": cardControls.current?.toggleNotify(); return true;
        case "restoreQueue": return editing?.matches(".composer-editor") === true && cardControls.current?.restoreQueue() === true;
        default: return false;
      }
    },
  });

  const root = useRef<HTMLDivElement>(null);
  useEffect(() => reportHitShapes(root.current!, shell), []);

  const cardBox = shown === undefined || minimized ? undefined : cardFrame(area, position, frame, cardSize);
  const shellBox = useShellBox(root, meetings.card !== undefined && !minimized, [frame.x, frame.y, connection?.everLoaded]);
  const button = minimizedButtonOrigin(position.side, metrics, size);
  const status = connectionText(source, connection?.status);
  return (
    <ThemeImages.Provider value={images}><div ref={root} class={`hud${focused ? "" : " is-inactive"}`} data-dock-size={dockSizeKey(preset)} data-ready={dock !== undefined && connection?.everLoaded === true ? "" : undefined}>
      {cardBox && shown !== undefined ? (
        <ConversationCard
          key={shown} desk={desk} sessionId={shown} frame={cardBox} side={position.side} row={rows[shown]} connection={connection} linked={source.linked} locale={locale} controls={cardControls} showsKeys={showsNumbers}
          armed={armed?.sessionId === shown ? armed : undefined} onArm={(sticky) => void change("ui.toggleArmed", { sessionId: shown, sticky })}
          onRename={(title) => void rename(shown, title)}
          host={{ source, archive: (id) => archive(id), abort, positions, close: () => showCard(undefined, shown), open: (id) => showCard(id, shown), openExternal: openUrl }}
          onResize={(next, ended) => { if (next || ended) display.update({ cardSize: next }); }}
        />
      ) : null}
      {/* An empty dock is drawn only once the Host said it is empty. */}
      {!connection?.everLoaded ? null : minimized ? (
        <div class="dock-minimized-place" style={{ position: "absolute", left: `${frame.x + button.x}px`, top: `${frame.y + button.y}px` }}>
          <MinimizedDock unread={dockUnreadBadgeCount(Object.values(rows).map((row) => ({ kind: "pickle", unread: row.unread, archived: false })))} onRestore={() => setMinimized(false)} onDrag={dragDock} />
        </div>
      ) : (
        <div class="dock-place" style={{ position: "absolute", left: `${frame.x}px`, top: `${frame.y}px` }}>
          <Rail
            model={model} stays={onMeeting && meetings.card !== undefined} held={popup !== undefined && popup.kind !== "new"} addingTo={popup?.kind === "new" ? (popup.group ?? null) : undefined}
            {...(recorded?.expanded === undefined ? {} : { still: { expanded: recorded.expanded } })}
            actions={{
              toggleCard: (id) => showCard(openAfterClick(shown, id), shown),
              toggleArmed: (sessionId, sticky) => void change("ui.toggleArmed", { sessionId, sticky }),
              archive: (id) => void archive(id),
              setCollapsed: (id, value) => display.update({ collapsed: { ...collapsed, [id]: value } }),
              setGroupColor: (groupId, colorRaw) => changeDock("dock.setGroupColor", { groupId, colorRaw }),
              removeGroup,
              moveSession,
              moveGroup: (groupId, placement) => dock?.canEdit === true && moves.hold((held) => placeGroup(held, groupId, placement), source.command("dock.moveGroup", { groupId, placement })),
              setPreset: (next) => display.update({ preset: next }),
              setPinned: (next) => display.update({ pinned: next }),
              minimize: () => { setMinimized(true); setPopup(undefined); if (shown !== undefined) showCard(undefined, shown); },
              dragDock,
              toggleOrientation: () => display.update({ position: { ...position, side: toggledSide(position) } }),
              flashed: (id) => setFlashing((held) => new Set([...held].filter((other) => other !== id))),
              openRowMenu: (id, at) => setPopup({ kind: "row", id, at: point(at) }),
              openGroupMenu: (id, at) => setPopup({ kind: "group", id, at: point(at) }),
              openColorMenu: (id, at) => setPopup({ kind: "color", id, at }),
              openNew: (at, group) => setPopup({ kind: "new", group, at }),
              openArchive: (at) => setPopup({ kind: "archive", at }),
              snoozeAlarm: () => { if (alarm) snooze(alarm.id); }, dismissAlarm: () => { if (alarm) dismissAlarm(alarm.id); }, openMail, dismissMail, openMeeting: meetings.open, pressMeeting: meetings.press,
            }}
          />
        </div>
      )}
      {popup ? renderPopup(popup) : null}
      {question ? <Fragment key={questionKeyOf(question)}>{renderQuestion(question)}</Fragment> : null}
      {meetings.card && !minimized && connection?.everLoaded ? (
        <MeetingPanel key={meetings.card.id} meeting={meetings.card} firstFolder={firstFolder} chrome={cardBox ? unionOf(shellBox ?? frame, cardBox) : (shellBox ?? frame)} area={area} side={position.side} place={{ home: shell.home }} requests={meetings.requests} pickFolder={() => chooseFolder()} onHover={setOnMeeting} onClose={meetings.close} />
      ) : null}
      {windows.list.map((window) => {
        const group = groupOf(window.sessionId);
        return (
          <PanelWindowView
            key={`${window.kind}:${window.sessionId}`} source={source} window={window} windows={windows} display={display} area={area} place={{ home: shell.home, cwd: rows[window.sessionId]?.cwd }} locale={locale}
            pickle={{ title: names.current(window.sessionId), ...(group ? { groupName: groupName(group) } : {}), color: group ? groupAccent(group.colorRaw) : NO_GROUP_ACCENT }}
            actions={(files) => ({ copyText, openUrl: openUrl, readImage: files.image, openFile: async (path) => (await files.open(path)).ok, revealFile: async (path) => (await files.reveal(path)).ok })}
            onOpenPath={(files, path) => void files.open(path).then((result) => { if (!result.ok) unopened(path, result.error); })} onRevealReport={desk.revealReport} preferences={desk.preferences} onPreferences={desk.onPreferences} openPickle={(id) => showCard(id, shown)}
          />
        );
      })}
      <CornerNotices
        source={source} area={area} service={service} alarm={minimized ? alarm : undefined} onSnooze={snooze} onDismissAlarm={dismissAlarm} vault={topics.vault.value.value} toast={toast} onToastAction={(held) => void undo(held)} onToastDismiss={(held) => toasts.close(held.id)}
        onServiceDetails={() => openHub("dashboard")}
        onService={(action) => {
          if (action === "retry") void change("host.retry", {});
          else if (action === "openDownloadPage") shell.openExternal(DOWNLOAD_PAGE);
          else if (action === "stopOtherHostAndStart") setQuestion({ kind: "stopOtherHost" });
          else if (action === "viewLogs") void change("host.showLogs", {});
          else if (action === "reportProblem") void openWindow({ kind: "hub", dialog: "feedback" });
          else openHub("dashboard");
        }}
      />
      {status && !service ? <div class="hud-connection" data-chrome={12} role="status">{status}</div> : null}
    </div></ThemeImages.Provider>
  );

  function renderPopup(open: Popup): JSX.Element | null {
    const close = (): void => setPopup((held) => (held === open ? undefined : held));
    if (open.kind === "archive") return <ArchivedPopover at={open.at} side={position.side} source={source} home={shell.home} count={dock?.archived.count ?? 0} version={dock?.archived.version ?? 0} onClose={close} />;
    if (open.kind === "new") {
      return (
        <NewPicklePopover
          at={open.at} side={position.side} folders={dock?.folders ?? { pinned: [], recent: [], frequent: [] }}
          rows={ids.map((id) => rows[id]!)} groupColors={layout.entries.flatMap((entry) => (entry.kind === "group" ? [entry.group.colorRaw] : []))} onClose={close}
          meeting={{ ...meetings.record, press: () => { close(); meetings.record.press(); } }}
          onStart={(cwd, more) => { close(); void startPickle(cwd, open.group, more); }} isCheckout={isCheckout}
          onChooseFolder={() => { close(); void chooseFolder("newPickle").then((cwd) => { if (cwd !== undefined) void startPickle(cwd, open.group); }); }}
          onPin={(cwd, pin) => changeFolders(pin ? "folders.pin" : "folders.unpin", { cwd })}
          onReorder={(cwds) => changeFolders("folders.reorderPinned", { cwds })}
          onForget={(cwd, list) => changeFolders(list === "recent" ? "folders.removeRecent" : "folders.forgetFrequent", { cwd })}
          onCreateGroup={(name, memberIds, colorRaw) => changeDock("dock.createGroup", { groupId: crypto.randomUUID(), name, memberIds, colorRaw })}
        />
      );
    }
    if (open.kind === "row") return rows[open.id] ? <Menu items={rowMenu(open.id)} at={open.at} label={pickleName(rows[open.id]!)} onClose={close} /> : null;
    const group = groupWithId(layout, open.id);
    if (!group) return null;
    const colors = GROUP_COLOR_ORDER.map((colorRaw): MenuItem => ({ label: groupColorName(colorRaw), checked: colorRaw === group.colorRaw, swatch: groupAccent(colorRaw), onSelect: () => changeDock("dock.setGroupColor", { groupId: group.id, colorRaw }) }));
    if (open.kind === "color") return <Menu items={colors} at={open.at} side={position.side} label={t("group.menu.color")} onClose={close} />;
    return (
      <Menu
        at={open.at} label={groupName(group)} onClose={close}
        items={[
          { label: t("group.menu.rename"), onSelect: () => setQuestion({ kind: "rename", groupId: group.id }) },
          { label: t("group.menu.color"), submenu: colors },
          "separator",
          { label: t("group.menu.ungroup"), onSelect: () => changeDock("dock.removeGroup", { groupId: group.id }) },
          { label: t("group.menu.delete"), danger: true, onSelect: () => removeGroup(group.id) },
        ]}
      />
    );
  }

  function rowMenu(sessionId: string): MenuItem[] {
    const { status: at } = rows[sessionId]!;
    const isArmed = armed?.sessionId === sessionId;
    const sticky = isArmed && armed?.sticky === true;
    const home = layout.entries.findIndex((entry) => entry.kind === "group" && entry.group.memberIds.includes(sessionId));
    const targets = layout.entries.flatMap((entry, index) => (entry.kind === "group" && index !== home ? [entry.group] : []));
    const homeEntry = layout.entries[home];
    return [
      { label: t(sticky ? "dock.contextMenu.unpinInput" : "dock.contextMenu.pinInput"), checked: sticky, onSelect: () => void change("ui.toggleArmed", { sessionId, sticky: true }) },
      ...(sticky ? [] : [{ label: t(isArmed ? "dock.contextMenu.cancelNextInput" : "dock.contextMenu.sendNextInput"), onSelect: () => void change("ui.toggleArmed", { sessionId, sticky: false }) }]),
      { label: t("dock.contextMenu.compact"), disabled: !canCompact(at), onSelect: () => void change("session.send", { sessionId, kind: at === "failed" || at === "cancelled" ? "steer" : "followUp", text: "/compact", aside: true }) },
      ...(targets.length > 0 || homeEntry ? ["separator" as const] : []),
      ...(targets.length > 0 ? [{ label: t("group.list.menu.move"), submenu: targets.map((group): MenuItem => ({ label: groupName(group), onSelect: () => moveSession(sessionId, { groupId: group.id, placement: { kind: "end" } }) })) }] : []),
      ...(homeEntry?.kind === "group" ? [{ label: t("group.list.menu.ungroup"), onSelect: () => moveSession(sessionId, { placement: { kind: "after", anchorId: homeEntry.group.id } }) }] : []),
      "separator",
      { label: t("dock.contextMenu.archive"), onSelect: () => void archive(sessionId) },
      { label: t("dock.contextMenu.stop"), disabled: !canStop(at), onSelect: () => stop(sessionId) },
    ];
  }

  function renderQuestion(asked: Question): JSX.Element | null {
    const close = (): void => setQuestion(undefined);
    if (asked.kind === "archiveWork") {
      const answer = (mode?: "continue" | "stopThenArchive"): void => { close(); asked.answer(mode); };
      return (
        <Dialog
          title={t("hud.asyncTasks.archiveChoice.namedTitle", rows[asked.sessionId] ? pickleName(rows[asked.sessionId]!) : asked.sessionId)} message={t("hud.asyncTasks.archiveChoice.message")} onClose={() => answer()}
          buttons={[
            { label: t("hud.asyncTasks.archiveChoice.cancel"), onSelect: () => answer() },
            { label: t("hud.asyncTasks.archiveChoice.stop"), kind: "danger", onSelect: () => answer("stopThenArchive") },
            { label: t("hud.asyncTasks.archiveChoice.continue"), kind: "primary", onSelect: () => answer("continue") },
          ]}
        />
      );
    }
    if (asked.kind === "stopWork") {
      const { sessionId } = asked;
      const responding = rows[sessionId]?.status === "running";
      const run = (scope: "response" | "all"): void => { close(); void abort(sessionId, scope); };
      return (
        <Dialog
          title={t("hud.stopChoice.title")} message={t(responding ? "hud.stopChoice.message" : "hud.stopChoice.backgroundOnly.message")} onClose={close}
          buttons={[
            { label: t("hud.stopChoice.cancel"), onSelect: close },
            { label: t(responding ? "hud.stopChoice.stopAll" : "hud.stopChoice.stopBackground"), kind: "danger", onSelect: () => run("all") },
            ...(responding ? [{ label: t("hud.stopChoice.stopResponse"), kind: "primary" as const, onSelect: () => run("response") }] : []),
          ]}
        />
      );
    }
    if (asked.kind === "failure") {
      const { title, message, details } = asked.error;
      return <Dialog title={title} message={message} onClose={close} buttons={[...(details ? [{ label: t("hud.asyncTasks.error.copyDetails"), onSelect: () => { copyText(details); close(); } }] : []), { label: t("common.close"), kind: "primary", onSelect: close }]} />;
    }
    if (asked.kind === "unopened") {
      const title = asked.why === "gone" ? t("hud.markdownLink.fileNotFound") : t("hud.markdownLink.cannotOpen");
      const help = asked.why === "gone" ? t("hud.markdownLink.fileNotFound.help") : asked.why === "unresolved" ? t("hud.markdownLink.unresolvedPath.help") : t("hud.markdownLink.cannotOpen.help");
      return <Dialog title={title} message={help} onClose={close} buttons={[{ label: t("common.close"), kind: "primary", onSelect: close }]}><p class="hud-dialog-path">{asked.path}</p></Dialog>;
    }
    if (asked.kind === "stopOtherHost") {
      return <Dialog title={t("daemonHealth.otherHost.confirm.title")} message={t("daemonHealth.otherHost.confirm.body")} onClose={close} buttons={[{ label: t("common.cancel"), isInitial: true, onSelect: close }, { label: t("daemonHealth.otherHost.confirm.stop"), kind: "danger", onSelect: () => { close(); void change("host.stopOther", {}); } }]} />;
    }
    const group = groupWithId(layout, asked.groupId);
    if (!group) return null;
    if (asked.kind === "rename") return <RenameDialog name={group.name} onSave={(name) => changeDock("dock.renameGroup", { groupId: group.id, name })} onClose={close} />;
    return (
      <Dialog
        title={t("group.delete.confirm.title", groupName(group))} message={t("group.delete.confirm.message")} onClose={close}
        buttons={[{ label: t("common.cancel"), onSelect: close }, { label: t("group.delete.confirm.archive"), kind: "danger", onSelect: () => { close(); void deleteGroup(group.id); } }]}
      />
    );
  }

  async function startPickle(cwd: string, groupId: string | undefined, more: { newWorktree?: true } = {}): Promise<void> {
    const known = groupId !== undefined && groupWithId(layout, groupId) ? groupId : undefined;
    // Named here, its card opens as soon as the dock lists it, before the runtime is ready. An answer that never came leaves it
    // waiting: the Pickle may still appear.
    const sessionId = `session-${crypto.randomUUID()}`;
    setAwaited({ sessionId, created: true });
    if (more.newWorktree) setWorktrees((held) => [...held.filter(({ failed: over }) => !over), { id: sessionId, repository: cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd, ...(known ? { groupId: known } : {}), startedAt: Date.now(), failed: false }]);
    const drop = (): void => setWorktrees((held) => held.filter(({ id }) => id !== sessionId));
    const outcome = await source.command("pickle.create", { sessionId, cwd, ...more, ...(known ? { dockGroupId: known } : {}) });
    if (outcome.ok) return drop();
    if (more.newWorktree) {
      setWorktrees((held) => held.map((worktree) => (worktree.id === sessionId ? { ...worktree, failed: true } : worktree)));
      setTimeout(drop, FAILED_WORKTREE_MS);
    }
    if (!outcome.error.uncertain) setAwaited((held) => (held?.sessionId === sessionId ? undefined : held));
    actionFailed("createPickle", outcome.error);
  }
}

const managedOf = (github: GithubState | undefined): Record<string, "managing" | "paused"> =>
  Object.fromEntries(Object.entries(github?.sessions ?? {}).flatMap(([id, session]) => { const state = managedState(session, github!.watching); return state ? [[id, state]] : []; }));

/** Another question is another dialog, which takes the keyboard anew. */
const questionKeyOf = (question: Question): string => [question.kind, ...Object.values(question).filter((part) => typeof part === "string")].join(" ");

/** A worktree that could not be made says so in the dock this long. */
const FAILED_WORKTREE_MS = 5_000;

/** `PickyPickleFoldersHostCoordinator.Unavailable`. */
const FOLDERS_NOT_READY = "The Pickle folder lists are not ready to change yet.";

/** `PickyDockGroupManagementError.layoutUnavailable`. */
const DOCK_NOT_READY = "The Pickle dock cannot be changed right now. Try again in a moment.";
const DOCK_AWAY: ReadonlySet<string> = new Set(["notConnected", "noAnswer", "dockLayoutNotSeeded"]);

const NO_FOLDERS: PickleFolders = { pinned: [], recent: [], frequent: [] };
/** The name before a user gives one; no topic says it yet. */
const MAIN_AGENT = "Picky";

/** Where a hand-off starts: the first pinned or recent folder. The Host refuses one that is gone, and the action then says so. */
/** The Host's answer as the words for it need it. */
const ASYNC_OUTCOMES: ReadonlySet<string> = new Set(["blocked_cleanup", "blocked_delivery", "stale", "rejected", "unsupported"]);
function archiveError({ code, message, uncertain }: CommandFailure, action: Parameters<typeof wordsFor>[1]): ArchiveError {
  const reason = message.trim() ? { reason: message } : {};
  return wordsFor(uncertain ? { ok: false, kind: "pending", ...reason } : ASYNC_OUTCOMES.has(code) ? { ok: false, kind: "outcome", outcome: code as AsyncOutcome, ...reason } : { ok: false, kind: "failed", ...reason }, action);
}

const unionOf = (a: Rect, b: Rect): Rect => {
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
};

/** Where the dock's visible shell is, while something stands beside it. */
function useShellBox(root: { current: HTMLElement | null }, isWatched: boolean, keys: readonly unknown[]): Rect | undefined {
  const [box, setBox] = useState<Rect | undefined>(undefined);
  useLayoutEffect(() => {
    const node = isWatched ? root.current?.querySelector(".dock-shell") : null;
    if (!node) return setBox(undefined);
    const measure = (): void => { const { x, y, width, height } = node.getBoundingClientRect(); setBox({ x, y, width, height }); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [isWatched, ...keys]);
  return box;
}

/** `moveEchoTimeout`. */
const MOVE_ANSWER_MS = 2_000;

/** The dock's own copy of a move until the Host's answer, on top of whatever the layout is meanwhile. */
function usePendingMoves() {
  const [held, setHeld] = useState<ReadonlyArray<{ apply: (layout: DockLayout) => DockLayout }>>([]);
  return {
    apply: (layout: DockLayout): DockLayout => held.reduce((next, move) => move.apply(next), layout),
    hold: (apply: (layout: DockLayout) => DockLayout, answer: Promise<unknown>): void => {
      const move = { apply };
      setHeld((all) => [...all, move]);
      // The layout the Host answered with arrives before the result. A Host that says nothing has not moved it.
      const silence = new Promise((resolve) => { setTimeout(resolve, MOVE_ANSWER_MS); });
      void Promise.race([answer, silence]).finally(() => setHeld((all) => all.filter((other) => other !== move)));
    },
  };
}

function useNow(fixed: number | undefined): number {
  const [now, setNow] = useState(() => fixed ?? Date.now());
  useEffect(() => {
    if (fixed !== undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function useFocused(): boolean {
  const [focused, setFocused] = useState(() => document.hasFocus());
  useEffect(() => {
    const read = (): void => setFocused(document.hasFocus());
    window.addEventListener("focus", read);
    window.addEventListener("blur", read);
    return () => { window.removeEventListener("focus", read); window.removeEventListener("blur", read); };
  }, []);
  return focused;
}
