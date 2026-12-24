/**
 * Copy to the clipboard with the bubble's feedback: the control reads "Copied"
 * for a moment and then goes back. Shared by a bubble's Copy action and a code
 * block's copy button.
 */
import { useEffect, useRef, useState } from "preact/hooks";

/** How long the control reads "Copied", as the bubble action always did. */
export const COPIED_FEEDBACK_MS = 1500;

/**
 * Writes `text` and answers whether it landed. A page without clipboard access
 * (or a refused write) answers false; there is no other place to put the text.
 */
export async function writeClipboard(text: string, clipboard: Pick<Clipboard, "writeText"> | undefined = globalThis.navigator?.clipboard): Promise<boolean> {
  if (!clipboard) return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function useCopyFeedback(): { copied: boolean; copy: (text: string) => void } {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  function copy(text: string): void {
    void writeClipboard(text).then((written) => {
      if (!written) return;
      setCopied(true);
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    });
  }
  return { copied, copy };
}
