/**
 * Shares from other apps (Android's share sheet, the manifest's `share_target`). The service worker answers the POST
 * itself, so what was shared never reaches the gateway: it keeps the items in this device's Cache Storage for a short
 * while and sends the app to `/share?id=<id>`, where the person picks the room whose composer gets them. Nothing is sent
 * without the person tapping Send there. A post whose origin the worker cannot confirm is kept too, marked `unverified`,
 * and the share screen asks the person first (plan decision 20).
 *
 * Shared by the service worker (`sw.ts`, which saves) and the page (`screens/ShareScreen.tsx`, which reads and deletes),
 * so it uses only what both have: Cache Storage, `Request`, `Response`, `Blob`, `File`, `FormData`.
 */
import { REMOTE_LIMITS, SHARE_TARGET_PATH } from "@src/remote/constants";
import { isShrinkablePhoto } from "@ui/room/policy/photo-types";

export const SHARE_CACHE = "picky-share-v1";
/**
 * A camera photo is kept up to this size: the composer shrinks it (#67, @ui/room/policy/upload-image.ts) and checks the
 * upload limit on what it would send, as for a photo picked in the room. Other files are held to the upload limit here.
 */
export const SHARED_PHOTO_MAX_BYTES = 64 * 1024 * 1024;

/** A share nobody picked a room for is removed after this long (and when the person cancels or picks one). */
export const SHARE_TTL_MS = 30 * 60 * 1000;
const KEY_PREFIX = "/__picky_share/";

export interface SharedFileInfo {
  name: string;
  type: string;
  size: number;
}

export interface SharedItem {
  id: string;
  savedAt: number;
  title: string;
  text: string;
  url: string;
  files: SharedFileInfo[];
  /** Files left out: over the count or size limit, or empty. */
  skipped: number;
  /**
   * The post did not look like the device's share sheet (`shareFromDevice` false): another web page may have sent it. The
   * share screen shows everything and asks before offering a room, and its text never joins a draft without asking.
   */
  unverified?: true;
}

/** The service worker answers a request itself only when it is a share posted to this app. */
export function isShareTargetPost(method: string, requestUrl: string, origin: string): boolean {
  if (method !== "POST") return false;
  const url = new URL(requestUrl);
  return url.origin === origin && url.pathname === SHARE_TARGET_PATH;
}

/**
 * Whether a share post looks like the device's share sheet rather than another web page submitting a form to this
 * address. A page's form arrives with `Sec-Fetch-Site: cross-site` or `same-site` and that page as its referrer; the
 * share sheet's has no referrer, and `none` or no fetch metadata at all (a service worker may not see these headers).
 * What Android's share sheet really sends was not checked on a device, so a post that fails this is kept as `unverified`
 * rather than refused (a share sheet that failed it would otherwise make sharing silently useless): the share screen shows
 * it and asks first. A page that hides its referrer and whose metadata the worker cannot see still passes, so the share
 * screen's own rule stays the guard: nothing reaches a conversation without the person picking a room and tapping Send.
 */
export function shareFromDevice(secFetchSite: string | null, referrer: string, origin: string): boolean {
  if (secFetchSite !== null && secFetchSite !== "none" && secFetchSite !== "same-origin") return false;
  if (!referrer || referrer === "about:client") return true;
  try {
    return new URL(referrer).origin === origin;
  } catch {
    return false;
  }
}

/** The shell answers before the app runs, so `/share` is where the redirect goes; the app reads the rest. */
export function shareScreenUrl(id: string | undefined): string {
  return id ? `/share?id=${encodeURIComponent(id)}` : "/share?failed=1";
}

/** Text fields as the manifest names them (`title`, `text`, `url`) and the files under `files`, within the limits. */
export function readSharedForm(form: Pick<FormData, "get" | "getAll">): { title: string; text: string; url: string; files: File[]; skipped: number } {
  const field = (name: string): string => {
    const value = form.get(name);
    return typeof value === "string" ? value.slice(0, REMOTE_LIMITS.textChars) : "";
  };
  const files: File[] = [];
  let skipped = 0;
  for (const entry of form.getAll("files")) {
    if (typeof entry === "string") continue;
    const limit = isShrinkablePhoto(entry.type) ? SHARED_PHOTO_MAX_BYTES : REMOTE_LIMITS.uploadBytes;
    if (entry.size === 0 || entry.size > limit || files.length >= REMOTE_LIMITS.uploadsPerMessage) {
      skipped += 1;
      continue;
    }
    files.push(entry as File);
  }
  return { title: field("title").trim(), text: field("text").trim(), url: field("url").trim(), files, skipped };
}

function metaKey(id: string): string {
  return `${KEY_PREFIX}${encodeURIComponent(id)}/meta`;
}

/** A file carries its share's time, so a sweep can tell a share still being saved (no record yet) from a leftover. */
function fileKey(id: string, index: number, savedAt: number): string {
  return `${KEY_PREFIX}${encodeURIComponent(id)}/file/${index}?t=${savedAt}`;
}

