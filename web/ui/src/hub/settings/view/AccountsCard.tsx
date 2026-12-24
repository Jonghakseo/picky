/** Settings > Accounts and agents: the sign-ins (`PickySettingsOAuthProviderRow`). */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { HubCaption, HubSettingsCard, HubSettingsRow, HubSettingsRowContent, HubStatusText } from "../../components/cards";
import { classes, useHub } from "../../components/environment";
import { HubEllipsisMenu } from "../../components/menus";
import { confirm, HubPromptDialog } from "../../components/modal";
import { HubInlineStatus } from "../../components/states";
import { CONTROL_WIDTH, COPIED_NOTE_MS, DIALOG_WIDTH } from "../../constants";
import { useEditor } from "../editor";
import {
  accountName, accountRow, isProviderBusy, LOGIN_PROVIDERS, meters, namePlaceholder, NO_PROVIDER_STATE, PROVIDER, providerActions, providerNotices, resetText, signOutQuestion, statusWord,
  type Account, type LoginProvider, type ProviderAction, type ProviderState,
} from "../model/accounts";

function DeviceCode({ code, onCopy, onOpen }: { code: { userCode: string; url: string }; onCopy: () => void; onOpen: () => void }): JSX.Element {
  // Each press starts the note's time over.
  const [copies, setCopies] = useState(0);
  useEffect(() => {
    if (copies === 0) return;
    const timer = setTimeout(() => setCopies(0), COPIED_NOTE_MS);
    return () => clearTimeout(timer);
  }, [copies]);
  return (
    <div class="hs-code">
      <p>{t("settings.oauth.deviceCode.instructions")}</p>
      <strong class="hb-selectable" aria-label={t("settings.oauth.deviceCode.accessibility", code.userCode)}>{code.userCode}</strong>
      <span class="hb-selectable hb-cut">{code.url}</span>
      <div>
        <button type="button" class={classes("hb-focus", copies > 0 ? "hb-tone-success" : "hb-tone-secondary")} onClick={() => { onCopy(); setCopies(copies + 1); }}><Icon name={copies > 0 ? "checkmark" : "doc.on.doc"} size={14} />{copies > 0 ? t("settings.oauth.deviceCode.copied") : t("settings.oauth.deviceCode.copy")}</button>
        <button type="button" class="hb-focus hb-tone-action" onClick={onOpen}><Icon name="arrow.up.right.square" size={14} />{t("settings.oauth.deviceCode.openPage")}</button>
      </div>
    </div>
  );
}

function AccountLine({ provider, account, state }: { provider: LoginProvider; account: Account; state: ProviderState }): JSX.Element {
  const { data, actions: { accounts: run } } = useEditor();
  const { modals } = useHub();
  const row = accountRow(provider, account, state);
  const name = accountName(state.accounts, account.id);
  const isBusy = isProviderBusy(state);
  const { limits } = account;
  const reset = resetText(limits, Date.now());
  const rename = (): void => {
    modals.present({
      width: DIALOG_WIDTH.confirm, label: t("settings.oauth.account.rename.title"), content: () => (
        <HubPromptDialog
          title={t("settings.oauth.account.rename.title")} message={t("settings.oauth.account.rename.message")} confirmTitle={t("settings.oauth.account.rename.save")} initial={account.name ?? ""} placeholder={namePlaceholder(state.accounts, account.id)}
          onCancel={() => modals.dismiss()} onConfirm={(text) => { modals.dismiss(); run.rename(provider, account.id, text); }}
        />
      ),
    });
  };
  const disconnect = (): void => void confirm(modals, { ...signOutQuestion(state.accounts, account.id), confirmTitle: t("settings.oauth.disconnect"), onConfirm: () => run.signOut(provider, account.id) });
  return (
    <div class={classes("hs-account", row.showsInUse && "hs-account-used")}>
      <button type="button" class="hs-account-choice hb-focus" aria-pressed={account.isActive} aria-disabled={!row.canSwitch || undefined} aria-label={t("settings.oauth.account.use.accessibility", name)} onClick={() => row.canSwitch && run.use(provider, account.id)}>
        {row.showsChoice && <span class="hs-radio" data-on={account.isActive || undefined} data-off={(!row.canSwitch && !account.isActive) || undefined} />}
        <span class="hs-account-text">
          <span class="hs-account-name">
            <span class="hb-cut" title={name}>{name}</span>
            {limits?.plan && <span class="hs-plan">{limits.plan}</span>}
            {row.showsInUse && <span class="hs-in-use">{t("settings.oauth.account.inUse")}</span>}
          </span>
          {row.needsLogin ? <HubCaption text={t("settings.oauth.account.needsLogin")} tone="warning" /> : limits && meters(limits, data.accounts.limitsShow).length > 0 && (
            <span class="hs-meters">
              {meters(limits, data.accounts.limitsShow).map((meter) => <span key={meter.title} class={`hs-meter hs-meter-${meter.tone}`}><span>{meter.title}</span><i><b style={{ width: `${meter.percent}%` }} /></i><span>{meter.text}</span></span>)}
              {reset && <span class="hb-tone-tertiary">{reset}</span>}
            </span>
          )}
        </span>
      </button>
      {row.showsSignInAgain && <HubButton title={t("settings.oauth.account.signInAgain")} role="secondary" isEnabled={!isBusy} onPress={() => run.signIn(provider, { accountId: account.id })} />}
      <HubEllipsisMenu label={t("settings.oauth.account.options")} actions={[
        { title: t("settings.oauth.account.rename"), onSelect: rename },
        { title: t("settings.oauth.account.signInAgain"), disabled: isBusy, onSelect: () => run.signIn(provider, { accountId: account.id }) },
        "divider",
        { title: t("settings.oauth.disconnect"), isDestructive: true, disabled: isBusy, onSelect: disconnect },
      ]} />
    </div>
  );
}

