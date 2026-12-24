/** What the inbox says about an item (`PickyHubInboxPresentation`, `PickyHubInboxContinuation`). */
import type { InboxItemState, InboxItemSummary, InboxSource } from "@src/domain/inbox";
import type { SymbolName } from "../../icon/Icon";
import { t } from "../../i18n";
import { hubTokens } from "../../desktop/tokens/hub";
import { clock, dateFormat, monthDay } from "../calendar/model/clock";
import { addDays, isSameDay, startOfDay } from "../calendar/model/days";
import type { MeetingEvent } from "../calendar/model/types";
import { counted } from "../dashboard/counted";
import type { InboxTab } from "./mailbox";

/** The meeting behind a post, from the Host's list. */
export interface PostMeeting {
  title: string;
  status: string;
  autoRecord?: boolean;
  briefingItemId?: string;
  event?: MeetingEvent;
}

const SOURCE_ICON: Record<InboxSource["kind"], SymbolName> = { main: "bubble.left", task: "checklist", pickle: "bubble.left.and.text.bubble.right", cron: "calendar", cli: "terminal", meeting: "waveform", remote: "antenna.radiowaves.left.and.right" };
/** A newer Host may name a kind this page does not know. */
export const sourceIcon = (kind: string): SymbolName => (Object.hasOwn(SOURCE_ICON, kind) ? SOURCE_ICON[kind as InboxSource["kind"]] : "tray");

/** Meetings post only their briefing. A post the meeting no longer names is about a plan that was made again. */
export const isBriefing = (item: InboxItemSummary, meeting: PostMeeting | undefined): boolean => item.source.kind === "meeting" && meeting?.briefingItemId === item.id;

/** "Picky", "Pickle \u00b7 Release notes", "Command line \u00b7 deploy-bot", "Meeting briefing \u00b7 starts 1:00 PM". */
export function sourceText(item: InboxItemSummary, mainAgentName: string, meeting?: PostMeeting): string {
  const { kind } = item.source;
  const label = item.source.label?.trim();
  if (kind === "meeting") {
    if (!isBriefing(item, meeting)) return t("hub.inbox.source.meeting");
    return meeting?.event ? t("hub.inbox.source.meeting.briefing.time", clock(meeting.event.start)) : t("hub.inbox.source.meeting.briefing");
  }
  const name = { task: () => t("hub.inbox.source.task", mainAgentName), pickle: () => t("hub.inbox.source.pickle"), cron: () => t("hub.inbox.source.cron"), cli: () => t("hub.inbox.source.cli"), remote: () => t("hub.inbox.source.remote"), main: undefined }[kind]?.();
  if (name === undefined) return label || mainAgentName;
  return label ? `${name} \u00b7 ${label}` : name;
}

/** The button that goes back to where an item came from. What came from outside Picky has none. */
export function openTitle(kind: InboxSource["kind"]): string | undefined {
  switch (kind) {
    case "main": return t("hub.inbox.open.main");
    case "task": return t("hub.inbox.open.task");
    case "pickle": return t("hub.inbox.open.pickle");
    case "cron": return t("hub.inbox.open.cron");
    case "meeting": return t("hub.inbox.open.meeting");
    default: return undefined;
  }
}

/** The check, the menu and the E key: a handled item goes back, any other is handled, also one that has not arrived. */
export const stateAction = (state: InboxItemState): { done: boolean; icon: SymbolName; title: string } =>
  state === "done" ? { done: false, icon: "arrow.uturn.backward", title: t("hub.inbox.action.backToRemaining") } : { done: true, icon: "checkmark", title: t("hub.inbox.action.done") };

/** The row above or below; the first or last when none is open; nothing past an end. */
export function adjacentId(ids: readonly string[], current: string | undefined, isDown: boolean): string | undefined {
  const at = current === undefined ? -1 : ids.indexOf(current);
  if (at < 0) return isDown ? ids[0] : ids.at(-1);
  return ids[at + (isDown ? 1 : -1)];
}

const time = (text: string): number => Date.parse(text);
export const arrivedAt = ({ deliveredAt, createdAt }: InboxItemSummary): number => time(deliveredAt ?? createdAt);

