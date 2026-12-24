/** The dashboard's own cards (`PickyHubDashboardSections`, `PickyHubDaemonHealthCard`, `PickyHubUpdateNoticeView`). */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon, type SymbolName } from "../../icon/Icon";
import { t } from "../../i18n";
import { HubButton, HubTextLink, Spinner } from "../components/buttons";
import { px, useHub } from "../components/environment";
import { HubBadgePill, HubInlineStatus } from "../components/states";
import { useWrapMark } from "../calendar/view/use-fits";
import { attentionView, runTime, type Attention, type UpcomingRun } from "./summary";
import { updateCard, type UpdateNotice, type UpdatePhase } from "./update";

export function AttentionCard({ items, onOpen }: { items: readonly Attention[]; onOpen: (item: Attention) => void }): JSX.Element {
  const { mainAgentName } = useHub();
  return (
    <section class="hb-card hd-attention">
      <header><h2>{t("hub.dashboard.attention.title")}</h2><span aria-hidden="true"><HubBadgePill text={String(items.length)} /></span></header>
      {items.map((item) => {
        const { id, icon, tone, title, detail, action } = attentionView(item, mainAgentName);
        return (
          <div key={id} class="hd-attention-row" id={`hub-attention-${id}`}>
            <span class={`hd-tile hd-tile-${tone}`}><Icon name={icon} size={16} /></span>
            <div><strong>{title}</strong>{detail !== undefined && <span title={detail}>{detail}</span>}</div>
            <HubButton title={action} role="secondary" onPress={() => onOpen(item)} />
          </div>
        );
      })}
    </section>
  );
}

export function UpcomingCard({ runs, now, onShowCalendar }: { runs: readonly UpcomingRun[]; now: number; onShowCalendar: () => void }): JSX.Element {
  return (
    <section class="hb-card hd-upcoming">
      <header><Icon name="calendar" size={15} /><h2>{t("hub.dashboard.upcoming.title")}</h2><HubTextLink title={t("hub.dashboard.upcoming.showCalendar")} onPress={onShowCalendar} /></header>
      {runs.length === 0 ? <p class="hb-selectable">{t("hub.dashboard.upcoming.empty")}</p> : (
        <ul>{runs.map(({ jobId, name, at, repeats }) => <li key={jobId}><time>{runTime(at, now)}</time><span title={name}>{name}</span><em>{t(repeats ? "hub.dashboard.upcoming.repeats" : "hub.dashboard.upcoming.once")}</em></li>)}</ul>
      )}
    </section>
  );
}

export type MedalTier = "bronze" | "silver" | "gold";
/**
 * A medal earned lately, or else the closest next one. `medalHighlight` (medal.ts) chooses it from the badge board and words it.
 */
export interface MedalHighlight {
  kind: "earned" | "next" | "all";
  /** On the disc. */
  icon: SymbolName;
  tier: MedalTier;
  name: string;
  tierName?: string;
  rule?: string;
  /** Towards the next one: "7 / 10" and the share done. */
  progress?: { text: string; fraction: number };
}

export function MedalStrip({ medal, disc, onOpen }: { medal: MedalHighlight; /** The medal itself (`PickyHubMedalDisc`). */ disc: ComponentChildren; onOpen: () => void }): JSX.Element {
  return (
    <button type="button" class={`hd-medal hd-medal-${medal.tier} hb-focus`} aria-description={t("hub.dashboard.badge.open")} onClick={onOpen}>
      <span class="hd-medal-disc" aria-hidden="true">{disc}</span>
      <span class="hd-medal-text">
        <em>{t(medal.kind === "next" ? "hub.dashboard.badge.next" : "hub.dashboard.badge.recent")}</em>
        <span><strong>{medal.kind === "all" ? t("hub.stats.badges.allEarned") : medal.name}</strong>{medal.tierName !== undefined && <b>{t("hub.dashboard.badge.tier", medal.tierName)}</b>}</span>
        {medal.rule !== undefined && <span class="hd-medal-rule">{medal.rule}</span>}
      </span>
      {medal.progress && <span class="hd-medal-progress"><span>{medal.progress.text}</span><i><i style={{ width: px(Math.max(6, 120 * medal.progress.fraction)) }} /></i></span>}
      <Icon name="chevron.right" size={13} />
    </button>
  );
}

