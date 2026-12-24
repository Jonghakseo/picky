/**
 * The HUD's notices: which display carries them, how the top-right corner stacks, how long a toast stays, and what each card says.
 * Swift: Picky/HUD/Toast/, Picky/HUD/Archive/PickyHUDArchiveUndoToast.swift, Picky/Vault/PickyVaultNoticePresentation.swift.
 */
import type { SymbolName } from "../../icon/Icon";
import { t } from "../copy";
import type { Rect } from "./report";

/** What a notice means: neutral, an undoable change; info, something Picky did; warning, it needs the user; error, it did not happen. */
export type NoticeTone = "neutral" | "info" | "success" | "warning" | "error";

export interface NoticeButton { id: string; title: string; isProminent?: boolean; help?: string; isDisabled?: boolean }

/* Displays -------------------------------------------------------------------------------------------------------------------- */

/** Displays with a visible dock; with none, the one under the pointer, else the first, so a failure is never silent. */
export function noticeDisplays<Id>(displays: readonly Id[], isDockVisible: (id: Id) => boolean, pointer: Id | undefined): Id[] {
  const visible = displays.filter(isDockVisible);
  if (visible.length > 0) return visible;
  return pointer !== undefined && displays.includes(pointer) ? [pointer] : displays.slice(0, 1);
}

/** The one display a card goes to: where it is while that display carries notices, else where the user is, else the first. */
export function cardDisplay<Id>(displays: readonly Id[], preferred: Id | undefined, current?: Id): Id | undefined {
  return [current, preferred].find((id) => id !== undefined && displays.includes(id)) ?? displays[0];
}

/** Alarm cards stand in for the dock: only while no display shows one (visible and not minimized). */
export const alarmCardDisplays = <Id>(displays: readonly Id[], isDockShown: (id: Id) => boolean, notices: readonly Id[]): readonly Id[] => (displays.some(isDockShown) ? [] : notices);

/** Everything a card's window has around it is transparent and lets clicks through. */
export const NOTICE = { inset: 16, screenMargin: 18, cardWidth: 272, toastWidth: 308, stackGap: 8 } as const;

/**
 * The cards' own frames in the top-right corner, service notice first, then the alarm, Chrome's card and the Vault's. The Mac
 * stacks windows that overlap by their transparent margins; seen from the cards the distances are these.
 */
export function cornerStack(workArea: Rect, heights: { service?: number; alarm?: number; chrome?: number; vault?: number }): Partial<Record<keyof typeof heights, Rect>> {
  const { inset, screenMargin, cardWidth } = NOTICE;
  const frames: Partial<Record<keyof typeof heights, Rect>> = {};
  const right = workArea.x + workArea.width - screenMargin;
  // The service notice's window keeps the margin; the others let their transparent inset overhang it.
  if (heights.service !== undefined) frames.service = { x: right - inset - cardWidth, y: workArea.y + screenMargin + inset, width: cardWidth, height: heights.service };
  const place = (name: "alarm" | "chrome" | "vault", offset: number): void => {
    const height = heights[name];
    if (height === undefined) return;
    const lowest = workArea.y + workArea.height + inset - (height + 2 * inset);
    frames[name] = { x: right - cardWidth, y: Math.min(workArea.y + screenMargin + offset - inset, lowest) + inset, width: cardWidth, height };
  };
  const service = heights.service === undefined ? 0 : heights.service + 2 * inset;
  place("alarm", service);
  const own = (height: number | undefined): number => (height === undefined ? 0 : height + inset);
  place("chrome", own(heights.service) + own(heights.alarm));
  place("vault", own(heights.service) + own(heights.alarm) + own(heights.chrome));
  return frames;
}

/* Toasts ---------------------------------------------------------------------------------------------------------------------- */

export const TOAST_MS = 6_000;
/** One with a button is read away from where the user looked, then reached for. */
export const ACTION_TOAST_MS = 12_000;

