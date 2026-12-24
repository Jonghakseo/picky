/** The scheduled jobs under the week grid: one line, or a row for each job with a mark a day (`PickyHubCronCalendarLaneView`). */
import type { JSX } from "preact";
import { useId } from "preact/hooks";
import { Icon, type SymbolName } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { dateFormat } from "../model/clock";
import { isSameDay } from "../model/days";
import { OUTCOME_ICON, OUTCOME_TONE, outcomeText, type JobTone } from "../model/jobs";
import { cellCounts, cellText, plannedNumber, ranCount, rowHasFailed, rowSubtitle, rowTitle, type Lane, type LaneCell } from "../model/lane";
import { useCalendar } from "./context";

const Mark = ({ icon, tone, count, size = 12 }: { icon: SymbolName; tone: JobTone; count?: number | undefined; size?: number }): JSX.Element => <span class={`hc-cell-mark hb-tone-${tone}`}><Icon name={icon} size={size} />{count}</span>;

function CellMarks({ cell }: { cell: LaneCell }): JSX.Element {
  return (
    <>
      {cell.isBlocked && cell.counts.failed === 0 && <Mark icon={OUTCOME_ICON.failed} tone="danger" />}
      {cellCounts(cell).map(({ outcome, shown }) => <Mark key={outcome} icon={OUTCOME_ICON[outcome]} tone={OUTCOME_TONE[outcome]} count={shown} />)}
      {cell.planned > 0 && <Mark icon="circle" tone="tertiary" count={plannedNumber(cell)} size={11} />}
      {cell.isOffSchedule ? <span class="hb-tone-warning">{t("hub.calendar.lane.offSchedule")}</span> : cell.isCheckedOnly && ranCount(cell) === 0 && cell.planned === 0 && <span class="hb-tone-tertiary">{t("hub.calendar.lane.checkedOnly")}</span>}
    </>
  );
}

const Legend = (): JSX.Element => (
  <span class="hc-legend"><i /><span>
    {(["succeeded", "delivered", "failed"] as const).map((outcome) => <span key={outcome}><span class={`hb-tone-${OUTCOME_TONE[outcome]}`}><Icon name={OUTCOME_ICON[outcome]} size={11} /></span>{outcomeText(outcome)}</span>)}
    <span><Icon name="circle" size={11} />{t("hub.calendar.scheduled")}</span>
  </span></span>
);

export function JobsLane({ lane, days, isExpanded, onToggle }: { lane: Lane; days: readonly number[]; isExpanded: boolean; onToggle: () => void }): JSX.Element {
  const { now, openCell, openJob } = useCalendar();
  const rows = useId();
  return (
    <section class="hc-lane" id="calendar-jobs-lane">
      <h3>
        <button type="button" class="hc-lane-header hb-focus" aria-expanded={isExpanded} aria-controls={rows} onClick={onToggle}>
          <Icon name="repeat" size={13} />
          <strong>{t("hub.calendar.lane.title", lane.jobCount)}</strong>
          <span>{t("hub.calendar.periodRuns", lane.runCount)}</span>
          {lane.failureCount > 0 && <span class="hc-lane-failures"><Icon name="xmark.octagon.fill" size={12} />{t("hub.calendar.lane.failures", lane.failureCount)}</span>}
          {isExpanded && <Legend />}
          <span class="hc-lane-toggle">{t(isExpanded ? "hub.calendar.lane.collapse" : "hub.calendar.lane.expand")}<Icon name={isExpanded ? "chevron.up" : "chevron.down"} size={10} /></span>
        </button>
      </h3>
      {isExpanded && (
        <div class="hc-lane-rows" id={rows}>
          <div class="hc-lane-days" aria-hidden="true"><span />{days.map((day) => <span key={day} data-today={isSameDay(day, now) || undefined}>{dateFormat({ weekday: "short", day: "numeric" }).format(day)}</span>)}</div>
          {lane.rows.map((row) => {
            const title = rowTitle(row);
            return (
              <div key={row.id} class="hc-lane-row" data-failed={rowHasFailed(row) || undefined}>
                <button type="button" class="hc-lane-name hb-focus" disabled={!row.job} title={title} data-blocked={row.job?.blocker ? "" : undefined} onClick={() => row.job && openJob(row.job)}>
                  <strong>{row.job?.blocker && <Icon name="exclamationmark.triangle.fill" size={13} />}<span>{title}</span></strong>
                  <em>{rowSubtitle(row)}</em>
                </button>
                {days.map((day) => {
                  const cell = row.cells.get(day);
                  const isToday = isSameDay(day, now) || undefined;
                  return cell
                    ? <button key={day} type="button" class="hc-lane-cell hb-focus" data-today={isToday} title={cellText(cell)} aria-label={`${title}, ${dateFormat({ dateStyle: "medium" }).format(day)}, ${cellText(cell)}`} onClick={() => openCell(row, day, cell)}><CellMarks cell={cell} /></button>
                    : <span key={day} class="hc-lane-cell hc-lane-none" data-today={isToday} aria-hidden="true" />;
                })}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
