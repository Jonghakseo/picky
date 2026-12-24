/** What the rail draws and what it may ask for. The page fills it from topics; fixtures fill it by hand. */
import type { DockRow } from "../../../client-core/src/page/protocol";
import type { DockMetrics, DockSide, DockSizePreset } from "../pending-tokens";
import type { SessionDestination, DockPlacement } from "./drop";
import type { DockLayout } from "./layout";

/** `PickyHUDDockAlarmPresentation`. No topic carries alarms yet. */
export interface AlarmNotice {
  message: string;
  firedAt: string;
  ringing: boolean;
  /** Others waiting behind this one. */
  others: number;
}

/** `PickyHUDDockMailPresentation`: something arrived in the inbox. No topic carries it yet. */
export interface MailNotice {
  title: string;
  source: string;
  others: number;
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
  /** Pickles that just completed while this page watched. */
  flashing: ReadonlySet<string>;
  /** Whether the Host takes layout changes now. */
  canEdit: boolean;
  pinned: boolean;
  /** Show the row numbers: the shortcut modifier is held. */
  showsNumbers: boolean;
  alarm?: AlarmNotice;
  mail?: MailNotice;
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