export type HudToast =
  | { id: string; kind: "archived"; sessionId: string; pickleTitle: string }
  | { id: string; kind: "pullRequestUnlinked"; sessionId: string; repo: string; number: number }
  | { id: string; kind: "relinkFailed"; sessionId: string; number: number; reason: string }
  | { id: string; kind: "error"; title: string; reason: string }
  /** A failure the user can fix, with the button that opens the fix. */
  | { id: string; kind: "fixable"; title: string; reason: string; actionTitle: string };

/** The undo keeps its six seconds although it has a button. */
export const toastDuration = (toast: HudToast): number => (toast.kind === "fixable" ? ACTION_TOAST_MS : TOAST_MS);

/**
 * The one toast on screen. A newer one replaces it whatever its kind; the pointer does not stop its time. `gone` closes the toast
 * of a Pickle the Host removed, so a late Undo cannot bring it back (`PickyHUDArchiveUndoToastRemovalPolicy`).
 */
export class ToastSlot {
  toast: HudToast | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private readonly onChange: (toast: HudToast | undefined) => void) {}

  show(toast: HudToast): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.close(toast.id), toastDuration(toast));
    this.set(toast);
  }

  close(id = this.toast?.id): void {
    if (this.toast === undefined || this.toast.id !== id) return;
    clearTimeout(this.timer);
    this.set(undefined);
  }

  gone(sessionIds: ReadonlySet<string>): void {
    if (this.toast && "sessionId" in this.toast && sessionIds.has(this.toast.sessionId)) this.close();
  }

  /** The toast's button: it closes, and the caller undoes or fixes. Undefined when it is no longer there. */
  act(id: string): HudToast | undefined {
    const toast = this.toast;
    if (toast?.id !== id) return undefined;
    this.close();
    return toast;
  }

  private set(toast: HudToast | undefined): void {
    this.toast = toast;
    this.onChange(toast);
  }
}

export interface ToastText { tone: NoticeTone; symbol: SymbolName; title: string; detail?: string; detailLines: number; textWidth?: number; action?: string; canDismiss: boolean; label?: string }

export function toastText(toast: HudToast): ToastText {
  switch (toast.kind) {
    case "archived": return { tone: "neutral", symbol: "archivebox.fill", title: t("hud.archiveToast.title"), detail: toast.pickleTitle, detailLines: 1, textWidth: 128, action: t("hud.archiveToast.undo"), canDismiss: false, label: t("dock.archive.undo.accessibility") };
    case "pullRequestUnlinked": return { tone: "neutral", symbol: "link", title: t("hud.github.pr.unlinkToast.title", String(toast.number)), detail: t("hud.github.pr.unlinkToast.detail"), detailLines: 1, textWidth: 128, action: t("hud.archiveToast.undo"), canDismiss: false, label: t("hud.github.pr.unlinkToast.accessibility", String(toast.number)) };
    case "relinkFailed": return { tone: "error", symbol: "link.badge.plus", title: t("hud.github.pr.relinkToast.title", String(toast.number)), ...(toast.reason.trim() ? { detail: toast.reason.trim() } : {}), detailLines: 2, canDismiss: false };
    case "error": return { tone: "error", symbol: "exclamationmark.circle.fill", title: toast.title, detail: toast.reason, detailLines: 2, canDismiss: true };
    // The button narrows the text, so it gets more lines.
    case "fixable": return { tone: "error", symbol: "exclamationmark.circle.fill", title: toast.title, detail: toast.reason, detailLines: 6, action: toast.actionTitle, canDismiss: true };
  }
}

/** The report window's own notice, 6 seconds as the toasts: why it opened instead of the panel. */
export const noRoomText = (): ToastText => ({ tone: "info", symbol: "macwindow", title: t("hud.report.windowNotice.noRoom.title"), detail: t("hud.report.windowNotice.noRoom.detail"), detailLines: 2, canDismiss: true });

/* The service card ------------------------------------------------------------------------------------------------------------ */

export type ServiceAction = "retry" | "openDownloadPage" | "reportProblem" | "viewLogs" | "stopOtherHostAndStart" | "switchNow";

