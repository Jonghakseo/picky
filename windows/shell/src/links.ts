/** What may leave the app by a click, and what a start of the app was asked to open. */
import { existsSync, statSync } from "node:fs";
import { win32 } from "node:path";

export const SCHEME = "picky";
const MAX_URL_CHARS = 8_192;
const MAIL_FIELDS = new Set(["subject", "body", "cc", "bcc"]);

/**
 * Only these go to the system: any other scheme can start a program with arguments of a page's choice. A mail link opens a new message
 * to somebody, so it needs an address, and may fill in what the user sees there, never a file to attach.
 */
export function isExternalUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_URL_CHARS || !URL.canParse(value)) return false;
  const { protocol, pathname, searchParams, hash } = new URL(value);
  if (protocol === "mailto:") return pathname.split(",").every((address) => /^[^\s"<>\\/@]+@[^\s"<>\\/@]+$/.test(address)) && hash === "" && [...searchParams.keys()].every((name) => MAIL_FIELDS.has(name.toLowerCase()));
  return ["http:", "https:"].includes(protocol);
}

/** Hands an address of a page to `system` (Electron's `shell`), or drops it. */
export function leave(url: unknown, system: { openExternal(url: string): Promise<void> }): void {
  if (isExternalUrl(url)) void system.openExternal(url);
}

/** The `picky://` address among a start's arguments: Windows passes one as an argument of its own. */
export function linkIn(args: readonly string[]): string | undefined {
  return args.find((argument) => argument.length <= MAX_URL_CHARS && argument.toLowerCase().startsWith(`${SCHEME}://`) && URL.canParse(argument));
}

/** What Windows would run instead of open: programs, scripts of its own hosts, installers, shortcuts, and files that carry a command. */
const RUNS = new Set((
  "appref-ms appx appxbundle application bat chm cmd com cpl diagcab exe gadget hlp hta inf ins isp jar js jse library-ms lnk msc msh msh1 msh2 mshxml msi msix msixbundle "
  + "msp mst pif ps1 ps1xml ps2 ps2xml psc1 psc2 psd1 psm1 py pyc pyw rdp reg scf scr sct search-ms settingcontent-ms shb shs url vb vbe vbs website ws wsc wsf wsh xbap xll"
).split(" "));

/** `pathExtensions`: the user's PATHEXT, which can name more. */
export function wouldRun(path: string, pathExtensions = ""): boolean {
  // Windows drops dots and spaces at the end of a name, and what follows a colon names a stream of the file.
  const name = win32.basename(path).replace(/:.*$/, "").replace(/[. ]+$/, "");
  const extension = win32.extname(name).toLowerCase();
  return RUNS.has(extension.slice(1)) || (extension !== "" && pathExtensions.toLowerCase().split(";").includes(extension));
}

export function requireFile(path: string): void {
  if (!existsSync(path)) throw new Error("The file is not there any more.");
}

/** Opens a file in its default app. `system` is Electron's `shell`, whose answer is what went wrong. */
export async function openInItsApp(path: string, system: { openPath(path: string): Promise<string> }, pathExtensions = ""): Promise<void> {
  requireFile(path);
  if (!statSync(path).isDirectory() && wouldRun(path, pathExtensions)) throw new Error("Windows would run this file instead of opening it.");
  const problem = await system.openPath(path);
  if (problem) throw new Error(problem);
}
