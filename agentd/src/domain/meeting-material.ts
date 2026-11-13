import { z } from "zod";
import { isoTimestamp } from "../protocol-base.js";

/**
 * A meeting's materials (자료): what the briefing before the meeting and the notes after it read besides the transcript. A material is
 * a link Picky read and boiled down to a short text, or a text the user wrote. Only that text is kept, never the document itself.
 *
 * Which links can be read is not decided here. A link is handed whole to a Task worker in the primary, which opens it with whatever
 * tool or skill the user has for it, so a new kind of source (a Jira issue, a GitHub pull request, a web page) needs no change to
 * these shapes: the Host keeps the URL, and the app names the row from the URL's host.
 */

/** The most materials one meeting keeps. Links past it in a memo are left as plain text. */
export const MEETING_MATERIALS_MAX = 20;
/** A text the user wrote or pasted is kept as written, up to this long. */
export const MEETING_MATERIAL_TEXT_MAX_CHARS = 8000;
/** What Picky keeps of a link it read. */
export const MEETING_MATERIAL_SUMMARY_MAX_CHARS = 4000;
export const MEETING_MATERIAL_TITLE_MAX_CHARS = 200;
const URL_MAX_CHARS = 2000;

/**
 * Where a material came from. `memo` and `context`: a link the user wrote there; it follows that document and leaves when the link is
 * deleted from it. `briefing`: a document the briefing's Task opened by itself. `added`: the user added it to the materials directly.
 */
export const MeetingMaterialOriginSchema = z.enum(["memo", "context", "briefing", "added"]);
export type MeetingMaterialOrigin = z.infer<typeof MeetingMaterialOriginSchema>;

/**
 * Why a link could not be read, whatever its source. `noTool`: the worker has nothing that opens this kind of link. `noAccess`: a
 * sign-in or a permission is missing. `notFound`: nothing is there. `timedOut`: the read took too long. `failed`: anything else.
 */
export const MeetingMaterialFailureSchema = z.enum(["noTool", "noAccess", "notFound", "timedOut", "failed"]);
export type MeetingMaterialFailure = z.infer<typeof MeetingMaterialFailureSchema>;

export const MeetingMaterialSchema = z.object({
  id: z.string().min(1).max(64),
  origin: MeetingMaterialOriginSchema,
  /** Absent for a text the user wrote that belongs to no link. */
  url: z.string().max(URL_MAX_CHARS).optional(),
  /** The document's title once read; before that, the link shortened; for a text, its first line or the name the user gave. */
  title: z.string().min(1).max(MEETING_MATERIAL_TITLE_MAX_CHARS),
  /** `reading`: a Task is opening the link. `read`: `text` is there. `failed`: `failure` says why. */
  state: z.enum(["reading", "read", "failed"]),
  text: z.string().max(MEETING_MATERIAL_TEXT_MAX_CHARS).optional(),
  /** Who wrote `text`: Picky boiled the document down, or the user wrote it (also for a link whose content they pasted). */
  textBy: z.enum(["picky", "user"]).optional(),
  failure: MeetingMaterialFailureSchema.optional(),
  readAt: isoTimestamp.optional(),
  createdAt: isoTimestamp,
  updatedAt: isoTimestamp,
});
export type MeetingMaterial = z.infer<typeof MeetingMaterialSchema>;

/** What reading one link gave: a title and the boiled-down text, or why it could not be read. */
export const MeetingMaterialReadResultSchema = z.object({
  title: z.string().max(400).optional(),
  text: z.string().max(20_000).optional(),
  failure: MeetingMaterialFailureSchema.optional(),
});
export type MeetingMaterialReadResult = z.infer<typeof MeetingMaterialReadResultSchema>;

export interface MeetingMaterialReadRequest {
  meetingId: string;
  url: string;
  /** The meeting the material is for, so the reader keeps what concerns it. */
  title: string;
  attendees: string[];
}

/** Reads one link in the primary with a Task worker. Rejects only when the primary could not be asked; a link that cannot be read is a result with `failure`. */
export interface MeetingMaterialReader {
  read(request: MeetingMaterialReadRequest, signal?: AbortSignal): Promise<MeetingMaterialReadResult>;
}

/** A document the briefing's Task opened by itself, as it reports it. */
export const MeetingBriefingSourceSchema = z.object({
  url: z.string().min(1).max(URL_MAX_CHARS),
  title: z.string().min(1).max(400),
  text: z.string().min(1).max(MEETING_MATERIAL_SUMMARY_MAX_CHARS),
});
export type MeetingBriefingSource = z.infer<typeof MeetingBriefingSourceSchema>;

/** A material as a prompt reads it: the text when there is one, otherwise only that the link is there and was not read. */
export interface MeetingPromptMaterial {
  title: string;
  url?: string;
  text?: string;
}