export interface RemoteSummary {
  isWebOn: boolean;
  isTelegramOn: boolean;
  gateway: "stopped" | "starting" | "running" | "failed";
  paired: number;
  online: number;
}
/** Only while remote access runs: the dashboard never advertises it. */
export function RemoteRow({ remote, onManage }: { remote: RemoteSummary; onManage: () => void }): JSX.Element | null {
  const { isWebOn, isTelegramOn, gateway, paired, online } = remote;
  if (!isWebOn && !isTelegramOn) return null;
  const detail = [isWebOn && t("hub.dashboard.remote.devices", paired, online), isTelegramOn && t("hub.dashboard.remote.telegram")].filter(Boolean).join(" \u00b7 ");
  const title = gateway === "running" ? t("hub.dashboard.remote.running") : gateway === "failed" ? t("hub.dashboard.remote.failed") : t("hub.dashboard.remote.starting");
  return (
    <section class="hb-card hd-remote" data-gateway={gateway}>
      <Icon name="iphone.radiowaves.left.and.right" size={18} />
      <div><strong><i />{title}</strong><span>{detail}</span></div>
      <HubTextLink title={t("hub.dashboard.remote.manage")} onPress={onManage} />
    </section>
  );
}

const HEALTH_ACTION = {
  retry: "daemonHealth.action.retry", openDownloadPage: "daemonHealth.action.openDownloadPage", reportProblem: "daemonHealth.action.reportProblem", viewLogs: "daemonHealth.action.viewLogs",
  stopOtherHostAndStart: "daemonHealth.action.stopOtherHostAndStart", switchNow: "daemonHealth.action.switchNow",
} as const;
export type HealthAction = keyof typeof HEALTH_ACTION;
/** What is wrong with the local service, worded by whoever runs it (`PickyDaemonHealthPresentation`): the HUD says the same. */
export interface ServiceHealth {
  kind: "restarting" | "failed" | "switchingVersion";
  title: string;
  detail: string;
  /** A port, an exit code or a path. */
  technicalDetail?: string;
  primary?: HealthAction;
  secondary: readonly HealthAction[];
}

/** Two lines at most, cut in the middle: a path and an exit code both say most at their ends. CSS cuts only at the end. */
function MiddleCut({ text }: { text: string }): JSX.Element {
  const box = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const node = box.current!;
    const letters = [...text];
    const show = (kept: number): boolean => {
      node.textContent = kept >= letters.length ? text : `${letters.slice(0, Math.ceil(kept / 2)).join("")}\u2026${letters.slice(letters.length - Math.floor(kept / 2)).join("")}`;
      return node.scrollHeight <= node.clientHeight + 1;
    };
    const cut = (): void => {
      if (show(letters.length)) return;
      let [fits, tooMany] = [0, letters.length];
      while (tooMany - fits > 1) {
        const middle = Math.floor((fits + tooMany) / 2);
        if (show(middle)) fits = middle;
        else tooMany = middle;
      }
      show(fits);
    };
    cut();
    const observer = new ResizeObserver(cut);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text]);
  return <p ref={box} class="hd-technical" title={text} />;
}

export function HealthCard({ health, onAction }: { health: ServiceHealth; onAction: (action: HealthAction) => void }): JSX.Element {
  const buttons = useWrapMark<HTMLDivElement>();
  const { kind, title, detail, technicalDetail, primary, secondary } = health;
  return (
    <section class="hb-card hd-health" data-failed={kind === "failed" || undefined} role="status">
      {kind === "failed" ? <Icon name="exclamationmark.triangle.fill" size={14} /> : <Spinner size={13} />}
      <div class="hb-selectable"><strong>{title}</strong><p>{detail}</p>{technicalDetail !== undefined && <MiddleCut text={technicalDetail} />}</div>
      <div ref={buttons} class="hd-health-buttons">
        {primary && <HubButton title={t(HEALTH_ACTION[primary])} onPress={() => onAction(primary)} />}
        {secondary.map((action) => <HubButton key={action} title={t(HEALTH_ACTION[action])} role="secondary" onPress={() => onAction(action)} />)}
      </div>
    </section>
  );
}

/** `clearUpToDateNotice` in PickyUpdaterController. */
export const UP_TO_DATE_MS = 8_000;

