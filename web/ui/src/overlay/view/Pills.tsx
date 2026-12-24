/** The small windows that take clicks: stop, guide, "is this screen sent", and "clear annotations". Each fills its window. */
import type { ComponentChildren, JSX } from "preact";
import { useRef } from "preact/hooks";
import type { GuidePill as GuidePillData } from "@picky/client-core/interaction/guide-session";
import { t } from "../../i18n";
import { Icon } from "../../icon/Icon";
import type { Rect } from "../geometry/rect";
import type { ReplyControl, StopLook } from "../model/pills";
import { TIMES } from "../pending-tokens";
import { useDrawnRect } from "./drawn-rect";

interface PillWindowProps {
  /** What is drawn, in the window's CSS pixels: only that takes clicks. */
  readonly onDrawnRect?: (rect: Rect | undefined) => void;
  /** 0 to 1 while it fades in or out. */
  readonly opacity?: number;
}

function PillWindow({ name, margin, onDrawnRect, opacity = 1, children }: PillWindowProps & { name: string; margin: number; children: ComponentChildren }): JSX.Element {
  const root = useRef<HTMLDivElement>(null);
  useDrawnRect(root, margin, onDrawnRect);
  return <div ref={root} class={`ov-pill-window ${name}`} style={{ opacity }}>{children}</div>;
}

function Keycap({ isPressed }: { isPressed: boolean }): JSX.Element {
  return <kbd class="ov-keycap" data-pressed={isPressed ? "" : undefined}>{t("overlay.mainCancel.escapeKey")}</kbd>;
}

const STOP_LABELS: Readonly<Record<StopLook, string>> = {
  rest: "overlay.mainCancel.accessibility",
  hover: "overlay.mainCancel.accessibility",
  armed: "overlay.mainCancel.accessibility.escapeArmed",
  stopped: "overlay.mainCancel.accessibility.cancelled",
};

export interface StopPillProps extends PillWindowProps {
  readonly look: StopLook;
  readonly reply: ReplyControl;
  readonly onStop: () => void;
  readonly onDismissReply: () => void;
}

/** Hover comes from `data-hover` alone; it changes nothing but the look. */
export function StopPill({ look, reply, onStop, onDismissReply, ...window }: StopPillProps): JSX.Element {
  return (
    <PillWindow name="ov-stop" margin={4} {...window}>
      <div class="ov-surface ov-stop-pill" data-hit data-look={look}>
        <button type="button" class="ov-stop-button" aria-label={t(STOP_LABELS[look])} onClick={onStop}>
          <i class="ov-stop-square" />
          {look === "armed" && <Keycap isPressed />}
          <span>{t(look === "armed" ? "overlay.mainCancel.escapeArmed" : look === "stopped" ? "overlay.mainCancel.cancelled" : "overlay.mainCancel.stop")}</span>
          {(look === "rest" || look === "hover") && <span class="ov-stop-hint" aria-hidden="true"><Keycap isPressed={false} />×2</span>}
        </button>
        {reply !== "hidden" && <i class="ov-stop-divider" />}
        {reply === "available" && <button type="button" class="ov-stop-dismiss" aria-label={t("overlay.mainCancel.accessibility.dismissReply")} onClick={onDismissReply}>{t("overlay.mainCancel.dismissReply")}</button>}
        {reply === "dismissed" && <span class="ov-stop-dismissed" role="status" aria-label={t("overlay.mainCancel.accessibility.replyDismissed")}><Icon name="checkmark" size={11} variant="filled" />{t("overlay.mainCancel.replyDismissed")}</span>}
      </div>
      {reply === "available" && (look === "rest" || look === "hover") && <div class="ov-surface ov-stop-caption" data-hit aria-hidden="true">{t("overlay.mainCancel.dismissReplyHint")}</div>}
    </PillWindow>
  );
}

export interface GuidePillProps extends PillWindowProps {
  readonly guide: GuidePillData;
  readonly now: number;
  readonly reduceMotion: boolean;
  readonly onDone: () => void;
  readonly onStop: () => void;
}

export function GuidePill({ guide: { phase, stepNumber }, now, reduceMotion, onDone, onStop, ...window }: GuidePillProps): JSX.Element {
  const step = t("guide.pill.stepNumber", stepNumber);
  const lit = reduceMotion ? 0 : Math.floor(now / TIMES.guideDot) % 3;
  return (
    <PillWindow name="ov-guide" margin={4} {...window}>
      <div class="ov-guide-pill" data-hit data-phase={phase} role="group" aria-label={step}>
        <span class="ov-guide-step" aria-hidden="true">{step}</span>
        <i class="ov-guide-divider" />
        {phase === "checking" ? (
          <span class="ov-guide-checking" role="status">
            <span class="ov-guide-dots" aria-hidden="true">{[0, 1, 2].map((index) => <i key={index} style={{ opacity: index === lit ? 0.9 : 0.4 }} />)}</span>
            {t("guide.pill.checking")}
          </span>
        ) : (
          <>
            <button type="button" class="ov-guide-done" aria-label={t("guide.pill.accessibility.done")} title={phase === "emphasized" ? t("guide.pill.hint") : undefined} onClick={onDone}>{t("guide.pill.done")}</button>
            <i class="ov-guide-divider" />
            <button type="button" class="ov-guide-stop" aria-label={t("guide.pill.accessibility.stop")} onClick={onStop}>{t("guide.pill.stop")}</button>
          </>
        )}
      </div>
      {phase === "emphasized" && <div class="ov-guide-hint" data-hit aria-hidden="true">{t("guide.pill.hint")}</div>}
    </PillWindow>
  );
}

/** Whether this display goes with the next request, and the button that changes it for that request only. */
export function CapturePill({ isIncluded, onToggle, ...window }: PillWindowProps & { isIncluded: boolean; onToggle: () => void }): JSX.Element {
  const status = t(isIncluded ? "overlay.captureBorder.contextLabel" : "overlay.captureBorder.notIncludedLabel");
  const action = t(isIncluded ? "overlay.captureBorder.cancel" : "overlay.captureBorder.include");
  return (
    <PillWindow name="ov-capture" margin={0} {...window}>
      <div class="ov-capture-pill" data-hit data-included={isIncluded ? "" : undefined}>
        <i class="ov-capture-dot" />
        <span id="ov-capture-status">{status}</span>
        <i class="ov-capture-divider" />
        <button type="button" aria-describedby="ov-capture-status" onClick={onToggle}>{action}</button>
      </div>
    </PillWindow>
  );
}

/** Clears the drawings that stay after the words have ended. */
export function DismissControl({ onDismiss, ...window }: PillWindowProps & { onDismiss: () => void }): JSX.Element {
  return (
    <PillWindow name="ov-dismiss" margin={0} {...window}>
      <button type="button" class="ov-dismiss-button" data-hit aria-label={t("annotation.dismiss.accessibility")} onClick={onDismiss}>
        <Icon name="xmark" size={12} variant="filled" />
        {t("annotation.dismiss.button")}
      </button>
    </PillWindow>
  );
}
