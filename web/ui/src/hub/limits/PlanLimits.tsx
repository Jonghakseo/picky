/** "Plan limits" of Statistics > AI usage (`PickyHubUsageLimitsSection` in PickyUsageLimitsViews.swift). */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { hubTokens } from "../../desktop/tokens/hub";
import { Icon } from "../../icon/Icon";
import { Mark } from "../../icon/Mark";
import { t } from "../../i18n";
import { HubButton, HubTextLink } from "../components/buttons";
import { HubCaption, HubCard } from "../components/cards";
import { classes, px, useHub } from "../components/environment";
import { HubInlineStatus, HubSubsectionTitle } from "../components/states";
import { HubCheckbox, HubSegments } from "../components/toggles";
import { columnCount } from "../model/layout";
import { cardAccounts, type CardAccounts, type OtherAccount } from "./accounts";
import { shownProviders, type LimitsState } from "./loader";
import {
  checkedText, creditsText, isStale, paceHelp, paceMarker, paceOf, PROVIDER_FACE, resetsDeadline, resetsText, resetText, shortValueText, shownPercent, toneOf, valueText,
  type LimitMode, type LimitProviderId, type LimitResets, type LimitWindow, type ProviderLimits, type WindowKind,
} from "./rules";

export interface PlanLimitsActions {
  refresh(): void;
  setMode(mode: LimitMode): void;
  switchAccount(provider: LimitProviderId, accountId: string): void;
  signInAgain(provider: LimitProviderId, accountId: string): void;
  /** The provider's page, in the browser. */
  openUrl(url: string): void;
}
export interface PlanLimitsProps {
  data: LimitsState;
  actions: PlanLimitsActions;
  /** The section is in view: its times move on. */
  isActive: boolean;
  /** The providers that also show outside the Hub (the Mac's menu bar). Without a place for them there is no check box. */
  pins?: { shown: ReadonlySet<LimitProviderId>; set(provider: LimitProviderId, isShown: boolean): void };
  now?: () => number;
}

/** The time, moved on with every minute of the clock and when the section comes back into view. */
function useMinute(clock: () => number, isActive: boolean): number {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!isActive) return;
    let timer: ReturnType<typeof setTimeout>;
    const wait = (): void => { timer = setTimeout(() => { tick((count) => count + 1); wait(); }, 60_000 - (Date.now() % 60_000)); };
    tick((count) => count + 1);
    wait();
    return () => clearTimeout(timer);
  }, [isActive]);
  return clock();
}

const Bar = ({ window, mode, marker }: { window: LimitWindow | null; mode: LimitMode; marker?: number | undefined }): JSX.Element => (
  <i class="pl-bar" aria-hidden="true">
    {window && <b style={{ width: `${shownPercent(window, mode)}%` }} />}
    {marker !== undefined && <u style={{ left: `${marker * 100}%` }} />}
  </i>
);

interface View { mode: LimitMode; now: number }

/** Read out as one sentence; what is drawn is for the eyes. */
function LimitRow({ title, window, kind, isDimmed, mode, now }: View & { title: string; window: LimitWindow | null; kind: WindowKind; isDimmed: boolean }): JSX.Element {
  // Old values say nothing about the pace now.
  const pace = isDimmed ? undefined : paceOf(window, kind, now);
  const [value, reset] = [valueText(window, mode), resetText(window, now)];
  const ahead = pace?.isAhead ? t("usageLimits.pace.ahead") : undefined;
  return (
    <div class={classes("pl-row", isDimmed && "pl-dimmed")} role="group" aria-label={[title, value, ahead, reset].filter(Boolean).join(", ")} data-tone={toneOf(window)}>
      <strong aria-hidden="true">{title}</strong>
      <Bar window={window} mode={mode} marker={pace && paceMarker(pace, mode)} />
      <div aria-hidden="true">
        <span class="pl-value">{value}</span>
        {ahead && <span class="pl-ahead" title={paceHelp(pace!, mode)}>{ahead}</span>}
        <span class="pl-reset">{reset}</span>
      </div>
    </div>
  );
}

