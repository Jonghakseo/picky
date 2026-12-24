/** The badges (`PickyHubBadgeTrack`). Their order is the grid's, and an earlier one wins a tie for the next goal. */
import type { SymbolName } from "../../icon/Icon";

export interface TrackInfo {
  /** `picky` counts what people do with the main agent, `pickle` what the records of Pickles say. */
  section: "picky" | "pickle";
  /** Bronze, silver, gold. */
  targets: readonly [number, number, number];
  icon: SymbolName;
  nameKey: string;
  ruleKey: string;
}

export const TRACKS = {
  hello: { section: "picky", targets: [10, 100, 1000], icon: "bubble.left.fill", nameKey: "hub.stats.badge.hello.name", ruleKey: "hub.stats.badge.hello.rule" },
  voice: { section: "picky", targets: [10, 100, 500], icon: "waveform", nameKey: "hub.stats.badge.voice.name", ruleKey: "hub.stats.badge.voice.rule" },
  quickInput: { section: "picky", targets: [10, 100, 500], icon: "keyboard", nameKey: "hub.stats.badge.quickInput.name", ruleKey: "hub.stats.badge.quickInput.rule" },
  dailyPicky: { section: "picky", targets: [3, 7, 30], icon: "sun.max.fill", nameKey: "hub.stats.badge.dailyPicky.name", ruleKey: "hub.stats.badge.dailyPicky.rule" },
  screenGuide: { section: "picky", targets: [5, 30, 100], icon: "cursorarrow.rays", nameKey: "hub.stats.badge.screenGuide.name", ruleKey: "hub.stats.badge.screenGuide.rule" },
  listen: { section: "picky", targets: [10, 100, 500], icon: "speaker.wave.2.fill", nameKey: "hub.stats.badge.listen.name", ruleKey: "hub.stats.badge.listen.rule" },
  tasks: { section: "picky", targets: [5, 50, 200], icon: "checklist", nameKey: "hub.stats.badge.tasks.name", ruleKey: "hub.stats.badge.tasks.rule" },
  manager: { section: "picky", targets: [5, 50, 200], icon: "arrow.triangle.branch", nameKey: "hub.stats.badge.manager.name", ruleKey: "hub.stats.badge.manager.rule" },
  alarms: { section: "picky", targets: [3, 20, 100], icon: "alarm.fill", nameKey: "hub.stats.badge.alarms.name", ruleKey: "hub.stats.badge.alarms.rule" },
  reviewer: { section: "picky", targets: [5, 30, 100], icon: "text.bubble.fill", nameKey: "hub.stats.badge.reviewer.name", ruleKey: "hub.stats.badge.reviewer.rule" },
  remote: { section: "picky", targets: [5, 50, 200], icon: "iphone", nameKey: "hub.stats.badge.remote.name", ruleKey: "hub.stats.badge.remote.rule" },
  showScreen: { section: "picky", targets: [10, 100, 500], icon: "viewfinder", nameKey: "hub.stats.badge.showScreen.name", ruleKey: "hub.stats.badge.showScreen.rule" },
  pickleJar: { section: "pickle", targets: [1, 100, 500], icon: "takeoutbag.and.cup.and.straw.fill", nameKey: "hub.stats.badge.pickleJar.name", ruleKey: "hub.stats.badge.pickleJar.rule" },
  streak: { section: "pickle", targets: [7, 30, 100], icon: "flame.fill", nameKey: "hub.stats.badge.streak.name", ruleKey: "hub.stats.badge.streak.rule" },
  activeDays: { section: "pickle", targets: [30, 100, 365], icon: "calendar.badge.checkmark", nameKey: "hub.stats.badge.activeDays.name", ruleKey: "hub.stats.badge.activeDays.rule" },
  explorer: { section: "pickle", targets: [5, 20, 50], icon: "map.fill", nameKey: "hub.stats.badge.explorer.name", ruleKey: "hub.stats.badge.explorer.rule" },
  homeGround: { section: "pickle", targets: [20, 50, 200], icon: "house.fill", nameKey: "hub.stats.badge.homeGround.name", ruleKey: "hub.stats.badge.homeGround.rule" },
  renovator: { section: "pickle", targets: [20, 100, 300], icon: "hammer.fill", nameKey: "hub.stats.badge.renovator.name", ruleKey: "hub.stats.badge.renovator.rule" },
  nightOwl: { section: "pickle", targets: [10, 50, 200], icon: "moon.stars.fill", nameKey: "hub.stats.badge.nightOwl.name", ruleKey: "hub.stats.badge.nightOwl.rule" },
  earlyBird: { section: "pickle", targets: [10, 50, 200], icon: "sunrise.fill", nameKey: "hub.stats.badge.earlyBird.name", ruleKey: "hub.stats.badge.earlyBird.rule" },
  lunchBreak: { section: "pickle", targets: [10, 50, 200], icon: "fork.knife", nameKey: "hub.stats.badge.lunchBreak.name", ruleKey: "hub.stats.badge.lunchBreak.rule" },
  weekend: { section: "pickle", targets: [10, 50, 200], icon: "beach.umbrella.fill", nameKey: "hub.stats.badge.weekend.name", ruleKey: "hub.stats.badge.weekend.rule" },
  aroundTheClock: { section: "pickle", targets: [8, 16, 24], icon: "clock.fill", nameKey: "hub.stats.badge.aroundTheClock.name", ruleKey: "hub.stats.badge.aroundTheClock.rule" },
  weekdayCollector: { section: "pickle", targets: [3, 5, 7], icon: "calendar", nameKey: "hub.stats.badge.weekdayCollector.name", ruleKey: "hub.stats.badge.weekdayCollector.rule" },
  busyDay: { section: "pickle", targets: [5, 10, 20], icon: "square.stack.3d.up.fill", nameKey: "hub.stats.badge.busyDay.name", ruleKey: "hub.stats.badge.busyDay.rule" },
  noFollowUp: { section: "pickle", targets: [10, 25, 100], icon: "checkmark.seal.fill", nameKey: "hub.stats.badge.noFollowUp.name", ruleKey: "hub.stats.badge.noFollowUp.rule" },
  conversation: { section: "pickle", targets: [5, 10, 30], icon: "bubble.left.and.bubble.right.fill", nameKey: "hub.stats.badge.conversation.name", ruleKey: "hub.stats.badge.conversation.rule" },
  team: { section: "pickle", targets: [3, 5, 10], icon: "person.3.fill", nameKey: "hub.stats.badge.team.name", ruleKey: "hub.stats.badge.team.rule" },
  toolMaster: { section: "pickle", targets: [50, 100, 300], icon: "wrench.and.screwdriver.fill", nameKey: "hub.stats.badge.toolMaster.name", ruleKey: "hub.stats.badge.toolMaster.rule" },
  treasureHunter: { section: "pickle", targets: [10, 50, 200], icon: "shippingbox.fill", nameKey: "hub.stats.badge.treasureHunter.name", ruleKey: "hub.stats.badge.treasureHunter.rule" },
  tokens: { section: "pickle", targets: [1_000_000, 10_000_000, 100_000_000], icon: "bolt.fill", nameKey: "hub.stats.badge.tokens.name", ruleKey: "hub.stats.badge.tokens.rule" },
} as const satisfies Record<string, TrackInfo>;
export type Track = keyof typeof TRACKS;
export const TRACK_IDS = Object.keys(TRACKS) as Track[];
