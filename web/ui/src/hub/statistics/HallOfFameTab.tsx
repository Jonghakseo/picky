/** Statistics > Pickle Hall of Fame (`PickyHubStatisticsHallOfFameTab`): the whole history, whatever the filter says. */
import type { JSX } from "preact";
import { useMemo } from "preact/hooks";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { HubTextLink } from "../components/buttons";
import { HubBadgePill, HubEmptyState, HubSubsectionTitle } from "../components/states";
import { shortDate } from "./calendar";
import { awardTitle, awardValue, countText, hallOfFame } from "./fame";
import { createdAt, type StatisticsSnapshot } from "./snapshot";
import { CardGrid } from "./UsageTab";

export function HallOfFameTab({ snapshot, now, openable, onOpen }: { snapshot: StatisticsSnapshot; now: number; openable: ReadonlySet<string>; onOpen: (id: string) => void }): JSX.Element {
  const { allTime, thisMonth, awards } = useMemo(() => hallOfFame(snapshot.records, now), [snapshot]);
  if (awards.length === 0 && Object.values(allTime).every((value) => value === 0)) return <HubEmptyState icon="trophy" title={t("hub.stats.fame.empty.title")} message={t("hub.stats.fame.empty.message")} />;
  const total = (label: string, name: keyof typeof allTime): JSX.Element => <div class="hb-card st-total hb-selectable"><span>{label}</span><strong>{countText(allTime[name])}</strong><em>{t("hub.stats.fame.totals.thisMonth", countText(thisMonth[name]))}</em></div>;
  return (
    <>
      <HubSubsectionTitle title={t("hub.stats.fame.totals.title")} />
      <CardGrid count={4}>
        {total(t("hub.stats.fame.totals.changedFiles"), "changedFiles")}
        {total(t("hub.stats.fame.totals.artifacts"), "artifacts")}
        {total(t("hub.stats.fame.totals.toolCalls"), "toolCalls")}
        {total(t("hub.stats.fame.totals.subagents"), "subagents")}
      </CardGrid>
      <p class="st-caption st-gap-related hb-tone-tertiary">{t("hub.stats.fame.totals.caption")}</p>
      {awards.length > 0 && (
        <section class="st-gap-group">
          <HubSubsectionTitle title={t("hub.stats.fame.awards.title")} />
          <div class="hb-card st-awards">
            {awards.map(({ kind, icon, record, value }) => (
              <div key={kind}>
                <span class="st-award-icon"><Icon name={icon} size={18} /></span>
                <div class="hb-selectable">
                  <span>{awardTitle(kind)}</span>
                  <strong class="hb-cut" title={record.title}>{record.title}</strong>
                  <span class="hb-cut">{record.project} · {shortDate(createdAt(record))}</span>
                </div>
                <HubBadgePill text={awardValue({ kind, value })} />
                {openable.has(record.id) && <HubTextLink title={t("hub.stats.fame.open")} label={t("hub.stats.fame.open.accessibility", record.title)} onPress={() => onOpen(record.id)} />}
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