/** What the page knows of the Picky service. Its title and cause are the page's: they differ by system. */
export interface ServiceNotice { kind: "restarting" | "failed" | "switchingVersion"; title: string; detail: string; actions: ServiceAction[] }

/** The wait for an older Host changes its count of work left every few seconds: closed, it stays closed until its title changes. */
export function isSameServiceNotice(a: ServiceNotice, b: ServiceNotice): boolean {
  if (a.kind === "switchingVersion" && b.kind === "switchingVersion") return a.title === b.title;
  return JSON.stringify(a) === JSON.stringify(b);
}

export const visibleServiceNotice = (notice: ServiceNotice | undefined, closed: ServiceNotice | undefined): ServiceNotice | undefined => (notice && closed && isSameServiceNotice(notice, closed) ? undefined : notice);

const serviceActionTitle = (action: ServiceAction): string =>
  ({ retry: t("daemonHealth.action.retry"), openDownloadPage: t("daemonHealth.action.openDownloadPage"), reportProblem: t("daemonHealth.action.reportProblem"), viewLogs: t("daemonHealth.action.viewLogs"), stopOtherHostAndStart: t("daemonHealth.action.stopOtherHostAndStart"), switchNow: t("daemonHealth.action.switchNow") })[action];

/** Details first, then one recovery action. Switching now stops running work, so it is offered without the accent. */
export function serviceButtons(notice: ServiceNotice): NoticeButton[] {
  if (notice.kind === "restarting") return [];
  const isFailure = notice.kind === "failed";
  return [{ id: "details", title: t("daemonHealth.action.details") }, ...(isFailure ? notice.actions.slice(0, 1) : notice.actions).map((id) => ({ id, title: serviceActionTitle(id), isProminent: isFailure }))];
}

/* Alarms ---------------------------------------------------------------------------------------------------------------------- */

export interface AlarmCard { id: string; message: string; fireAt: string; isRinging: boolean; /** Others waiting behind this one. */ others: number }

/** Ringing and missed alarms, oldest first; the first is shown. */
export function alarmCard(alarms: readonly { id: string; message: string; fireAt: string; state: string }[]): AlarmCard | undefined {
  const active = alarms.filter((alarm) => alarm.state === "ringing" || alarm.state === "missed").sort((a, b) => Date.parse(a.fireAt) - Date.parse(b.fireAt));
  const [first] = active;
  return first && { id: first.id, message: first.message, fireAt: first.fireAt, isRinging: first.state === "ringing", others: active.length - 1 };
}

/** The time, with the date when it is not today's, and "Missed alarm" before it when it passed unseen. */
export function alarmTime(alarm: Pick<AlarmCard, "fireAt" | "isRinging">, locale: string, now = new Date()): string {
  const at = new Date(alarm.fireAt);
  const isToday = at.toDateString() === now.toDateString();
  const time = new Intl.DateTimeFormat(locale, { ...(isToday ? {} : { month: "short", day: "numeric" }), hour: "numeric", minute: "2-digit" }).format(at);
  return alarm.isRinging ? time : `${t("alarm.card.missed")} \u00b7 ${time}`;
}

/* Vault uses that wait --------------------------------------------------------------------------------------------------------- */

export interface VaultNotice { id: string; itemName: string; /** Who asked and what for, in words: the page knows the requester and the route. */ detail: string; startedAt: string; firesAt: string }
/** `resolving` while an answer is on its way; a failed one says that the use goes ahead. */
export type VaultResolution = "resolving" | "cancelFailed" | "useNowFailed";

export function vaultCountdown(notice: VaultNotice, now: number): { seconds: number; fractionLeft: number } {
  const [start, end] = [Date.parse(notice.startedAt), Date.parse(notice.firesAt)];
  const left = Math.max(0, end - now);
  return { seconds: Math.ceil(left / 1000), fractionLeft: end > start ? Math.min(1, left / (end - start)) : 0 };
}
