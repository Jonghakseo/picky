// What the Mac reads from a file's bytes before showing or counting it
// (Picky/Sessions/PickyGitRepositoryStatus.swift `untrackedFileContent`,
// `textFileLineCount`; Picky/HUD/Review/PickyReviewGitService.swift
// `textContent`; that Swift code was deleted in step 3a-3c). I/O stays with the caller; these take bytes.

/** Git calls a file binary when its first 8,000 bytes hold a NUL. */
export const BINARY_PROBE_BYTES = 8_000;

export function isBinaryContent(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, BINARY_PROBE_BYTES);
  for (let index = 0; index < end; index += 1) {
    if (bytes[index] === 0) return true;
  }
  return false;
}

/**
 * The lines `git diff --numstat` would count as added for these bytes: every
 * newline, plus a last line that has no newline. An empty file has none.
 */
export function countTextLines(bytes: Uint8Array): number {
  let newlines = 0;
  for (const byte of bytes) {
    if (byte === 0x0a) newlines += 1;
  }
  const last = bytes[bytes.length - 1];
  return last !== undefined && last !== 0x0a ? newlines + 1 : newlines;
}

/** Git prints file contents as they are on disk; bytes that are not UTF-8 become U+FFFD. */
export function decodeUtf8Lossy(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
}

/** Text split into lines: a trailing newline adds no empty last line, and a CR before an LF is dropped. */
export function splitTextLines(text: string): string[] {
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}