function ResetsRow({ title, resets, now }: { title: string; resets: LimitResets | null; now: number }): JSX.Element {
  const deadline = resetsDeadline(resets, now);
  return (
    <div class="pl-line">
      <strong>{title}</strong>
      <span class="pl-resets" title={deadline?.help} data-none={(resets?.available ?? 0) > 0 ? undefined : ""}>{deadline && <i data-deadline={deadline.tone} aria-hidden="true" />}{resetsText(resets)}</span>
    </div>
  );
}

function Meter({ title, window, mode }: { title: string; window: LimitWindow; mode: LimitMode }): JSX.Element {
  return <span class="pl-meter" data-tone={toneOf(window)}><span>{title}</span><Bar window={window} mode={mode} /><span class="pl-value">{shortValueText(window, mode)}</span></span>;
}

function OtherDetail({ account, mode, now }: View & Pick<OtherAccount, "account">): JSX.Element | null {
  const { session, weekly, models = [], needsLogin, errorMessage } = account;
  if (needsLogin) return <HubCaption text={t("usageLimits.accounts.needsLogin")} tone="warning" />;
  if (!session && !weekly) return errorMessage === null ? null : <div title={errorMessage}><HubCaption text={t("usageLimits.accounts.unavailable")} tone="tertiary" /></div>;
  return (
    <>
      <div class="pl-meters">
        {session && <Meter title={t("usageLimits.session")} window={session} mode={mode} />}
        {weekly && <Meter title={t("usageLimits.weekly")} window={weekly} mode={mode} />}
        {models.map((window) => <Meter key={window.model} title={t("usageLimits.model.weekly", window.model)} window={window} mode={mode} />)}
      </div>
      {/* An account that is nearly out is worth a switch only after its reset. */}
      {toneOf(session) === "danger" && <HubCaption text={t("usageLimits.accounts.sessionReset", resetText(session, now))} tone="tertiary" />}
    </>
  );
}

function OtherAccounts({ provider, accounts: { others, isSwitching }, actions, ...view }: View & { provider: LimitProviderId; accounts: CardAccounts; actions: PlanLimitsActions }): JSX.Element {
  return (
    <div class="pl-others">
      <h3>{t("usageLimits.accounts.others")}</h3>
      {others.map(({ account, name, isSuggested }) => (
        <div key={account.accountId} class="pl-other">
          <div>
            <div class="pl-name"><span class="hb-cut" title={name}>{name}</span>{account.plan && <span class="pl-other-plan">{account.plan}</span>}</div>
            <OtherDetail account={account} {...view} />
          </div>
          {account.needsLogin
            ? <HubButton title={t("settings.oauth.account.signInAgain")} role="secondary" isEnabled={!isSwitching} onPress={() => actions.signInAgain(provider, account.accountId)} />
            : <HubButton title={t("usageLimits.accounts.switch")} label={t("usageLimits.accounts.switch.accessibility", name)} role={isSuggested ? "primary" : "secondary"} isEnabled={!isSwitching} onPress={() => actions.switchAccount(provider, account.accountId)} />}
        </div>
      ))}
    </div>
  );
}

const PageLink = ({ title, url, onOpen }: { title: string; url: string; onOpen: (url: string) => void }): JSX.Element => <button type="button" role="link" class="pl-link hb-focus" title={url} onClick={() => onOpen(url)}>{title}<Icon name="arrow.up.right" size={12} /></button>;

