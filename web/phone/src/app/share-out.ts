/**
 * "Share" to another app on the phone (the Web Share API): a report, an agent's reply, a previewed file. Shown only where
 * the browser can share what it would share (`navigator.share`, checked with `canShare`): Android Chrome and iOS Safari
 * can, most computer browsers cannot, and there the button is not drawn. A share starts only from a tap on it.
 */

export interface ShareCapableNavigator {
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data: ShareData) => boolean;
}

function browserNavigator(): ShareCapableNavigator | undefined {
  return globalThis.navigator as ShareCapableNavigator | undefined;
}

export function canShareText(navigator: ShareCapableNavigator | undefined = browserNavigator()): boolean {
  if (typeof navigator?.share !== "function") return false;
  try {
    return navigator.canShare?.({ text: "Picky" }) ?? true;
  } catch {
    return false;
  }
}

/** Whether these files can go: the browser keeps its own list of types it will share (`canShare`). */
export function canShareFiles(files: File[], navigator: ShareCapableNavigator | undefined = browserNavigator()): boolean {
  if (typeof navigator?.share !== "function" || typeof navigator.canShare !== "function") return false;
  try {
    return navigator.canShare({ files });
  } catch {
    return false;
  }
}

/**
 * `notAllowed`: the tap may have expired during download, or browser policy rejected the file.
 */
export type ShareOutcome = "shared" | "cancelled" | "notAllowed" | "failed";

export async function shareOut(data: ShareData, navigator: ShareCapableNavigator | undefined = browserNavigator()): Promise<ShareOutcome> {
  if (typeof navigator?.share !== "function") return "failed";
  try {
    await navigator.share(data);
    return "shared";
  } catch (error) {
    // The person closed the share sheet.
    if (error instanceof Error && error.name === "AbortError") return "cancelled";
    return error instanceof Error && error.name === "NotAllowedError" ? "notAllowed" : "failed";
  }
}

export type PreviewShareKind = "image" | "pdf" | "text" | "markdown" | "html" | "svg" | "binary" | "directory";

/**
 * How a previewed file is shared: as the file when the browser shares that type, or (text and Markdown the browser
 * will not take as a file, such as `.md` on Android Chrome) as its text when the preview holds all of it. Images and PDFs
 * have no fallback, and nothing else is offered.
 */
export function previewSharePlan(
  file: { kind: PreviewShareKind; truncated?: boolean | undefined },
  support: { files: boolean; text: boolean; android?: boolean },
): "file" | "text" | null {
  switch (file.kind) {
    case "image":
    case "pdf":
      return support.files ? "file" : null;
    case "text":
    case "markdown":
      // Android Chrome can approve .md in canShare and still deny the actual share.
      if (file.kind === "markdown" && support.android && support.text && !file.truncated) return "text";
      if (support.files) return "file";
      return support.text && file.truncated !== true ? "text" : null;
    default:
      return null;
  }
}

/** The type a previewed file is shared under. */
export function previewShareType(kind: PreviewShareKind, name: string): string {
  if (kind === "pdf") return "application/pdf";
  if (kind === "image") {
    const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
    const known: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic" };
    return known[extension] ?? "image/png";
  }
  return "text/plain";
}
