/**
 * The image files a composer attached to a message. A send appends attachment paths to the words, one per line
 * (`PickyComposerPolicy.submissionText`, `submissionTextWithAttachments`); before a message that starts with `!` the
 * paths go first. A list of waiting messages reads them back here to show the images. Display only: the message text
 * itself is what gets sent and edited. Swift mirror: `PickyAttachedImagePaths`.
 */
export interface AttachedImagePaths {
  /** Image paths in the order they were attached. */
  imagePaths: string[];
  /** The message without those lines. Empty when it was images only. */
  remainingText: string;
}

const IMAGE_EXTENSION = /[^/]\.(png|jpe?g|gif|webp|heic|heif|tiff?|bmp)$/i;

/**
 * A line a composer appended for an attachment. A slash command with arguments (`/review /tmp/shot.png`) also starts with `/`: its first
 * word has no second `/`, where a path with a space in it (`/Users/me/Screen Shot 1.png`) does.
 */
function isAttachmentLine(line: string): boolean {
  // A pasted `picky://` link is a chip in the composer and is appended among the file paths.
  if (line.startsWith("~/") || line.startsWith("picky://")) return true;
  if (!line.startsWith("/")) return false;
  const firstWord = line.trimEnd().split(/\s/, 1)[0]!;
  return firstWord.length === line.trimEnd().length || firstWord.indexOf("/", 1) > 0;
}

export function attachedImagePaths(text: string): AttachedImagePaths {
  const lines = text.split("\n");
  // The run of attachment lines that ends the message, and the one that leads it when a `!` line follows.
  let trailingStart = lines.length;
  while (trailingStart > 0 && isAttachmentLine(lines[trailingStart - 1]!)) trailingStart -= 1;
  let leadingEnd = 0;
  while (leadingEnd < trailingStart && isAttachmentLine(lines[leadingEnd]!)) leadingEnd += 1;
  if (!lines[leadingEnd]?.trimStart().startsWith("!")) leadingEnd = 0;

  const imagePaths: string[] = [];
  const remaining: string[] = [];
  for (const [index, line] of lines.entries()) {
    const attached = index < leadingEnd || index >= trailingStart;
    if (attached && IMAGE_EXTENSION.test(line.trimEnd())) imagePaths.push(line.trimEnd());
    else remaining.push(line);
  }
  return imagePaths.length === 0 ? { imagePaths, remainingText: text } : { imagePaths, remainingText: remaining.join("\n").trim() };
}

/** What a waiting row shows for the message: its words, or the attached files' names when there are no words. */
export function attachedImageDisplayText(attached: AttachedImagePaths): string {
  if (attached.remainingText.length > 0) return attached.remainingText;
  return attached.imagePaths.map((path) => path.slice(path.lastIndexOf("/") + 1)).join(", ");
}
