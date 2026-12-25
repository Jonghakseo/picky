/**
 * The HUD's notices: toasts and the cards of the top-right corner (Picky/HUD/Toast/PickyHUDNotice.swift and the panels beside it,
 * Picky/HUD/Archive/PickyHUDArchiveUndoToast.swift). A page puts each in its window; `model/notices.ts` says where and how long.
 */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Icon, type SymbolName } from "../../icon/Icon";
import { counted, currentLocale, t } from "../copy";
import { alarmTime, NOTICE, noRoomText, serviceButtons, TOAST_MS, toastText, vaultCountdown, type AlarmCard, type HudToast, type NoticeButton, type NoticeTone, type ServiceAction, type ServiceNotice, type ToastText, type VaultNotice, type VaultResolution } from "../model/notices";
import { FADE_MS, panelStyle } from "../pending-tokens";
import { classes, Spinner } from "./parts";

interface HeadlineProps { tone: NoticeTone; symbol?: SymbolName | undefined; isPulsing?: boolean; title: string; titleLines?: number; detail?: string | undefined; detailLines?: number; textWidth?: number | undefined }

/** The icon sits on the title's first line, or in the middle of a notice that is one line. Without a symbol it is a spinner. */
const Headline = ({ tone, symbol, isPulsing = false, title, titleLines, detail, detailLines, textWidth }: HeadlineProps): JSX.Element => (
  <div class={classes("pn-notice-headline", detail === undefined && "is-single")}>
    {symbol === undefined ? <span class="pn-notice-progress"><Spinner /></span> : <span class={classes("pn-notice-icon", isPulsing && "is-pulsing")} data-tone={tone} aria-hidden="true"><Icon name={symbol} size={13} /></span>}
    <div class="pn-notice-text" style={textWidth === undefined ? undefined : { maxWidth: `${textWidth}px` }}>
      <p class="pn-notice-title" style={titleLines === undefined ? undefined : { "--pn-lines": titleLines }}>{title}</p>
      {detail === undefined ? null : <p class="pn-notice-detail" style={detailLines === undefined ? undefined : { "--pn-lines": detailLines }}>{detail}</p>}
    </div>
  </div>
);

const DismissButton = ({ onClick }: { onClick: () => void }): JSX.Element => <button type="button" class="pn-notice-dismiss" title={t("common.dismiss")} aria-label={t("common.dismiss")} onClick={onClick}><Icon name="xmark" size={11} /></button>;

interface CardProps extends HeadlineProps {
  label?: string;
  badge?: string | undefined;
  /** The card waits for the user: its border takes the tone. */
  isEmphasized?: boolean;
  buttons?: readonly NoticeButton[];
  onButton?(id: string): void;
  onDismiss?: (() => void) | undefined;
  children?: ComponentChildren;
}

function NoticeCard({ label, badge, isEmphasized = false, buttons = [], onButton, onDismiss, children, ...headline }: CardProps): JSX.Element {
  return (
    <section class="pn pn-notice pn-notice-card" data-tone={headline.tone} data-emphasized={isEmphasized || undefined} style={panelStyle} aria-label={label ?? headline.title}>
      <div class="pn-notice-top">
        <Headline {...headline} />
        {badge === undefined ? null : <span class="pn-notice-badge" aria-hidden="true">{badge}</span>}
        {onDismiss ? <DismissButton onClick={onDismiss} /> : null}
      </div>
      {children}
      {buttons.length === 0 ? null : (
        <div class="pn-notice-buttons">{buttons.map((button) => <button key={button.id} type="button" data-prominent={button.isProminent || undefined} disabled={button.isDisabled} title={button.help} onClick={() => onButton?.(button.id)}>{button.title}</button>)}</div>
      )}
    </section>
  );
}

function Toast({ text, width, onAction, onDismiss }: { text: ToastText; width?: number; onAction?: (() => void) | undefined; onDismiss?: (() => void) | undefined }): JSX.Element {
  return (
    <section class="pn pn-notice pn-toast" data-tone={text.tone} style={{ ...panelStyle, ...(width === undefined ? {} : { width: `${width}px`, maxWidth: "none" }) }} role={text.tone === "error" ? "alert" : "status"} aria-label={text.label}>
      <Headline tone={text.tone} symbol={text.symbol} title={text.title} detail={text.detail} detailLines={text.detailLines} textWidth={text.textWidth} />
      {text.action === undefined ? null : <button type="button" class="pn-toast-action" onClick={onAction}>{text.action}</button>}
      {text.canDismiss && onDismiss ? <DismissButton onClick={onDismiss} /> : null}
    </section>
  );
}

/** The toast of `ToastSlot`. `onAction` is its button: undo, or open the fix. */
export const HudToastView = ({ toast, onAction, onDismiss }: { toast: HudToast; onAction(): void; onDismiss(): void }): JSX.Element =>
  <Toast key={toast.id} text={toastText(toast)} {...(toast.kind === "error" || toast.kind === "fixable" ? { width: NOTICE.toastWidth } : {})} onAction={onAction} onDismiss={onDismiss} />;

