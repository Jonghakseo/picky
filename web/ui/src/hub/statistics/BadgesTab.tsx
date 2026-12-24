/** Statistics > Badges (`PickyHubStatisticsBadgesTab`). */
import type { ComponentChildren, JSX, RefObject } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { Icon, type SymbolName } from "../../icon/Icon";
import { t } from "../../i18n";
import { px, useHub } from "../components/environment";
import { TRACKS } from "./badge-tracks";
import {
  badgeBoard, badgeLabel, badgeName, badgeRule, banner, earnedText, inSection, isNew, medalCount, progressText, TIERS, tierEarnedAt, tierName, toNextText, topTierText,
  type ActivityDays, type Badge, type BadgeBoard, type EarnedMedals, type Tier,
} from "./badges";
import type { WeekRules } from "./calendar";
import { ProgressBar } from "./HabitBlock";
import type { StatisticsSnapshot } from "./snapshot";

const METAL = ["none", "bronze", "silver", "gold"] as const;
const metal = (tier: Tier | undefined): (typeof METAL)[number] => METAL[tier ?? 0];
const fill = (tier: Tier): string => `var(--st-${metal(tier)}-fill)`;

export const Disc = ({ icon, tier, size = 56, children }: { icon: SymbolName; tier: Tier | undefined; size?: number; children?: ComponentChildren }): JSX.Element => <span class="st-disc" data-metal={metal(tier)} style={{ width: px(size), height: px(size) }} aria-hidden="true"><Icon name={icon} size={Math.round(size * 0.5)} />{children}</span>;
const Chip = ({ tier, text }: { tier: Tier | undefined; text: string }): JSX.Element => <span class="st-chip" data-metal={metal(tier)}>{text}</span>;

function Banner({ board }: { board: BadgeBoard }): JSX.Element {
  const { mainAgentName } = useHub();
  const { title, detail, badge, tier } = banner(board, mainAgentName);
  return (
    <div class="st-banner hb-selectable">
      <Disc icon={badge ? TRACKS[badge.track].icon : "trophy.fill"} tier={tier} size={40} />
      <div class="st-banner-text"><strong>{title}</strong>{detail && <span>{detail}</span>}</div>
      <div class="st-banner-count">
        <span>{t("hub.stats.badges.medalCount", board.badges.length * 3, medalCount(board.badges))}</span>
        <div>{([3, 2, 1] as const).map((each) => <Chip key={each} tier={each} text={t("hub.stats.badges.tierCount", tierName(each), board.badges.filter((one) => one.tier === each).length)} />)}</div>
      </div>
    </div>
  );
}

/** Under the tile, or above it when there is no room. The shared popover opens beside its control. */
function BelowPopover({ anchor, label, onClose, children }: { anchor: RefObject<HTMLElement | null>; label: string; onClose: () => void; children: ComponentChildren }): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const [node, from] = [box.current!, anchor.current!];
    node.showPopover();
    const place = from.getBoundingClientRect();
    const { width, height } = node.getBoundingClientRect();
    node.style.left = px(Math.max(8, Math.min(place.left + (place.width - width) / 2, innerWidth - width - 8)));
    node.style.top = px(Math.max(8, place.bottom + 8 + height <= innerHeight - 8 ? place.bottom + 8 : place.top - 8 - height));
    node.focus();
    return () => { if (node.contains(document.activeElement) || document.activeElement === document.body) from.focus(); };
  }, []);
  useEffect(() => {
    const outside = (event: Event): void => { if (![box.current, anchor.current].some((node) => node?.contains(event.target as Node))) onClose(); };
    const events = ["pointerdown", "scroll"] as const;
    for (const name of events) document.addEventListener(name, outside, true);
    addEventListener("resize", onClose);
    return () => {
      for (const name of events) document.removeEventListener(name, outside, true);
      removeEventListener("resize", onClose);
    };
  }, []);
  return <div ref={box} popover="manual" class="hb-popover st-popover" role="dialog" aria-label={label} tabIndex={-1} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}>{children}</div>;
}

