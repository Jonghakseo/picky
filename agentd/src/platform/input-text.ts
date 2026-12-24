/**
 * Text another program wrote to standard input. On Windows a pipe carries whatever code page the writer used (Windows PowerShell 5: the
 * console's, 949 on Korean Windows), and reading that as UTF-8 would silently replace every Korean letter (CW-08). There, text that is
 * not UTF-8 is refused, a byte order mark is dropped, and one for UTF-16 is followed. POSIX reads UTF-8 as before.
 */
export function decodeInputText(bytes: Buffer, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return bytes.toString("utf8");
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
  try {
    return new TextDecoder(utf16 ? "utf-16le" : "utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Standard input is not UTF-8 text. In Windows PowerShell run `$OutputEncoding = [Text.Encoding]::UTF8` first, or use PowerShell 7 or Git Bash.");
  }
}