/**
 * In the report window below its tabs, for `TOAST_MS`: why the window opened instead of the panel. `asked` counts how often it did, 0 for
 * never: another report starts the time again (`PickyReportWindowModel.showNotice`). It fades in and out.
 */
export function NoRoomNotice({ asked, class: className }: { asked: number; class: string }): JSX.Element | null {
  const [state, setState] = useState<"shown" | "leaving" | "gone">(asked > 0 ? "shown" : "gone");
  const leave = (): void => setState((held) => (held === "shown" ? "leaving" : held));
  useEffect(() => {
    if (asked === 0) return;
    setState("shown");
    const timer = setTimeout(leave, TOAST_MS);
    return () => clearTimeout(timer);
  }, [asked]);
  useEffect(() => {
    if (state !== "leaving") return;
    const timer = setTimeout(() => setState("gone"), FADE_MS);
    return () => clearTimeout(timer);
  }, [state]);
  return state === "gone" ? null : <div class={className} data-leaving={state === "leaving" || undefined}><Toast text={noRoomText()} width={NOTICE.toastWidth} onDismiss={leave} /></div>;
}

export function ServiceCard({ notice, onAction, onDetails, onDismiss }: { notice: ServiceNotice; onAction(action: ServiceAction): void; onDetails(): void; onDismiss(): void }): JSX.Element {
  const isFailure = notice.kind === "failed";
  return (
    <NoticeCard tone={isFailure ? "warning" : "neutral"} symbol={isFailure ? "exclamationmark.triangle.fill" : undefined} title={notice.title} detail={notice.detail} isEmphasized={isFailure} buttons={serviceButtons(notice)}
      onButton={(id) => (id === "details" ? onDetails() : onAction(id as ServiceAction))} onDismiss={notice.kind === "restarting" ? undefined : onDismiss} />
  );
}

/** The buttons ask the Host; the card goes when the Host's list says so. */
export function AlarmCardView({ alarm, onSnooze, onDismiss, now }: { alarm: AlarmCard; onSnooze(id: string): void; onDismiss(id: string): void; now?: Date }): JSX.Element {
  const buttons: NoticeButton[] = [...(alarm.isRinging ? [{ id: "snooze", title: t("alarm.card.snooze"), help: t("alarm.card.snooze.help") }] : []), { id: "dismiss", title: t("alarm.card.dismiss"), isProminent: true }];
  return (
    <NoticeCard label={t("alarm.card.accessibility")} tone="warning" symbol={alarm.isRinging ? "alarm.waves.left.and.right.fill" : "alarm"} isPulsing={alarm.isRinging} title={alarm.message} titleLines={4} detail={alarmTime(alarm, currentLocale(), now)} detailLines={1}
      badge={alarm.others > 0 ? `+${alarm.others}` : undefined} isEmphasized buttons={buttons} onButton={(id) => (id === "snooze" ? onSnooze : onDismiss)(alarm.id)} />
  );
}

/** A card for every waiting use: one hidden behind another could not be stopped. A card leaves only with the Host's list. */
export function VaultCards({ notices, resolutions, onCancel, onUseNow, clock = Date.now }: { notices: readonly VaultNotice[]; resolutions: Readonly<Record<string, VaultResolution>>; onCancel(id: string): void; onUseNow(id: string): void; clock?: () => number }): JSX.Element {
  const [now, setNow] = useState(clock);
  useEffect(() => {
    if (notices.length === 0) return;
    const timer = setInterval(() => setNow(clock()), 250);
    return () => clearInterval(timer);
  }, [notices.length === 0, clock]);
  return (
    <div class="pn-vault">
      {notices.map((notice) => {
        const { seconds, fractionLeft } = vaultCountdown(notice, now);
        const resolution = resolutions[notice.id];
        const isResolving = resolution === "resolving";
        return (
          <NoticeCard key={notice.id} label={`${t("vault.notice.accessibility")}, ${counted.usedIn(seconds)}`} tone="info" symbol="timer" title={t("vault.notice.title", notice.itemName)} titleLines={2} detail={notice.detail} detailLines={3} badge={t("vault.notice.badge", seconds)}
            buttons={[{ id: "cancel", title: t("vault.notice.cancel"), isDisabled: isResolving }, { id: "useNow", title: t("vault.notice.useNow"), isProminent: true, isDisabled: isResolving }]} onButton={(id) => (id === "cancel" ? onCancel : onUseNow)(notice.id)}>
            <div class="pn-notice-extra">
              <span class="pn-notice-bar" aria-hidden="true"><span style={{ width: `${fractionLeft * 100}%` }} /></span>
              {resolution === "cancelFailed" || resolution === "useNowFailed" ? <p class="pn-notice-failure" role="alert">{resolution === "cancelFailed" ? t("vault.notice.cancelFailed") : t("vault.notice.useNowFailed")}</p> : null}
            </div>
          </NoticeCard>
        );
      })}
    </div>
  );
}