/** Today and yesterday by name, the weekday within a week, then the date. */
export function relativeTime(at: number, now: number): string {
  if (isSameDay(at, now)) return t("hub.inbox.time.today", clock(at));
  const today = startOfDay(now);
  if (isSameDay(at, addDays(today, -1))) return t("hub.inbox.time.yesterday", clock(at));
  if (at >= addDays(today, -6) && at <= now) return `${dateFormat({ weekday: "long" }).format(at)} ${clock(at)}`;
  return dateText(at, now);
}
const dateText = (at: number, now: number): string => (new Date(at).getFullYear() === new Date(now).getFullYear() ? monthDay(at) : dateFormat({ year: "numeric", month: "short", day: "numeric" }).format(at));
/** When a scheduled item arrives. */
export const scheduledTime = (at: number): string => dateFormat({ month: "short", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" }).format(at);
export const rowTime = (item: InboxItemSummary, now: number): string => (item.state === "scheduled" && item.deliverAt !== undefined ? scheduledTime(time(item.deliverAt)) : relativeTime(arrivedAt(item), now));

const { lateArrivalThreshold } = hubTokens.inboxPresentation;
/** After the source: when, its schedule, that it came late because the computer was off, and how often it was updated. */
export function metadata(item: InboxItemSummary, now: number): string[] {
  const { state, createdAt, deliverAt, deliveredAt, updates } = item;
  const scheduled = t("hub.inbox.meta.scheduled", relativeTime(time(createdAt), now));
  const isLate = deliverAt !== undefined && deliveredAt !== undefined && time(deliveredAt) - time(deliverAt) > lateArrivalThreshold;
  return [
    ...(state === "scheduled" ? [scheduled] : [relativeTime(arrivedAt(item), now), ...(deliverAt !== undefined && deliveredAt !== undefined ? [scheduled] : []), ...(isLate ? [t("hub.inbox.meta.due", scheduledTime(time(deliverAt)))] : [])]),
    ...(updates > 0 ? [counted("hub.inbox.meta.updated.one", "hub.inbox.meta.updated.other", updates)] : []),
  ];
}

/** Decimal units, as the Mac counts files. */
export function sizeText(bytes: number): string {
  if (bytes < 1_000) return `${bytes} bytes`;
  const [value, unit, digits] = bytes < 999_500 ? [bytes / 1e3, "KB", 0] : bytes < 999_950_000 ? [bytes / 1e6, "MB", 1] : [bytes / 1e9, "GB", 2];
  return `${Number((value as number).toFixed(digits as number))} ${unit}`;
}

const topicDate = ({ deliveredAt, deliverAt, createdAt }: InboxItemSummary): number => time(deliveredAt ?? deliverAt ?? createdAt);
/** Everything the same source posted under the same key, the newest first; only the item itself without a key. */
export const topicItems = (item: InboxItemSummary, items: readonly InboxItemSummary[]): InboxItemSummary[] => (item.topic === undefined ? [item] : items.filter(({ topic }) => topic === item.topic).sort((one, other) => topicDate(other) - topicDate(one)));
/** The newest one that has arrived, when it is not the open one. */
export function latestArrived(topic: readonly InboxItemSummary[], openId: string): InboxItemSummary | undefined {
  const latest = topic.filter(({ state }) => state !== "scheduled").reduce<InboxItemSummary | undefined>((newest, item) => (newest && arrivedAt(newest) >= arrivedAt(item) ? newest : item), undefined);
  return latest?.id === openId ? undefined : latest;
}
export function topicTime(item: InboxItemSummary, now: number): string {
  const at = topicDate(item);
  return isSameDay(at, now) ? clock(at) : dateText(at, now);
}

/** The scheduled item that arrives first; one without a time comes last. */
export const nextArrival = (items: readonly InboxItemSummary[]): InboxItemSummary | undefined =>
  items.filter(({ state }) => state === "scheduled").sort((one, other) => (one.deliverAt ? time(one.deliverAt) : Infinity) - (other.deliverAt ? time(other.deliverAt) : Infinity) || 0)[0];

/** Why there is nothing to list. */
export type EmptyKind = { kind: "inbox" | "remaining" | "scheduled" | "done" } | { kind: "remainingWithNext"; next: InboxItemSummary };
export function emptyKind(tab: InboxTab, items: readonly InboxItemSummary[]): EmptyKind {
  if (items.length === 0) return { kind: "inbox" };
  const next = nextArrival(items);
  return tab === "remaining" && next ? { kind: "remainingWithNext", next } : { kind: tab };
}

/** Who gets the words written under an item: the Pickle that left it while it is in the dock, otherwise the main agent. */
export type Recipient = { kind: "pickle"; sessionId: string } | { kind: "main" };
export const recipientOf = ({ kind, sessionId }: InboxSource, isLivePickle: (id: string) => boolean): Recipient => (kind === "pickle" && sessionId !== undefined && isLivePickle(sessionId) ? { kind: "pickle", sessionId } : { kind: "main" });
export const recipientName = (recipient: Recipient, { label }: InboxSource, mainAgentName: string): string => (recipient.kind === "pickle" && label?.trim()) || mainAgentName;

/** Mail comes back later than a message is scheduled: tomorrow, in three days, in a week, at this time of day. */
export const REMINDERS = [{ days: 1, titleKey: "hub.inbox.remind.tomorrowSameTime" }, { days: 3, titleKey: "hub.inbox.remind.inThreeDays" }, { days: 7, titleKey: "hub.inbox.remind.inOneWeek" }] as const;
/** In whole minutes, so an item arrives at the time its row says. */
export const reminderAt = (days: number, now: number): number => addDays(new Date(now).setSeconds(0, 0), days);