export function promptMaterials(materials: readonly Pick<MeetingMaterial, "title" | "url" | "text" | "state">[]): MeetingPromptMaterial[] {
  return materials.map((material) => ({
    title: material.title,
    ...(material.url ? { url: material.url } : {}),
    ...(material.state === "read" && material.text ? { text: material.text } : {}),
  }));
}

const LINK = /https?:\/\/[^\s<>"'`]+/giu;
const CLOSERS: Readonly<Record<string, string>> = { ")": "(", "]": "[" };

/** A link as it stands in running text, without the punctuation that only ends the sentence or closes a Markdown link around it. */
function trimLink(raw: string): string {
  let link = raw;
  for (;;) {
    const last = link.at(-1);
    if (last === undefined) return link;
    if (".,;:!?*_~".includes(last)) {
      link = link.slice(0, -1);
      continue;
    }
    const opener = CLOSERS[last];
    // `[title](https://example.com/a)` ends with a bracket that is not the link's; `https://en.wikipedia.org/wiki/A_(b)` keeps its own.
    if (opener !== undefined && link.split(last).length > link.split(opener).length) {
      link = link.slice(0, -1);
      continue;
    }
    return link;
  }
}

/** The http(s) links written in a text, in order, each once. */
export function extractLinks(text: string | undefined): string[] {
  if (!text) return [];
  const links: string[] = [];
  for (const match of text.matchAll(LINK)) {
    const link = trimLink(match[0]);
    if (link.length > URL_MAX_CHARS || !isHttpUrl(link) || links.includes(link)) continue;
    links.push(link);
  }
  return links;
}

function isHttpUrl(text: string): boolean {
  try {
    const url = new URL(text);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname.includes(".");
  } catch {
    return false;
  }
}

/** The link, when the whole text is one link and nothing else. */
export function soleLink(text: string): string | undefined {
  const trimmed = text.trim();
  if (/\s/u.test(trimmed)) return undefined;
  const [link] = extractLinks(trimmed);
  return link === trimmed ? link : undefined;
}

/** What a link is called until it is read: its host and path, without the scheme, `www.`, the query, and a trailing slash. */
export function linkTitle(link: string): string {
  try {
    const url = new URL(link);
    const title = `${url.hostname.replace(/^www\./u, "")}${url.pathname.replace(/\/$/u, "")}`;
    return cutTitle(title || link);
  } catch {
    return cutTitle(link);
  }
}

/** What a text is called when the user gave it no name: its first line without Markdown marks. */
export function textTitle(text: string): string {
  const line = text.split(/\r\n?|\n/u).map((raw) => raw.replace(/^\s*(?:#{1,6}\s+|[-*+•]\s+|\d+[.)]\s+|>\s*)/u, "").replace(/\*\*|__|`/gu, "").trim()).find((raw) => raw !== "");
  return cutTitle(line ?? text.trim(), 60);
}

export function cutTitle(title: string, max = MEETING_MATERIAL_TITLE_MAX_CHARS): string {
  const characters = [...title.trim()];
  return characters.length <= max ? characters.join("") : `${characters.slice(0, max - 1).join("")}…`;
}

export interface LinkMaterialPlan {
  /** Links that become materials, to be read. */
  add: Array<{ url: string; origin: "memo" | "context" }>;
  /** Materials whose link left both documents. */
  remove: string[];
  /** Materials whose link moved from one document to the other. */
  retag: Array<{ id: string; origin: "memo" | "context" }>;
}

/**
 * What the materials become after the memo or the context changed. A link in either is a material; one in both belongs to the memo.
 * A link the user added directly, or the briefing found, stays as it is when the same link is also written in a document, and it
 * is not removed when that link is deleted there. New links past `room` are left out.
 */
export function planLinkMaterials(
  existing: readonly Pick<MeetingMaterial, "id" | "url" | "origin">[],
  documents: { memo?: string | undefined; context?: string | undefined },
  room: number,
): LinkMaterialPlan {
  const wanted = new Map<string, "memo" | "context">();
  for (const link of extractLinks(documents.context)) wanted.set(link, "context");
  for (const link of extractLinks(documents.memo)) wanted.set(link, "memo");
  const plan: LinkMaterialPlan = { add: [], remove: [], retag: [] };
  const known = new Set<string>();
  for (const material of existing) {
    if (material.url === undefined) continue;
    known.add(material.url);
    if (material.origin !== "memo" && material.origin !== "context") continue;
    const origin = wanted.get(material.url);
    if (origin === undefined) plan.remove.push(material.id);
    else if (origin !== material.origin) plan.retag.push({ id: material.id, origin });
  }
  let left = room + plan.remove.length;
  for (const [url, origin] of wanted) {
    if (known.has(url) || left <= 0) continue;
    plan.add.push({ url, origin });
    left -= 1;
  }
  return plan;
}
