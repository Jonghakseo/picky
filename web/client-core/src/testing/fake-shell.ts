import type { ShellWindow } from "../page/protocol";
import type { FolderUse, ShellNotice, ShellPort } from "../shell/port";

/** A shell that writes down what it was asked. */
export class FakeShell implements ShellPort {
  readonly notices: ShellNotice[] = [];
  readonly withdrawn: string[] = [];
  readonly calls: Array<[name: string, value: unknown]> = [];
  /** Rejects every call with this message. */
  fails?: string;
  private clipboard = "";

  openWindow = (window: ShellWindow): Promise<void> => this.note("openWindow", window);
  openUrl = (url: string): Promise<void> => this.note("openUrl", url);
  openFile = (path: string): Promise<void> => this.note("openFile", path);
  revealFile = (path: string): Promise<void> => this.note("revealFile", path);

  showNotice(notice: ShellNotice): void {
    this.notices.push(notice);
  }

  withdrawNotice(noticeId: string): void {
    this.withdrawn.push(noticeId);
  }

  async chooseFolder(options: { startIn?: string; use?: FolderUse }): Promise<string | null> {
    await this.note("chooseFolder", options);
    return "/chosen";
  }

  /** What the user picks; null closes the dialog. */
  file: string | null = "/chosen/logins.csv";

  async chooseFile(options: { extensions: string[] }): Promise<string | null> {
    await this.note("chooseFile", options);
    return this.file;
  }

  readClipboardText(): Promise<string> {
    return Promise.resolve(this.clipboard);
  }

  writeClipboardText(text: string): Promise<void> {
    this.clipboard = text;
    return Promise.resolve();
  }

  private note(name: string, value: unknown): Promise<void> {
    if (this.fails) return Promise.reject(new Error(this.fails));
    this.calls.push([name, value]);
    return Promise.resolve();
  }
}