function ProviderRows({ provider, state }: { provider: LoginProvider; state: ProviderState }): JSX.Element {
  const { actions } = useEditor();
  const { modals } = useHub();
  const { accounts: run } = actions;
  const { status, accounts } = state;
  const isBusy = isProviderBusy(state);
  const info = PROVIDER[provider];
  const word = statusWord(status);
  const code = status.kind === "signingIn" ? status.code : undefined;
  const notices = providerNotices(state);
  const face: Record<ProviderAction, { titleKey: string; isPrimary?: boolean; isAdd?: boolean; onPress: () => void }> = {
    cancel: { titleKey: "settings.oauth.cancel", onPress: () => run.cancelSignIn(provider) },
    addWithCode: { titleKey: "settings.oauth.account.addWithCode", onPress: () => run.signIn(provider, { method: "deviceCode" }) },
    add: { titleKey: "settings.oauth.account.add", isAdd: true, onPress: () => run.signIn(provider, {}) },
    reconnect: { titleKey: "settings.oauth.reconnect", onPress: () => run.signIn(provider, {}) },
    disconnect: { titleKey: "settings.oauth.disconnect", onPress: () => void confirm(modals, { ...signOutQuestion(accounts, undefined), confirmTitle: t("settings.oauth.disconnect"), onConfirm: () => run.signOut(provider) }) },
    signInWithCode: { titleKey: "settings.oauth.signInWithCode", onPress: () => run.signIn(provider, { method: "deviceCode" }) },
    signIn: { titleKey: "settings.oauth.signIn", isPrimary: true, onPress: () => run.signIn(provider, {}) },
  };
  return (
    <>
      <HubSettingsRow title={t(info.titleKey)} detail={t(info.subtitleKey)} controlWidth={CONTROL_WIDTH.wide}>
        {(accounts.length === 0 || isBusy) && <HubStatusText text={word.text} tone={word.tone} isCut />}
        {providerActions(provider, state).map((action) => {
          const { titleKey, isPrimary, isAdd, onPress } = face[action];
          return <HubButton key={action} title={t(titleKey)} role={isPrimary ? "primary" : "secondary"} isEnabled={action === "cancel" || !isBusy} {...(isAdd ? { icon: "plus" as const } : {})} onPress={onPress} />;
        })}
      </HubSettingsRow>
      {(info.notes.length > 0 || notices.length > 0 || code || status.kind === "failed") && (
        <HubSettingsRowContent isJoined>
          {info.notes.map(({ textKey, link }) => <HubInlineStatus key={textKey} tone="neutral" message={t(textKey)} {...(link ? { action: { title: t(link.titleKey), onPress: () => actions.openUrl(link.url) } } : {})} />)}
          {notices.map(({ tone, text }) => <HubInlineStatus key={text} tone={tone} message={text} />)}
          {code && <DeviceCode code={code} onCopy={() => run.copyCode(code.userCode)} onOpen={() => actions.openUrl(code.url)} />}
          {status.kind === "failed" && <HubCaption text={status.message} tone="danger" />}
        </HubSettingsRowContent>
      )}
      {accounts.length > 0 && <div class="hb-account-rows hb-joined">{accounts.map((account) => <AccountLine key={account.id} provider={provider} account={account} state={state} />)}</div>}
    </>
  );
}

export function AccountsCard(): JSX.Element {
  const { data, actions } = useEditor();
  const refresh = useRef(actions.accounts.refresh);
  useEffect(() => refresh.current(), []);
  return (
    <HubSettingsCard title={t("settings.oauth.title")} summary={t("settings.oauth.body")}>
      {LOGIN_PROVIDERS.map((provider) => <ProviderRows key={provider} provider={provider} state={data.accounts.providers[provider] ?? NO_PROVIDER_STATE} />)}
      <HubSettingsRowContent class="hs-refresh">
        <HubCaption text={t("settings.oauth.fallback")} />
        <HubButton title={t("settings.oauth.refresh")} role="secondary" icon="arrow.clockwise" onPress={actions.accounts.refresh} />
      </HubSettingsRowContent>
    </HubSettingsCard>
  );
}
