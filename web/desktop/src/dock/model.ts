/** What the rail draws and what it may ask for. The page fills it from topics; fixtures fill it by hand. */
import type { DockRow } from "../../../client-core/src/page/protocol";
import type { SymbolName } from "@ui/icon/Icon";
import type { DockMetrics, DockSide, DockSizePreset } from "../tokens";
import type { SessionDestination, DockPlacement } from "./drop";
import type { DockLayout } from "./layout";

/** `PickyHUDDockAlarmPresentation`. */
export interface AlarmNotice {
  message: string;
  firedAt: string;
  ringing: boolean;
  /** Others waiting behind this one. */
  others: number;
}

/** `PickyHUDDockMailPresentation`: something arrived in the inbox. */
export interface MailNotice {
  title: string;
  source: string;
  others: number;
}

/** `PickyHUDDockMeetingPresentation`: where the meeting is, in one line. */
export interface MeetingNotice {
  title: string;
  detail: string;
  tone: "recording" | "neutral" | "caution" | "warning" | "accent" | "success";
  symbol: SymbolName;
  /** Before the live words. */
  timer?: string;
  /** Live words lose their start, so that the newest ones stay. */
  keepsEnd?: boolean;
  /** Words of the other side of a conversation: their timer is not red, which is for an open microphone. */
  isSaid?: boolean;
  /** On the title's line where there is no second one (S and M). */
  compactTimer?: string;
  /** On the title's line at every size: the second line asks something else. */
  titleTimer?: string;
  /** The row asks for a decision, so its second line shows at every size and S and M rows grow for it. */
  needsDetailLine?: boolean;
  /** The last one is the row's answer. */
  buttons?: readonly MeetingNoticeButton[];
}

export interface MeetingNoticeButton {
  role: "stop" | "pause" | "resume" | "decline" | "start" | "keepRecording" | "switchRecording" | "briefing" | "prepareBriefing";
  title: string;
  symbol: SymbolName;
  isProminent: boolean;
}

/** `PickyDockWorktree`: a Pickle whose worktree is being made. Only this page knows it; it takes no number and cannot be moved. */
export interface WorktreeNotice {
  /** The id its Pickle will have. */
  id: string;
  repository: string;
  groupId?: string;
  startedAt: number;
  failed: boolean;
}

export interface DockModel {
  /** In dock order, with this display's folds applied. */
  layout: DockLayout;
  rows: Readonly<Record<string, DockRow>>;
  side: DockSide;
  metrics: DockMetrics;
  /** The long axis the rail may use. */
  available: number;
  openId?: string;
  armed?: { sessionId: string; sticky: boolean };
  /** The row whose menu is open: it stays lit. */
  menuId?: string;
  /** Pickles that just completed while this page watched. */
  flashing: ReadonlySet<string>;
  /** Whether the Host takes layout changes now. */
  canEdit: boolean;
  pinned: boolean;
  /** Show the row numbers: the shortcut modifier is held. */
  showsNumbers: boolean;
  /** Pickles whose pull requests are managed by themselves, or would be but for the safety net. */
  managed?: Readonly<Record<string, "managing" | "paused">>;
  worktrees?: readonly WorktreeNotice[];
  alarm?: AlarmNotice;
  mail?: MailNotice;
  meeting?: MeetingNotice;
  now: number;
  locale: "ko" | "en";
}

/** Where a menu or popover opens: beside this box, in page coordinates. */
export type Anchor = Pick<DOMRect, "left" | "top" | "right" | "bottom">;

export interface DockActions {
  /** A click on a row: opens its card, or closes it. */
  toggleCard(sessionId: string): void;
  toggleArmed(sessionId: string, sticky: boolean): void;
  archive(sessionId: string): void;
  setCollapsed(groupId: string, collapsed: boolean): void;
  setGroupColor(groupId: string, colorRaw: number): void;
  removeGroup(groupId: string): void;
  moveSession(sessionId: string, destination: SessionDestination): void;
  moveGroup(groupId: string, placement: DockPlacement): void;
  setPreset(preset: DockSizePreset): void;
  setPinned(pinned: boolean): void;
  minimize(): void;
  /** Handle: movement since the press, then its end. */
  dragDock(delta: { x: number; y: number }, ended: boolean): void;
  toggleOrientation(): void;
  flashed(sessionId: string): void;
  openRowMenu(sessionId: string, at: { x: number; y: number }): void;
  openGroupMenu(groupId: string, at: { x: number; y: number }): void;
  openColorMenu(groupId: string, anchor: Anchor): void;
  /** The New popover; `groupId` receives the new Pickle. */
  openNew(anchor: Anchor, groupId?: string): void;
  openArchive(anchor: Anchor): void;
}
