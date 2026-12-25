/**
 * Files a conversation names, as the page can show and open them. client-core checks that the conversation mentions the file, then
 * hands out its bytes in parts or has the shell open it; a page without a shell can show a file but not open one.
 */
import type { CommandFailure, CommandOutcome, ConversationFile } from "../../../client-core/src/page/protocol";
import type { PageSource } from "../page/source";

export type OpenResult = { ok: true } | { ok: false; error: CommandFailure };

export interface CardFiles {
  describe(path: string): Promise<ConversationFile | undefined>;
  /** An image as an address an `<img>` takes, or undefined when it is gone. */
  image(path: string): Promise<string | undefined>;
  /**
   * The same, at once: a stand-in that this puts right in every picture on the page once the bytes are here. The room asks for an
   * address while it draws.
   */
  imageAddress(path: string): string;
  open(path: string): Promise<OpenResult>;
  reveal(path: string): Promise<OpenResult>;
  dispose(): void;
}

/**
 * Nothing to see, and it tells one file from another, so that the picture it stands for can be found again. It has no size or shape of its
 * own: a picture whose size is known then keeps that place while it loads.
 */
const standIn = (path: string): string => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg"><desc>${path.replace(/[<&]/g, "_")}</desc></svg>`)}`;
/** No picture, for good: the room then says that the image is gone. */
const GONE = "data:,";

export function cardFiles(source: PageSource, sessionId: string): CardFiles {
  const images = new Map<string, Promise<string | undefined>>();
  const loaded = new Map<string, string>();
  const made: string[] = [];
  let disposed = false;

  const describe = async (path: string): Promise<ConversationFile | undefined> => {
    const outcome = await source.command("file.describe", { sessionId, path });
    return outcome.ok ? outcome.value : undefined;
  };
  const read = async (path: string): Promise<string | undefined> => {
    const file = await describe(path);
    if (!file?.mime?.startsWith("image/")) return undefined;
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for (let offset: number | null = 0; offset !== null; ) {
      const part: CommandOutcome<"file.read"> = await source.command("file.read", { fileId: file.fileId, offset });
      if (!part.ok) return undefined;
      parts.push(Uint8Array.from(atob(part.value.base64), (letter) => letter.charCodeAt(0)));
      offset = part.value.next;
    }
    if (disposed) return undefined;
    const address = URL.createObjectURL(new Blob(parts, { type: file.mime }));
    made.push(address);
    return address;
  };
  const image = (path: string): Promise<string | undefined> => {
    const known = images.get(path);
    if (known) return known;
    const reading = read(path);
    images.set(path, reading);
    // One that failed is read again the next time it is asked for: it may be written by then.
    void reading.then((address) => { if (address === undefined) images.delete(path); else loaded.set(path, address); });
    return reading;
  };
  const opened = async (path: string, reveal: boolean): Promise<OpenResult> => {
    const outcome = await source.command("shell.openFile", { sessionId, path, ...(reveal ? { reveal } : {}) });
    return outcome.ok ? { ok: true } : outcome;
  };
  return {
    describe,
    image,
    imageAddress: (path) => {
      const address = loaded.get(path);
      if (address) return address;
      const placeholder = standIn(path);
      void image(path).then((found) => {
        for (const node of document.querySelectorAll("img")) if (node.getAttribute("src") === placeholder) node.src = found ?? GONE;
      });
      return placeholder;
    },
    open: (path) => opened(path, false),
    reveal: (path) => opened(path, true),
    dispose: () => {
      disposed = true;
      for (const address of made) URL.revokeObjectURL(address);
    },
  };
}
