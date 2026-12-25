/**
 * Markdown for conversation bubbles and file previews.
 *
 * The renderer (`markdown-render.tsx`, with `marked`) is a chunk of its own, so the first screen (pairing, the room
 * list) does not download or parse it. main.tsx asks for it at launch when a conversation opens first, and otherwise
 * once the first screen is up, so a room opened later finds it there; the service worker precaches the chunk with the
 * rest of the build, so it also arrives offline.
 *
 * Until it has run, and when it could not be loaded, a document shows as its plain text with its line breaks: nothing
 * of what the model wrote is hidden, and the bubble keeps about the height it will have. A failed load is asked for
 * again the next time a room or a document is drawn, at most once every `MARKDOWN_RETRY_MS`.
 */
import { signal } from "@preact/signals";
import { createContext, type JSX } from "preact";
import { useContext } from "preact/hooks";

import type { Token } from "marked";
import type { MacBlock } from "./mac-blocks";
import type { DrawLink } from "./markdown-render";

/**
 * How a text is read.
 *
 * - `document`: CommonMark, for files and other hard-wrapped texts. The default.
 * - `message`: CommonMark, and a line break inside a paragraph shows, as whoever wrote the message typed it.
 * - `macMessage`, `macDocument`: the blocks the Mac app reads (mac-blocks.ts). In a message a quote stays source text and a wide table
 *   turns into cards (PickyBubbleMarkdownContentView); a document has neither (PickyReadingDocument).
 */
export type MarkdownForm = "document" | "message" | "macMessage" | "macDocument";

/** The form of the texts below that do not name one. */
export const MarkdownFormContext = createContext<MarkdownForm>("document");

/** What a desktop card draws its own way in a `macMessage`. The same object for as long as the room is open. */
export interface MarkdownParts {
  link: DrawLink;
  code: (text: string, key: number) => JSX.Element;
  /** `macBlocks` and `lexLine`, for a page that keeps what they read. */
  blocks?: (text: string) => readonly MacBlock[];
  line?: (text: string) => Token[];
}

export const MarkdownPartsContext = createContext<MarkdownParts | undefined>(undefined);

export interface MarkdownProps {
  text: string;
  /** Opens an http(s) link outside the app. */
  onOpenExternal?: (url: string) => void;
  /** Opens the shell's read-only preview for a path written in this room. */
  onOpenFile?: (path: string) => void;
  /** Extra class on the wrapper, for example `md md--report`. */
  class?: string;
  form?: MarkdownForm;
  /** One line without block syntax, whatever it begins with. `label`: of a control, so a link in it is its words alone. */
  line?: "text" | "label" | undefined;
  parts?: MarkdownParts | undefined;
}

type Renderer = typeof import("./markdown-render");

/**
 * - `loading`: asked for, or not yet asked, and documents show as plain text.
 * - `ready`: documents are rendered.
 * - `plain`: the load failed or has taken longer than `MARKDOWN_WAIT_MS`; documents stay plain text until it arrives.
 *
 * The room decides where to open once this leaves `loading`, so the position is measured on the bubbles' final height
 * (RoomView.tsx).
 */
export type MarkdownRendererState = "loading" | "ready" | "plain";

export const markdownRendererState = signal<MarkdownRendererState>("loading");

/** How long a room waits for the renderer before it opens with the plain text. */
export const MARKDOWN_WAIT_MS = 2_000;

/**
 * A streaming reply draws its bubble many times a second; a page whose chunk the gateway no longer has (Picky updated)
 * asks again at this pace until the app reloads into the new build.
 */
export const MARKDOWN_RETRY_MS = 5_000;

const renderer = signal<Renderer | undefined>(undefined);
let pending: Promise<boolean> | undefined;
let failedAt = Number.NEGATIVE_INFINITY;

/** Loads the renderer once; a failed load is tried again on a later call. Resolves to whether it is there. */
export function loadMarkdownRenderer(): Promise<boolean> {
  if (renderer.peek()) return Promise.resolve(true);
  if (pending) return pending;
  if (Date.now() - failedAt < MARKDOWN_RETRY_MS) return Promise.resolve(false);
  const slow = setTimeout(() => {
    if (markdownRendererState.peek() === "loading") markdownRendererState.value = "plain";
  }, MARKDOWN_WAIT_MS);
  pending = import("./markdown-render").then(
    (module) => {
      clearTimeout(slow);
      renderer.value = module;
      markdownRendererState.value = "ready";
      return true;
    },
    () => {
      clearTimeout(slow);
      pending = undefined;
      failedAt = Date.now();
      markdownRendererState.value = "plain";
      return false;
    },
  );
  return pending;
}

export function Markdown(props: MarkdownProps): JSX.Element {
  return props.form ? drawn(props) : <Inherited {...props} />;
}

function Inherited(props: MarkdownProps): JSX.Element {
  return drawn({ ...props, form: useContext(MarkdownFormContext), parts: useContext(MarkdownPartsContext) });
}

/** Reads the renderer signal, so every document draws again, rendered, when the chunk arrives. */
function drawn(props: MarkdownProps): JSX.Element {
  const loaded = renderer.value;
  if (loaded) return loaded.renderMarkdown(props);
  void loadMarkdownRenderer();
  return (
    <div class={props.class ?? "md"}>
      <p class="md-plain">{props.text}</p>
    </div>
  );
}