export async function saveShare(storage: CacheStorage, id: string, form: ReturnType<typeof readSharedForm>, now: number, unverified = false): Promise<void> {
  const cache = await storage.open(SHARE_CACHE);
  const item: SharedItem = {
    id,
    savedAt: now,
    title: form.title,
    text: form.text,
    url: form.url,
    files: form.files.map((file) => ({ name: file.name, type: file.type, size: file.size })),
    skipped: form.skipped,
    ...(unverified ? { unverified: true as const } : {}),
  };
  await Promise.all(form.files.map((file, index) => cache.put(fileKey(id, index, now), new Response(file, { headers: { "content-type": file.type || "application/octet-stream" } }))));
  await cache.put(metaKey(id), new Response(JSON.stringify(item), { headers: { "content-type": "application/json" } }));
}

/**
 * What the service worker does with a share post: keeps it under a new id, marked `unverified` when it did not look like the
 * share sheet's (`shareFromDevice`), and answers with the id. Undefined when the form could not be read or kept.
 */
export async function keepSharePost(storage: CacheStorage, request: Request, origin: string, id: string, now: number): Promise<string | undefined> {
  const unverified = !shareFromDevice(request.headers.get("sec-fetch-site"), request.referrer, origin);
  try {
    await pruneShares(storage, now).catch(() => undefined);
    await saveShare(storage, id, readSharedForm(await request.formData()), now, unverified);
    return id;
  } catch {
    return undefined;
  }
}

/** The share and its files, or undefined when it is gone (used, cancelled, expired, or another device's cache). */
export async function loadShare(storage: CacheStorage, id: string, now: number): Promise<{ item: SharedItem; files: File[] } | undefined> {
  const cache = await storage.open(SHARE_CACHE);
  const meta = await cache.match(metaKey(id));
  if (!meta) return undefined;
  const item = (await meta.json()) as SharedItem;
  if (now - item.savedAt > SHARE_TTL_MS) {
    await deleteShare(storage, id);
    return undefined;
  }
  const files: File[] = [];
  for (const [index, info] of item.files.entries()) {
    const response = await cache.match(fileKey(id, index, item.savedAt));
    if (!response) continue;
    files.push(new File([await response.blob()], info.name, { type: info.type }));
  }
  return { item, files };
}

export async function deleteShare(storage: CacheStorage, id: string): Promise<void> {
  const cache = await storage.open(SHARE_CACHE);
  const prefix = `${KEY_PREFIX}${encodeURIComponent(id)}/`;
  for (const request of await cache.keys()) {
    if (new URL(request.url).pathname.startsWith(prefix)) await cache.delete(request);
  }
}

/**
 * Removes every share older than `SHARE_TTL_MS`, and files left without their record once they are that old too. A share
 * being saved meanwhile (another share arriving, its files written before its record) keeps its files.
 */
export async function pruneShares(storage: CacheStorage, now: number): Promise<void> {
  const cache = await storage.open(SHARE_CACHE);
  const keys = await cache.keys();
  const alive = new Set<string>();
  for (const request of keys) {
    const path = new URL(request.url).pathname;
    if (!path.endsWith("/meta")) continue;
    const item = (await (await cache.match(request))?.json().catch(() => undefined)) as SharedItem | undefined;
    if (item && now - item.savedAt <= SHARE_TTL_MS) alive.add(path.slice(0, -"meta".length));
    else await cache.delete(request);
  }
  for (const request of keys) {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/meta")) continue;
    const owner = url.pathname.replace(/file\/\d+$/, "");
    const savedAt = Number(url.searchParams.get("t"));
    const expired = !Number.isFinite(savedAt) || now - savedAt > SHARE_TTL_MS;
    if (!alive.has(owner) && expired) await cache.delete(request);
  }
}

/**
 * What lands in the composer: the shared text, and the title and the link when the text does not already hold them
 * (Android apps put the link in `text`, or the page title in `title` and the link in `url`). Added after a draft the
 * room already has, on a line of its own.
 */
export function sharedDraft(existingDraft: string, shared: Pick<SharedItem, "title" | "text" | "url">): string {
  const lines: string[] = [];
  if (shared.title && !shared.text.includes(shared.title) && !shared.url.includes(shared.title)) lines.push(shared.title);
  if (shared.text) lines.push(shared.text);
  if (shared.url && !shared.text.includes(shared.url)) lines.push(shared.url);
  const added = lines.join("\n");
  if (!added) return existingDraft;
  if (existingDraft.trim().length === 0) return added;
  return `${existingDraft.replace(/\s+$/, "")}\n${added}`;
}

/**
 * Characters that change the direction text is drawn in (LRE, RLE, PDF, LRO, RLO, the isolates, LRM, RLM). A page that posts
 * a share could use them to make a link or a name read differently from what it is, so a share whose origin was not
 * confirmed shows them (`showingBidiControls`) and puts its text in without them (`withoutBidiControls`): what lands in the
 * composer is what was shown, minus the marks.
 */
const BIDI_CONTROLS = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

export function withoutBidiControls(text: string): string {
  return text.replace(BIDI_CONTROLS, "");
}

/** Each control as a visible mark, such as `⟨U+202E⟩`. */
export function showingBidiControls(text: string): string {
  return text.replace(BIDI_CONTROLS, (control) => `⟨U+${control.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`);
}

/** A share's text fields without direction controls, for a share whose origin was not confirmed. */
export function sharedTextWithoutBidiControls<Item extends Pick<SharedItem, "title" | "text" | "url">>(item: Item): Item {
  return { ...item, title: withoutBidiControls(item.title), text: withoutBidiControls(item.text), url: withoutBidiControls(item.url) };
}
