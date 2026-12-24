/** What the main agent is doing, above the pointer, or that a question waits: `PickyMainActivityChipStackView`. */
import type { JSX } from "preact";
import { t } from "../../i18n";
import { Icon } from "../../icon/Icon";
import { Mark } from "../../icon/Mark";
import { elapsedLabel, type ActivityIcon, type ActivityLine } from "../model/activity";
import { easeInOut } from "../model/motion";
import { TIMES } from "../pending-tokens";
import { ThemeGlyph } from "./theme-glyph";

export interface ActivityCardProps {
  readonly lines: readonly ActivityLine[];
  readonly isQuestionPending: boolean;
  /** The address of an installed app's own icon; undefined while the shell has not found it. */
  readonly appIcon: (app: string) => string | undefined;
  readonly now: number;
  readonly reduceMotion: boolean;
}

/** From 1 to `dimmed` and back, 0.75 s each way. */
export function activityPulse(now: number, dimmed: number): number {
  const phase = (now / TIMES.activityPulse) % 2;
  return 1 - (1 - dimmed) * easeInOut(phase < 1 ? phase : 2 - phase);
}

function Drawing({ icon, appIcon }: { icon: ActivityIcon; appIcon: ActivityCardProps["appIcon"] }): JSX.Element {
  if ("symbol" in icon) return <Icon name={icon.symbol} size={13} />;
  if ("mark" in icon) return <span class="ov-activity-brand" data-tinted={icon.isTinted ? "" : undefined}><Mark name={icon.mark} size={11} /></span>;
  const source = appIcon(icon.app);
  return source ? <img src={source} width={13} height={13} alt="" draggable={false} /> : <Icon name="macwindow" size={13} />;
}

function Leading({ line: { kind, icon, isRunning }, appIcon, now, reduceMotion }: Pick<ActivityCardProps, "appIcon" | "now" | "reduceMotion"> & { line: ActivityLine }): JSX.Element {
  const pulse = (dimmed: number): number => (isRunning && !reduceMotion ? activityPulse(now, dimmed) : 1);
  // A logo fades less than the dot: as deep, it would look like blinking.
  if (icon && kind === "step") return <span class="ov-activity-lead" style={{ opacity: pulse(0.55) }}><Drawing icon={icon} appIcon={appIcon} /></span>;
  if (!isRunning) return <span class="ov-activity-lead"><Icon name="checkmark" size={13} variant="filled" /></span>;
  if (kind === "pickle") return <span class="ov-activity-lead ov-activity-pickle" style={{ opacity: pulse(0.38) }}><ThemeGlyph slot="pickle" size={11} /></span>;
  return <span class="ov-activity-lead" style={{ opacity: pulse(0.38) }}><i class="ov-activity-dot" /></span>;
}

export function ActivityCard({ lines, isQuestionPending, appIcon, now, reduceMotion }: ActivityCardProps): JSX.Element {
  return (
    <div class="ov-surface ov-activity" role="status">
      {isQuestionPending ? (
        <div class="ov-activity-line ov-activity-question" aria-label={t("overlay.question.waiting.accessibility")}>
          <Icon name="questionmark.circle.fill" size={15} />
          <span class="ov-activity-label">{t("overlay.question.waiting")}</span>
        </div>
      ) : lines.map((line, index) => {
        const elapsed = line.isRunning ? elapsedLabel(line.since, now, TIMES.activityElapsedAfter) : undefined;
        return (
          // The step that began first moves back once another is under it.
          <div key={index} class="ov-activity-line" style={{ opacity: index === 0 && lines.length > 1 ? 0.55 : 1 }} aria-label={`${[line.label, line.detail].filter(Boolean).join(": ")}, ${t(line.isRunning ? "hud.conversation.status.running" : "hud.activity.summary.completed")}`}>
            <Leading line={line} appIcon={appIcon} now={now} reduceMotion={reduceMotion} />
            <span class="ov-activity-label">{line.label}</span>
            {line.detail && <span class="ov-activity-detail">{line.detail}</span>}
            {elapsed && <span class="ov-activity-time" aria-hidden="true">{elapsed}</span>}
            {!line.isRunning && line.icon && <span class="ov-activity-done"><Icon name="checkmark" size={11} variant="filled" /></span>}
          </div>
        );
      })}
    </div>
  );
}