function Detail({ badge, now }: { badge: Badge; now: number }): JSX.Element {
  const { mainAgentName } = useHub();
  const { track, tier, nextTier, earned, fraction } = badge;
  return (
    <div class="st-detail hb-selectable">
      <header>
        <Disc icon={TRACKS[track].icon} tier={tier} size={48} />
        <div><h3>{badgeName(track, mainAgentName)}</h3><Chip tier={tier} text={tier ? t("hub.stats.badge.current", tierName(tier)) : t("hub.stats.badge.noMedal")} /></div>
      </header>
      <ul>
        {TIERS.map((each) => {
          const at = earned[each];
          return (
            <li key={each} data-metal={metal(at === undefined ? undefined : each)}>
              <span class="st-medal" aria-hidden="true"><Icon name={at === undefined ? "lock.fill" : "checkmark"} size={10} /></span>
              <div><strong>{tierName(each)}</strong><span>{badgeRule(track, each, mainAgentName)}</span></div>
              <em>{at !== undefined ? earnedText(at, now) : each === nextTier ? progressText(badge, each) : "\u2014"}</em>
            </li>
          );
        })}
      </ul>
      {nextTier && <ProgressBar fraction={fraction} color={fill(nextTier)} />}
    </div>
  );
}

function Tile({ badge, now }: { badge: Badge; now: number }): JSX.Element {
  const { mainAgentName } = useHub();
  const button = useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = useState(false);
  const { track, tier, nextTier, fraction } = badge;
  return (
    <>
      <button ref={button} type="button" class="hb-card st-tile hb-focus" data-metal={metal(tier)} title={t("hub.stats.badge.showTiers")} aria-label={badgeLabel(badge, mainAgentName)} aria-haspopup="dialog" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <Disc icon={TRACKS[track].icon} tier={tier}>{isNew(badge, now) && <b class="st-new">{t("hub.stats.badge.new")}</b>}</Disc>
        <strong>{badgeName(track, mainAgentName)}</strong>
        <span class="st-pips">{TIERS.map((each) => <i key={each} style={each <= (tier ?? 0) ? { background: fill(each) } : undefined} />)}</span>
        <span class="st-rule">{badgeRule(track, nextTier ?? 3, mainAgentName)}</span>
        <span class="st-tile-foot">
          {nextTier ? <><ProgressBar fraction={fraction} color={fill(nextTier)} height={5} />{toNextText(badge, nextTier)}</> : <em>{topTierText(tierEarnedAt(badge)!, now)}</em>}
        </span>
      </button>
      {isOpen && <BelowPopover anchor={button} label={badgeName(track, mainAgentName)} onClose={() => setOpen(false)}><Detail badge={badge} now={now} /></BelowPopover>}
    </>
  );
}

export function BadgesTab({ snapshot, activity, earned, now, week }: { snapshot: StatisticsSnapshot; activity: ActivityDays; earned: EarnedMedals; now: number; week: WeekRules }): JSX.Element {
  const { contentWidth, fontScale, mainAgentName } = useHub();
  const board = useMemo(() => badgeBoard(snapshot, activity, earned, now, week), [snapshot, activity, earned, week]);
  const width = contentWidth / fontScale;
  const columns = width >= 640 ? 4 : width >= 420 ? 3 : 2;
  return (
    <div class="st-badges">
      <Banner board={board} />
      {(["picky", "pickle"] as const).map((section) => {
        const badges = inSection(board.badges, section);
        return (
          <section key={section}>
            <header><h2>{section === "picky" ? mainAgentName : t("common.pickle")}</h2><span>{t("hub.stats.badges.medalCount", badges.length * 3, medalCount(badges))}</span></header>
            <div class="st-tiles" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>{badges.map((badge) => <Tile key={badge.track} badge={badge} now={now} />)}</div>
          </section>
        );
      })}
    </div>
  );
}
