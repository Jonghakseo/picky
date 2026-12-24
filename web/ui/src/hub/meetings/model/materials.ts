/** What a material's row says and offers (`PickyHubMeetingMaterialsPresentation`). */
import { hubTokens } from "../../../desktop/tokens/hub";
import type { SymbolName } from "../../../icon/Icon";
import { t } from "../../../i18n";
import type { MeetingMaterial } from "../types";
import { isSameDay, monthDay, timeOfDay } from "./format";

interface Source {
  name: string;
  symbol: SymbolName;
}
/** Names and symbols only: which links can be read is up to the tools of the Task that reads them. */
const SOURCES: readonly { host: string; path?: string; source: Source }[] = [
  { host: "notion.so", source: { name: "Notion", symbol: "doc.text" } },
  { host: "notion.site", source: { name: "Notion", symbol: "doc.text" } },
  { host: "slack.com", source: { name: "Slack", symbol: "bubble.left.and.bubble.right" } },
  { host: "github.com", source: { name: "GitHub", symbol: "chevron.left.forwardslash.chevron.right" } },
  { host: "atlassian.net", path: "/wiki", source: { name: "Confluence", symbol: "doc.text" } },
  { host: "atlassian.net", source: { name: "Jira", symbol: "checklist" } },
  { host: "linear.app", source: { name: "Linear", symbol: "checklist" } },
  { host: "docs.google.com", source: { name: "Google Docs", symbol: "doc.text" } },
  { host: "drive.google.com", source: { name: "Google Drive", symbol: "folder" } },
  { host: "figma.com", source: { name: "Figma", symbol: "square.on.circle" } },
];

/** Undefined for a text that belongs to no link. */
export function sourceOf({ url: link }: MeetingMaterial): Source | undefined {
  if (link === undefined || !URL.canParse(link)) return undefined;
  const { hostname, pathname } = new URL(link);
  const known = SOURCES.find(({ host, path }) => (hostname === host || hostname.endsWith(`.${host}`)) && (!path || pathname.startsWith(path)));
  return known?.source ?? { name: hostname.replace(/^www\./, ""), symbol: "globe" };
}
/** A link nobody has read is only a link, whatever its host. */
export const symbolOf = (material: MeetingMaterial): SymbolName => (material.url !== undefined && material.state !== "read" ? "link" : (sourceOf(material)?.symbol ?? "text.alignleft"));

const ORIGIN_KEY: Record<MeetingMaterial["origin"], string> = {
  memo: "hub.meetings.materials.origin.memo",
  context: "hub.meetings.materials.origin.context",
  briefing: "hub.meetings.materials.origin.briefing",
  added: "hub.meetings.materials.origin.added",
};
const FAILURE_KEY: Record<NonNullable<MeetingMaterial["failure"]>, string> = {
  noTool: "hub.meetings.materials.failure.noTool",
  noAccess: "hub.meetings.materials.failure.noAccess",
  notFound: "hub.meetings.materials.failure.notFound",
  timedOut: "hub.meetings.materials.failure.timedOut",
  failed: "hub.meetings.materials.failure.failed",
};
export const materialFailure = ({ failure }: MeetingMaterial): string => t(FAILURE_KEY[failure ?? "failed"]);

export const hasUserText = ({ state, textBy }: MeetingMaterial): boolean => state === "read" && textBy === "user";
/** A link in the memo or the context leaves with the link there. */
export const canRemove = ({ origin }: MeetingMaterial): boolean => origin === "added" || origin === "briefing";
export const canReadAgain = ({ url, state, textBy }: MeetingMaterial): boolean => url !== undefined && state !== "reading" && textBy !== "user";
export const unreadCount = (materials: readonly MeetingMaterial[]): number => materials.filter(({ state }) => state === "failed").length;

/** Where it is from, who put it there, and when it was read or written. */
export function materialMeta(material: MeetingMaterial, now: number): string {
  const isOwn = hasUserText(material);
  const { state, readAt } = material;
  const moment = readAt && (isSameDay(readAt, now) ? timeOfDay(readAt) : `${monthDay(readAt)} ${timeOfDay(readAt)}`);
  return [
    sourceOf(material)?.name,
    t(isOwn ? "hub.meetings.materials.source.text" : ORIGIN_KEY[material.origin]),
    state === "read" && moment && t(isOwn ? "hub.meetings.materials.addedAt" : "hub.meetings.materials.readAt", moment),
  ].filter(Boolean).join(" \u00b7 ");
}

/** Counted in characters, as the user sees them. */
export const isTooLong = (text: string): boolean => [...new Intl.Segmenter().segment(text.trim())].length > hubTokens.meetingMaterialsPresentation.textLimit;