function Card({ limits, accounts, actions, pins, ...view }: View & { limits: ProviderLimits; accounts: CardAccounts; actions: PlanLimitsActions; pins: PlanLimitsProps["pins"] }): JSX.Element {
  const { provider, plan, session, weekly, models = [], resets, modelResets = [], checkedAt, errorMessage } = limits;
  const face = PROVIDER_FACE[provider];
  const isOld = isStale(limits);
  const credits = creditsText(limits);
  return (
    <HubCard class="pl-card">
      <div class="pl-head">
        <header>
          <span class="pl-logo" data-provider={provider}><Mark name={face.logo} size={18} /></span>
          <h3>{face.name}</h3>
          {plan && <span class="pl-plan">{plan}</span>}
          <span class="pl-checked" data-stale={isOld ? "" : undefined}>{checkedText(limits, view.now)}</span>
        </header>
        {accounts.activeName !== undefined && <div class="pl-name"><span class="hb-cut" title={accounts.activeName}>{accounts.activeName}</span>{accounts.others.length > 0 && <span class="pl-in-use">{t("settings.oauth.account.inUse")}</span>}</div>}
      </div>
      {accounts.notice && <HubInlineStatus {...accounts.notice} />}
      <LimitRow title={t("usageLimits.session")} window={session} kind="session" isDimmed={isOld} {...view} />
      <LimitRow title={t("usageLimits.weekly")} window={weekly} kind="weekly" isDimmed={isOld} {...view} />
      {models.map((window) => <LimitRow key={window.model} title={t("usageLimits.model.weekly", window.model)} window={window} kind="weekly" isDimmed={isOld} {...view} />)}
      {accounts.others.length > 0 && <OtherAccounts provider={provider} accounts={accounts} actions={actions} {...view} />}
      {isOld && <div class="pl-error" title={errorMessage ?? undefined}><HubCaption text={checkedAt === null ? t("usageLimits.error.unavailable") : t("usageLimits.error.stale")} tone="warning" /></div>}
      <hr />
      {credits && <div class="pl-credits"><div class="pl-line"><strong>{t("usageLimits.credits.title")}</strong><strong>{credits.balance}</strong></div><HubCaption text={credits.status} /></div>}
      <ResetsRow title={t("usageLimits.resets.title")} resets={resets} now={view.now} />
      {modelResets.map((own) => <ResetsRow key={own.model} title={t("usageLimits.model.resets", own.model)} resets={own} now={view.now} />)}
      <div class="pl-links">
        <PageLink title={t("usageLimits.link.status")} url={face.statusUrl} onOpen={actions.openUrl} />
        <PageLink title={t("usageLimits.link.dashboard")} url={face.usageUrl} onOpen={actions.openUrl} />
      </div>
      {pins && <div class="pl-pin"><HubCheckbox label={t("usageLimits.menuBar.toggle")} isOn={pins.shown.has(provider)} onChange={(isShown) => pins.set(provider, isShown)} /></div>}
    </HubCard>
  );
}

/** Nothing until the first check came through, and nothing without a subscription: there is no loading or error state. */
export function PlanLimits({ data, actions, isActive, pins, now: clock = Date.now }: PlanLimitsProps): JSX.Element | null {
  const { contentWidth, fontScale } = useHub();
  const now = useMinute(clock, isActive);
  const { snapshot, isRefreshing, mode, busy, notices } = data;
  const providers = shownProviders(data);
  if (providers.length === 0) return null;
  const accountsOf = (id: LimitProviderId) => (snapshot?.accounts ?? []).filter(({ provider }) => provider === id);
  const columns = columnCount(contentWidth / fontScale, { maximum: 2, spacing: hubTokens.space.field });
  return (
    <section class="pl" aria-label={t("usageLimits.title")}>
      <div class="pl-title">
        <HubSubsectionTitle title={t("usageLimits.title")} />
        <div>
          <HubSegments label={t("usageLimits.display")} options={[{ value: "remaining", title: t("usageLimits.display.remaining") }, { value: "used", title: t("usageLimits.display.used") }]} value={mode} onChange={actions.setMode} />
          <HubTextLink title={t("hub.stats.refresh")} isEnabled={!isRefreshing} onPress={actions.refresh} />
        </div>
      </div>
      <div class="pl-cards" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: px(hubTokens.space.field) }}>
        {providers.map((limits) => (
          <Card
            key={limits.provider} limits={limits} mode={mode} now={now} actions={actions} pins={pins}
            accounts={cardAccounts({ accounts: accountsOf(limits.provider), notice: notices[limits.provider], isSwitching: busy[limits.provider] === "switch", isRefreshing })}
          />
        ))}
      </div>
      <div class="pl-captions">
        <HubCaption text={mode === "used" ? t("usageLimits.caption.used") : t("usageLimits.caption")} tone="tertiary" />
        {providers.some(({ provider }) => accountsOf(provider).length > 1) && <HubCaption text={t("usageLimits.accounts.caption")} tone="tertiary" />}
      </div>
    </section>
  );
}