type ShownPhase = Exclude<UpdatePhase, { kind: "none" }>;
function updateText(card: ShownPhase, version: string): { icon: SymbolName; title: string; detail?: string } {
  switch (card.kind) {
    case "checking": return { icon: "arrow.triangle.2.circlepath", title: t("hub.dashboard.update.checking.title") };
    case "upToDate": return { icon: "checkmark", title: t("hub.dashboard.update.upToDate.title"), detail: t("hub.dashboard.update.upToDate.detail") };
    case "available": return { icon: "arrow.down", title: t("hub.dashboard.update.available.title", version), detail: t("hub.dashboard.update.available.detail") };
    case "downloading": return { icon: "arrow.down", title: t("hub.dashboard.update.downloading.title", version), detail: card.progress === undefined ? t("hub.dashboard.update.downloading.detail") : t("hub.dashboard.update.downloading.progress", Math.round(card.progress * 100)) };
    case "ready": case "installing": return { icon: "arrow.down", title: t("hub.dashboard.update.ready.title", version), detail: t("hub.dashboard.update.ready.detail") };
    case "failed": return { icon: "exclamationmark.circle", title: t("hub.dashboard.update.failed.title"), detail: t("hub.dashboard.update.failed.detail") };
  }
}

export interface UpdateActions {
  /** Checks, downloads or installs, whatever the card offers. */
  run(): void;
  openReleaseNotes(): void;
  later(): void;
  noticeEnded(): void;
}

function UpdateButton({ card, isInformationOnly, onRun }: { card: ShownPhase; isInformationOnly: boolean; onRun: () => void }): JSX.Element | null {
  switch (card.kind) {
    case "available": return <HubButton title={t(isInformationOnly ? "hub.dashboard.update.releaseNotes" : "hub.dashboard.update.action")} onPress={onRun} />;
    case "ready": return <HubButton title={t("hub.dashboard.update.install")} onPress={onRun} />;
    case "checking": return <HubButton title={t("hub.dashboard.update.checking.button")} isBusy onPress={onRun} />;
    case "downloading": return <HubButton title={t("hub.dashboard.update.downloading.button")} isBusy onPress={onRun} />;
    case "installing": return <HubButton title={t("hub.dashboard.update.installing")} isBusy onPress={onRun} />;
    case "failed": return <HubButton title={t("hub.common.retry")} role="secondary" onPress={onRun} />;
    case "upToDate": return null;
  }
}

export function UpdateCard({ notice, currentVersion, actions }: { notice: UpdateNotice; currentVersion: string; actions: UpdateActions }): JSX.Element | null {
  const card = updateCard(notice);
  const { version, isInformationOnly, releaseNotesUrl } = notice;
  const noticeEnded = useRef(actions.noticeEnded);
  noticeEnded.current = actions.noticeEnded;
  useEffect(() => {
    if (card?.kind !== "upToDate") return;
    const timer = setTimeout(() => noticeEnded.current(), UP_TO_DATE_MS);
    return () => clearTimeout(timer);
  }, [card?.kind]);
  if (!card) return null;
  const { icon, title, detail } = updateText(card, version ?? "");
  const hasVersion = version !== undefined && ["available", "downloading", "ready", "installing"].includes(card.kind);
  const isOffer = card.kind === "available" || card.kind === "ready";
  return (
    <section class="hb-card hd-update" data-card={card.kind} role="status">
      <span class="hd-tile"><Icon name={icon} size={17} /></span>
      <div><strong>{title}{hasVersion && <span aria-label={t("hub.dashboard.update.versionBadge", currentVersion, version)}><HubBadgePill text={`${currentVersion} \u2192 ${version}`} /></span>}</strong>{detail !== undefined && <span>{detail}</span>}</div>
      <div class="hd-update-buttons">
        {(isOffer || card.kind === "failed") && <HubTextLink title={t("hub.dashboard.update.later")} onPress={actions.later} />}
        {isOffer && releaseNotesUrl !== undefined && !isInformationOnly && <HubButton title={t("hub.dashboard.update.releaseNotes")} role="secondary" onPress={actions.openReleaseNotes} />}
        <UpdateButton card={card} isInformationOnly={isInformationOnly} onRun={actions.run} />
      </div>
    </section>
  );
}

/** `PickyHubShareLinks.homepage`. */
const SHARE_LINK = "https://picky.day";
const COPIED_MS = 1_500;
export function ShareRow({ onCopy }: { onCopy: (text: string) => void }): JSX.Element {
  const [isCopied, setCopied] = useState(false);
  useEffect(() => {
    if (!isCopied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [isCopied]);
  return (
    <div class="hd-share">
      <Icon name="square.and.arrow.up" size={13} /><span class="hb-selectable">{t("hub.dashboard.share.message")}</span>
      {isCopied ? <HubInlineStatus tone="success" message={t("hub.dashboard.share.copied")} /> : <HubTextLink title={t("hub.dashboard.share.copy")} onPress={() => { onCopy(SHARE_LINK); setCopied(true); }} />}
    </div>
  );
}
