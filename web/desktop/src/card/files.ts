/**
 * Files a conversation names, as the page can show and open them. client-core checks that the conversation mentions the file, then
 * hands out its bytes in parts or has the shell open it; a page without a shell can show a file but not open one.
 */
import { signal, type ReadonlySignal, type Signal } from "@preact/signals";
import type { CommandFailure, CommandOutcome, ConversationFile } from "../../../client-core/src/page/protocol";
import type { PageSource } from "../page/source";

export type OpenResult = { ok: true } | { ok: false; error: CommandFailure };

/** A picture in the conversation. Its size is there before its bytes, so that its row never changes its height. */
export type Picture =
  | { state: "looking" }
  /** Gone, or no picture at all. */
  | { state: "gone" }
  /** Without an address its bytes are on their way; `isBroken`: they cannot be drawn. */
  | { state: "there"; width: number; height: number; address?: string; isBroken?: true };

export interface CardFiles {
  describe(path: string): Promise<ConversationFile | undefined>;
  /** An image as an address an `<img>` takes, or undefined when it is gone. */
  image(path: string): Promise<string | undefined>;
  /**
   * The same, at once: a stand-in that this puts right in every picture on the page once the bytes are here. The room asks for an
   * address while it draws.
   */
  imageAddress(path: string): string;
  /** What is known of it; the first question looks. Ask for the same path as often as it is drawn. */
  picture(path: string): ReadonlySignal<Picture>;
  /** Looks again, as a row does each time it appears: a file written anew at the same path is another picture. */
  lookAgain(path: string): void;
  /** Pictures whose size nobody knows yet. */
  looking: ReadonlySignal<number>;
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

interface HeldPicture { shown: Signal<Picture>; /** Of the file it was read from. */ version: string | undefined; isLooking: boolean }

const isPicture = (file: ConversationFile | undefined): file is ConversationFile => file?.mime?.startsWith("image/") === true;

/** Undefined for bytes that are no picture. */
async function drawnSize(address: string): Promise<{ width: number; height: number } | undefined> {
  const node = new Image();
  node.src = address;
  await node.decode().catch(() => undefined);
  return node.naturalWidth > 0 ? { width: node.naturalWidth, height: node.naturalHeight } : undefined;
}

export function cardFiles(source: PageSource, sessionId: string): CardFiles {
  const images = new Map<string, Promise<string | undefined>>();
  const loaded = new Map<string, string>();
  const made: string[] = [];
  let disposed = false;

  const describe = async (path: string): Promise<ConversationFile | undefined> => {
    const outcome = await source.command("file.describe", { sessionId, path });
    return outcome.ok ? outcome.value : undefined;
  };
  const bytesOf = async (file: ConversationFile): Promise<string | undefined> => {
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
  const read = async (path: string): Promise<string | undefined> => {
    const file = await describe(path);
    return isPicture(file) ? bytesOf(file) : undefined;
  };
  const pictures = new Map<string, HeldPicture>();
  const looking = signal(0);
  const show = (held: HeldPicture, next: Picture): void => {
    if (held.shown.peek().state === "looking") looking.value -= 1;
    held.shown.value = next;
  };
  const look = async (held: HeldPicture, path: string): Promise<void> => {
    if (held.isLooking) return;
    held.isLooking = true;
    const file = await describe(path);
    const version = isPicture(file) ? `${file.modifiedAt} ${file.size}` : undefined;
    if (!isPicture(file)) show(held, { state: "gone" });
    else if (version !== held.version) {
      if (file.pixels) show(held, { state: "there", ...file.pixels });
      const address = await bytesOf(file);
      const drawn = address === undefined ? undefined : await drawnSize(address);
      const size = file.pixels ?? drawn;
      show(held, !size ? { state: "gone" } : { state: "there", ...size, ...(drawn ? { address: address! } : { isBroken: true }) });
    }
    // One that could not be read is tried again the next time its row appears.
    const shown = held.shown.peek();
    held.version = shown.state === "there" && shown.address !== undefined ? version : undefined;
    held.isLooking = false;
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
    picture: (path) => {
      const known = pictures.get(path);
      if (known) return known.shown;
      const held: HeldPicture = { shown: signal<Picture>({ state: "looking" }), version: undefined, isLooking: false };
      pictures.set(path, held);
      // Not while something is being drawn.
      queueMicrotask(() => { looking.value += 1; void look(held, path); });
      return held.shown;
    },
    lookAgain: (path) => { const held = pictures.get(path); if (held && held.shown.peek().state !== "looking") void look(held, path); },
    looking,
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
