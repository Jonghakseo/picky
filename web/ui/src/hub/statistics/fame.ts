/** What Pickles produced, and who leads each record (`PickyHubHallOfFamePolicy`). */
import type { SymbolName } from "../../icon/Icon";
import { t } from "../../i18n";
import { monthStart } from "./calendar";
import { plural } from "../components/counted";
import { createdAt, lastActivityAt, type PickleRecord } from "./snapshot";
import { tokenText } from "./usage";

export interface ResultTotals {
  changedFiles: number;
  artifacts: number;
  toolCalls: number;
  subagents: number;
}
const totals = (records: readonly PickleRecord[]): ResultTotals => {
  const sum = (value: (record: PickleRecord) => number): number => records.reduce((all, record) => all + value(record), 0);
  return { changedFiles: sum((record) => record.changedFileCount), artifacts: sum((record) => record.artifactCount), toolCalls: sum((record) => record.toolCallCount), subagents: sum((record) => record.subagentCount) };
};

const AWARDS = {
  longestWork: { icon: "timer", value: (record) => record.activeDurationMs },
  mostChangedFiles: { icon: "doc.on.doc", value: (record) => record.changedFileCount },
  mostSubagents: { icon: "person.3", value: (record) => record.subagentCount },
  mostFollowUps: { icon: "bubble.left.and.bubble.right", value: (record) => record.followUpCount },
  mostTokens: { icon: "bolt", value: (record) => record.totalTokens },
} satisfies Record<string, { icon: SymbolName; value: (record: PickleRecord) => number }>;
export type AwardKind = keyof typeof AWARDS;
export interface Award {
  kind: AwardKind;
  icon: SymbolName;
  record: PickleRecord;
  value: number;
}
export interface HallOfFame {
  allTime: ResultTotals;
  /** Of Pickles started this calendar month. */
  thisMonth: ResultTotals;
  awards: Award[];
}

export function hallOfFame(records: readonly PickleRecord[], now: number): HallOfFame {
  const started = records.filter((record) => createdAt(record) <= now);
  const awards = (Object.keys(AWARDS) as AwardKind[]).flatMap((kind): Award[] => {
    const { icon, value } = AWARDS[kind];
    // A tie goes to the latest activity, then to the lower id.
    const [leader] = [...started].sort((one, other) => value(other) - value(one) || lastActivityAt(other) - lastActivityAt(one) || (one.id < other.id ? -1 : 1));
    return leader && value(leader) > 0 ? [{ kind, icon, record: leader, value: value(leader) }] : [];
  });
  return { allTime: totals(started), thisMonth: totals(started.filter((record) => createdAt(record) >= monthStart(now))), awards };
}

export const awardTitle = (kind: AwardKind): string => ({
  longestWork: t("hub.stats.fame.award.longestWork"), mostChangedFiles: t("hub.stats.fame.award.mostChangedFiles"), mostSubagents: t("hub.stats.fame.award.mostSubagents"),
  mostFollowUps: t("hub.stats.fame.award.mostFollowUps"), mostTokens: t("hub.stats.fame.award.mostTokens"),
})[kind];
export function awardValue({ kind, value }: Pick<Award, "kind" | "value">): string {
  switch (kind) {
    case "longestWork": return durationText(value);
    case "mostChangedFiles": return plural(value, "hub.stats.fame.value.files.one", "hub.stats.fame.value.files.other");
    case "mostSubagents": return plural(value, "hub.stats.fame.value.subagents.one", "hub.stats.fame.value.subagents.other");
    case "mostFollowUps": return plural(value, "hub.stats.fame.value.followUps.one", "hub.stats.fame.value.followUps.other");
    case "mostTokens": return t("hub.stats.fame.value.tokens", tokenText(value));
  }
}
export function durationText(milliseconds: number): string {
  const minutes = Math.floor(milliseconds / 60_000);
  if (minutes < 1) return t("hub.stats.fame.value.underMinute");
  return minutes < 60 ? t("hub.stats.fame.value.minutes", minutes) : t("hub.stats.fame.value.hoursMinutes", Math.floor(minutes / 60), minutes % 60);
}
/** In full below 100,000. */
export const countText = (value: number): string => (value >= 100_000 ? tokenText(value) : new Intl.NumberFormat().format(value));
