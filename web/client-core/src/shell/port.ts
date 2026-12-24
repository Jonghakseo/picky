/**
 * What client-core asks of a desktop shell, and what the shell tells it. A shell (whichever is chosen) implements `ShellPort`,
 * hands it over as `ClientCoreOptions.shell`, and reports through `ClientCore.shellEvents`. No type of a shell framework may
 * appear here, and no rule about Picky belongs behind it: client-core decides what to show and open, the shell only does it.
 *
 * A method that rejects is shown to the page as a refused command.
 */
import type { CompletionNotice, ShellWindow } from "../page/protocol";
import type { Presenter } from "../notices";

export interface ShellPort {
  /** Opens a window, or brings the one it already has for this request to the front. */
  openWindow(window: ShellWindow): Promise<void>;
  /**
   * A system notification. The shell says `noticeShown` once the system took it. One with the same `completionId` replaces the
   * earlier one.
   */
  showNotice(notice: CompletionNotice): void;
  /** The notice is settled: it leaves the screen and the notification list. */
  withdrawNotice(completionId: string): void;
  /** Always http or https. */
  openUrl(url: string): Promise<void>;
  /** With the program the user chose for it. The shell refuses what would run instead of open (programs, scripts, shortcuts). */
  openFile(path: string): Promise<void>;
  /** Shows the file in the file manager. */
  revealFile(path: string): Promise<void>;
  /** The system's folder dialog. Null when the user closed it. */
  chooseFolder(options: { startIn?: string }): Promise<string | null>;
  readClipboardText(): Promise<string>;
  writeClipboardText(text: string): Promise<void>;
}

/** A conversation card the user can really see: not on a hidden or minimized dock, not on another virtual desktop. */
export interface VisibleCard {
  sessionId: string;
  display: string;
}

export interface ShellEvents {
  /**
   * The shell can show notices, narration, and overlays from now on. client-core registers with the Host as a desktop client and
   * takes them from every other route the Host has. Returns how to detach: the shell calls it when it cannot show them any more
   * (it quits, its overlay page is gone), and what nobody took goes to `presenter.onUnacknowledged`.
   */
  attachPresenter(presenter: Presenter): () => void;
  /** The whole set, on every change. A Pickle that finishes while its card is here needs no notice. */
  visibleCardsChanged(cards: readonly VisibleCard[]): void;
  noticeShown(completionId: string): void;
  /** The user clicked it: the Pickle's card opens. */
  noticeClicked(completionId: string): void;
  /** The user closed it. */
  noticeDismissed(completionId: string): void;
}
