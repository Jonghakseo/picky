/**
 * What client-core asks of a desktop shell, and what the shell tells it. A shell (whichever is chosen) implements `ShellPort`,
 * hands it over as `ClientCoreOptions.shell`, and reports through `ClientCore.shellEvents`. No type of a shell framework may
 * appear here, and no rule about Picky belongs behind it: client-core decides what to show and open, the shell only does it.
 *
 * A method that rejects is shown to the page as a refused command.
 */
import type { ShellWindow } from "../page/protocol";
import type { PermissionId } from "../page/protocol-accounts";
import type { Presenter } from "../notices";

/** A system notification, in the user's language and ready to show. */
export interface ShellNotice {
  /** Names it in everything the shell reports about it. One with an earlier notice's `id` takes that one's place. */
  id: string;
  title: string;
  subtitle?: string;
  body: string;
  /** Mail arrives without a sound. */
  silent?: boolean;
  /** Another notice this one stands for: it is taken down before this one shows. */
  replaces?: string;
  /** What a click opens. The shell says `noticeClicked` while client-core runs; a notice that outlived it is opened by this alone. */
  about: NoticeTarget;
}

export type NoticeTarget = { kind: "session"; sessionId: string } | { kind: "inbox"; itemId: string } | { kind: "meeting"; meetingId: string } | /** The Hub's Remote access page. */ { kind: "remote" };

/** What a folder is chosen for: the dialog says it. */
export type FolderUse = "newPickle" | "continuePickle";

export interface ShellPort {
  /**
   * Opens a window, or brings the one it already has for this request to the front, with the keyboard. A `review`, `report` or
   * `toolHistory` is one window for each kind and Pickle, whatever else the request says; its page (`review.html`, `report.html`,
   * `tool-history.html`, with the request's text fields as its address) hears of every request from client-core. It is closed with
   * `close()`, never destroyed, also when the app quits: its page stores what was typed as it goes.
   */
  openWindow(window: ShellWindow): Promise<void>;
  /** The shell says `noticeShown` once the system took it. Asked only while a presenter is attached. */
  showNotice(notice: ShellNotice): void;
  /** The notice is settled: it leaves the screen and the notification list. */
  withdrawNotice(noticeId: string): void;
  /**
   * Has the taskbar button of the open Hub ask for a look, or stop it. Nothing without such a button, or while the user works in that
   * window. A shell without it leaves it at the notice.
   */
  requestAttention?(isWanted: boolean): void;
  /** Always http or https. */
  openUrl(url: string): Promise<void>;
  /** With the program the user chose for it. The shell refuses what would run instead of open (programs, scripts, shortcuts). */
  openFile(path: string): Promise<void>;
  /** Shows the file in the file manager. */
  revealFile(path: string): Promise<void>;
  /** The system's folder dialog. Null when the user closed it, or when one is open already: that one comes to the front. */
  chooseFolder(options: { startIn?: string; use?: FolderUse }): Promise<string | null>;
  /** The system's dialog for one file, offering files with these extensions. Null when the user closed it. */
  chooseFile(options: { extensions: string[]; startIn?: string }): Promise<string | null>;
  /** The same dialog for several files at once, which says what they are chosen for. Empty when the user closed it, or when one is open already. */
  chooseFiles(options: { extensions: string[]; use: "meetingImport" }): Promise<string[]>;
  readClipboardText(): Promise<string>;
  writeClipboardText(text: string): Promise<void>;
  /** The system's warning sound: what was asked for cannot be done here. */
  beep?(): void;
  /** The system's own sound for it, over whatever plays. */
  playSound(sound: "alarm"): void;
  /** Everything this system asks the user to allow Picky, in the order to show it, and whether it is allowed now. Asked again and again: it must cost nothing. */
  permissions(): Promise<Array<{ id: PermissionId; isGranted: boolean }>>;
  /** Has the system ask the user, or opens the page of its settings where this one is allowed. Done when that is on screen. */
  requestPermission(id: PermissionId): Promise<void>;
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
  /** Whether any display shows its dock, visible and not minimized. While none does, mail is told with a notice. True until the shell says so. */
  dockShownChanged(isShown: boolean): void;
  noticeShown(noticeId: string): void;
  /** The user clicked it: what it is about opens, a Pickle's card or a page of the Hub. */
  noticeClicked(noticeId: string): void;
  /** The user closed it. */
  noticeDismissed(noticeId: string): void;
}

/**
 * For the values of the Vault. Apart from `ShellPort`, because a shell without them is still whole: one that does not know a call
 * refuses it, and then no value is shown or copied.
 */
export interface ShellVault {
  /**
   * Has the system verify the user now (Windows Hello), for one use of one item, and waits as long as the user takes. False when the user
   * declined or the system cannot ask. Never true without a check that was just made.
   */
  verifyUser(request: { purpose: "show" | "copy"; itemName: string }): Promise<boolean>;
  /** Puts a secret on the clipboard, marked so that clipboard histories and clouds leave it out. */
  copySecret(text: string): Promise<void>;
}
