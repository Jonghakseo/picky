import type { ShellWindow } from "../page/protocol";
import type { PermissionId } from "../page/protocol-accounts";
import type { FolderUse, ShellNotice, ShellPort, ShellVault } from "../shell/port";

/** A shell that writes down what it was asked. */
export class FakeShell implements ShellPort, ShellVault {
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

  /** Each time the taskbar button was asked to flash (true) or to stop. */
  readonly attention: boolean[] = [];

  requestAttention(isWanted: boolean): void {
    this.attention.push(isWanted);
  }

  async chooseFolder(options: { startIn?: string; use?: FolderUse }): Promise<string | null> {
    await this.note("chooseFolder", options);
    return "/chosen";
  }

  /** What the user picks; null closes the dialog. */
  file: string | null = "/chosen/logins.csv";

  async chooseFile(options: { extensions: string[]; startIn?: string }): Promise<string | null> {
    await this.note("chooseFile", options);
    return this.file;
  }

  /** What the user picks together; none closes the dialog. */
  files: string[] = [];

  async chooseFiles(options: Parameters<ShellPort["chooseFiles"]>[0]): Promise<string[]> {
    await this.note("chooseFiles", options);
    return this.files;
  }

  playSound(sound: "alarm"): void {
    this.calls.push(["playSound", sound]);
  }

  readClipboardText(): Promise<string> {
    return Promise.resolve(this.clipboard);
  }

  writeClipboardText(text: string): Promise<void> {
    this.clipboard = text;
    return Promise.resolve();
  }

  /** What the system says of the user. */
  isVerified = false;
  /** What a paste would give, and no clipboard history shows. */
  secret = "";

  async verifyUser(request: Parameters<ShellVault["verifyUser"]>[0]): Promise<boolean> {
    await this.note("verifyUser", request);
    return this.isVerified;
  }

  copySecret(text: string): Promise<void> {
    this.secret = text;
    return Promise.resolve();
  }

  beep(): void {
    this.calls.push(["beep", undefined]);
  }

  /** What the system allows; the test changes it as the user would in the system's settings. */
  allowed: Array<{ id: PermissionId; isGranted: boolean }> = [];
  permissionReads = 0;

  permissions(): Promise<Array<{ id: PermissionId; isGranted: boolean }>> {
    this.permissionReads += 1;
    return this.fails ? Promise.reject(new Error(this.fails)) : Promise.resolve(this.allowed);
  }

  requestPermission = (id: PermissionId): Promise<void> => this.note("requestPermission", id);

  private note(name: string, value: unknown): Promise<void> {
    if (this.fails) return Promise.reject(new Error(this.fails));
    this.calls.push([name, value]);
    return Promise.resolve();
  }
}
