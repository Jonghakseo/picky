/** Which medal the dashboard shows (`PickyHubDashboardBadgeHighlight`): one earned this week, else the nearest next one, else that all are gold. */
import { TRACKS } from "../statistics/badge-tracks";
import { badgeName, badgeRule, progressText, tierName, type BadgeBoard, type Tier } from "../statistics/badges";
import type { MedalHighlight, MedalTier } from "./cards";

const METAL: Record<Tier, MedalTier> = { 1: "bronze", 2: "silver", 3: "gold" };

export function medalHighlight({ recent, next }: BadgeBoard, agent: string): MedalHighlight {
  if (recent?.tier) return { kind: "earned", icon: TRACKS[recent.track].icon, tier: METAL[recent.tier], name: badgeName(recent.track, agent), tierName: tierName(recent.tier), rule: badgeRule(recent.track, recent.tier, agent) };
  if (!next?.nextTier) return { kind: "all", icon: "trophy.fill", tier: "gold", name: "" };
  const { track, nextTier, fraction } = next;
  return { kind: "next", icon: TRACKS[track].icon, tier: METAL[nextTier], name: badgeName(track, agent), tierName: tierName(nextTier), rule: badgeRule(track, nextTier, agent), progress: { text: progressText(next, nextTier), fraction } };
}
