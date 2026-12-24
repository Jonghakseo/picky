/** The two lines of the AI usage tab, drawn as the Mac draws them (`PickyHubUsageLineChart`, `PickyHubCacheHitRateChart`). */
import type { JSX } from "preact";
import { t } from "../../i18n";
import { useHub } from "../components/environment";
import { hubTokens } from "../../desktop/tokens/hub";
import { axisIndices, axisText, percentText, pointText, type HitPoint, type UsagePoint } from "./usage";

/** Under the plot: the labels' row. */
const AXIS = 30;
/** From the plot's end to the middle of a label (DS.Spacing.space5). */
const LABEL_DROP = 20;

interface Point {
  key: string;
  /** Undefined breaks the line. */
  y?: number;
}

/** The page's column without the card's inset: the charts need no measuring. */
function useChartWidth(): { width: number; fontScale: number; labelWidth: number } {
  const { contentWidth, fontScale } = useHub();
  return { width: Math.max(0, contentWidth - 2 * hubTokens.space.cardInset), fontScale, labelWidth: 64 * fontScale };
}

function Line({ points, x, plot, plotWidth, labelWidth, isHourly }: { points: readonly Point[]; x: (index: number) => number; plot: number; plotWidth: number; labelWidth: number; isHourly: boolean }): JSX.Element {
  const path = points.map(({ y }, index) => (y === undefined ? "" : `${index > 0 && points[index - 1]!.y !== undefined ? "L" : "M"}${x(index)} ${y}`)).join("");
  return (
    <>
      <path class="st-line" d={path} />
      {points.map(({ key, y }, index) => y !== undefined && <circle key={key} class="st-dot" cx={x(index)} cy={y} r={4} />)}
      {axisIndices(points.length, plotWidth, labelWidth).map((index) => <text key={index} class="st-axis" x={x(index)} y={plot + LABEL_DROP} text-anchor="middle" dominant-baseline="central">{axisText(points[index]!.key, isHourly)}</text>)}
    </>
  );
}

export function UsageChart({ points, isHourly }: { points: readonly UsagePoint[]; isHourly: boolean }): JSX.Element {
  const { width, labelWidth } = useChartWidth();
  const [height, inset, most] = [160, labelWidth / 2, Math.max(1, ...points.map(({ tokens }) => tokens))];
  const [plot, plotWidth] = [height - AXIS, Math.max(0, width - labelWidth)];
  const step = points.length > 1 ? plotWidth / (points.length - 1) : 0;
  const x = (index: number): number => inset + index * step;
  const label = `${isHourly ? t("hub.stats.usage.chart.accessibility.hour") : t("hub.stats.usage.chart.accessibility")}: ${points.map((point) => pointText(point, isHourly)).join(", ")}`;
  return (
    <svg class="st-chart" width={width} height={height} role="img" aria-label={label}>
      {[0, 1, 2].map((line) => <rect key={line} class="st-grid" y={Math.round((line * height) / 3)} width={width} height={1} />)}
      <Line points={points.map(({ key, tokens }) => ({ key, y: plot * (1 - tokens / most) }))} x={x} plot={plot} plotWidth={plotWidth} labelWidth={labelWidth} isHourly={isHourly} />
      {/* Each point owns the room halfway to its neighbors, the outer two also the edge. */}
      {points.map((point, index) => {
        const [from, to] = [index === 0 ? 0 : x(index) - step / 2, index === points.length - 1 ? width : x(index) + step / 2];
        return <rect key={point.key} class="st-hover" x={from} width={Math.max(1, to - from)} height={plot}><title>{pointText(point, isHourly)}</title></rect>;
      })}
    </svg>
  );
}

/** Always from 0 to 100%, so a drop looks like one. */
export function CacheHitChart({ points, isHourly }: { points: readonly HitPoint[]; isHourly: boolean }): JSX.Element {
  const { width, fontScale, labelWidth } = useChartWidth();
  const [height, axis] = [140, 48 * fontScale];
  const [plot, start] = [height - AXIS, axis + labelWidth / 2];
  const plotWidth = Math.max(0, width - start - labelWidth / 2);
  const step = points.length > 1 ? plotWidth / (points.length - 1) : 0;
  const y = (rate: number): number => plot * (1 - rate);
  const label = `${t("hub.stats.usage.cacheHitChart.title")}: ${points.flatMap(({ key, rate }) => (rate === undefined ? [] : [`${axisText(key, isHourly)}: ${percentText(rate)}`])).join(", ")}`;
  return (
    <svg class="st-chart" width={width} height={height} role="img" aria-label={label}>
      {[1, 0.5, 0].map((level) => (
        <g key={level}>
          <text class="st-axis" x={axis - 8} y={y(level)} text-anchor="end" dominant-baseline="central">{percentText(level)}</text>
          <rect class="st-grid" x={axis} y={y(level) - 0.5} width={Math.max(0, width - axis)} height={1} />
        </g>
      ))}
      <Line points={points.map(({ key, rate }) => (rate === undefined ? { key } : { key, y: y(rate) }))} x={(index) => start + index * step} plot={plot} plotWidth={plotWidth} labelWidth={labelWidth} isHourly={isHourly} />
    </svg>
  );
}
