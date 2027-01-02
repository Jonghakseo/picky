import { REPORT_ARTIFACT_TOOL_NAME } from "../domain/artifacts.js";
import { attachedImagePaths } from "../domain/attached-image-paths.js";

/**
 * Which Mac files a session makes reachable from the phone
 * (docs/remote-pwa-implementation.md 2.3, "Mac files").
 *
 * The phone may open a file only because the conversation already mentions it.
 * That keeps `/api/files/*` from becoming a remote file browser: there is no
 * "list a directory" and no path the conversation does not name. A message
 * that waits to be sent counts too, for the images it will send.
 *
 * Pure, so the allowlist can be tested without a filesystem.
 */
/**
 * The parts of a conversation that can mention a file. A Pickle's session
 * satisfies it as is; the Picky room builds one from its transcript.
 */
export interface FileReferenceSource {
  cwd?: string;
  messages?: ReadonlyArray<{ text?: string; screenContext?: { screenshots: ReadonlyArray<{ path: string }> } }>;
  tools?: ReadonlyArray<{ name?: string; argsPreview?: string }>;
  artifacts?: ReadonlyArray<{ path?: string }>;
  changedFiles?: ReadonlyArray<{ path?: string }>;
  /** Messages that have not been sent yet. Only the images they carry count, never a link in their words. */
  queuedFollowUps?: ReadonlyArray<WaitingMessage & { displayText?: string }>;
  heldInputs?: ReadonlyArray<WaitingMessage>;
  scheduledMessages?: ReadonlyArray<WaitingMessage>;
}

interface WaitingMessage {
  text: string;
  screenContext?: { screenshots: ReadonlyArray<{ path: string }> };
}

/** Tool arguments that name a file. Mirrors the HUD's tool-detail rendering. */
const PATH_ARGUMENT_KEYS = new Set(["path", "file_path", "filePath", "paths", "image", "images", "imagePath", "image_path"]);

/** `[label](target)`, including the `<...>` form and an optional title. */
const MARKDOWN_LINK = /\[(?:\\.|[^\]\\])*\]\(\s*(<[^>]*>|[^()\s]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;

export function extractFileReferences(session: FileReferenceSource): string[] {
  const references = new Set<string>();

  for (const message of session.messages ?? []) {
    if (message.text) collectMarkdownLinks(message.text, references);
    // Screenshots the user sent with a message are shown under that bubble.
    for (const screenshot of message.screenContext?.screenshots ?? []) references.add(screenshot.path);
  }
  collectWaitingImages(session, references);
  for (const tool of session.tools ?? []) {
    // A rejected or pending report must not grant access. Its accepted path comes from artifacts below.
    if (tool.name === REPORT_ARTIFACT_TOOL_NAME) continue;
    if (tool.argsPreview) collectToolArgumentPaths(tool.argsPreview, references);
  }
  for (const artifact of session.artifacts ?? []) {
    if (artifact.path) references.add(artifact.path);
  }
  for (const changed of session.changedFiles ?? []) {
    if (changed.path) references.add(changed.path);
  }
  return [...references];
}

/** A waiting message shows the images it will send: its screenshots and the image files attached to its words. */
function collectWaitingImages(session: FileReferenceSource, into: Set<string>): void {
  const waiting: Array<WaitingMessage & { displayText?: string }> = [...(session.heldInputs ?? []), ...(session.queuedFollowUps ?? []), ...(session.scheduledMessages ?? [])];
  for (const message of waiting) {
    for (const screenshot of message.screenContext?.screenshots ?? []) into.add(screenshot.path);
    for (const path of attachedImagePaths(message.displayText ?? message.text).imagePaths) into.add(path);
  }
}

export function collectMarkdownLinks(text: string, into: Set<string>): void {
  for (const match of text.matchAll(MARKDOWN_LINK)) {
    const raw = match[1].startsWith("<") ? match[1].slice(1, -1) : match[1];
    const target = localLinkTarget(raw);
    if (target) into.add(target);
  }
}

/**
 * `http(s)` links open in the browser and anything else is plain text, so only
 * bare paths and `file:` URLs become file references.
 */
export function localLinkTarget(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("#")) return undefined;
  if (trimmed.toLowerCase().startsWith("file://")) {
    try {
      return decodeURIComponent(new URL(trimmed).pathname);
    } catch {
      return undefined;
    }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return undefined;
  const [withoutFragment] = trimmed.split("#");
  const [path] = withoutFragment.split("?");
  return path || undefined;
}

function collectToolArgumentPaths(argsPreview: string, into: Set<string>): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(argsPreview);
  } catch {
    return;
  }
  walkArguments(parsed, into, 0);
}

function walkArguments(value: unknown, into: Set<string>, depth: number): void {
  if (depth > 6 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) walkArguments(item, into, depth + 1);
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (PATH_ARGUMENT_KEYS.has(key)) addPathValue(item, into);
    walkArguments(item, into, depth + 1);
  }
}

function addPathValue(value: unknown, into: Set<string>): void {
  if (typeof value === "string" && value.trim()) into.add(value.trim());
  if (!Array.isArray(value)) return;
  for (const item of value) {
    if (typeof item === "string" && item.trim()) into.add(item.trim());
  }
}
