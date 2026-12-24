/** Hub > Remote access (`PickyHubRemotePage`, `PickyHubRemoteAccessSection`). */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../../i18n";
import { HubButton } from "../components/buttons";
import { classes, useHub } from "../components/environment";
import { HubNotice, HubSettingsCard, HubSettingsRow } from "../components/cards";
import { HubColumn, HubInlineStatus, HubPageHeader, HubSubsectionTitle } from "../components/states";
import { HubSwitch } from "../components/toggles";
import type { HubPageProps } from "../shell/registry";
import { ActivitySection } from "./ActivitySection";
import { DeviceRow, LockCard } from "./Devices";
import { Address, EntranceCard, RowMessage } from "./Entrance";
import { needsGateway, offersTrustedNetwork, overallLine, pairingAvailability, webLine, type StatusLine } from "./model";
import { PairingSheet } from "./PairingSheet";
import { TelegramSection } from "./Telegram";
import type { RemoteActions, RemoteData, RemoteSettings } from "./types";

export interface RemotePageProps extends HubPageProps {
  settings: RemoteSettings;
  /** Absent where nothing can run the gateway: one notice stands for the page. */
  data?: RemoteData;
  /** Read by the pairing sheet, which outlives the drawing that opened it. */
  current: () => { data: RemoteData; settings: RemoteSettings };
  actions: RemoteActions;
}

type Change = (field: string, value: string | boolean, part?: "telegram") => void;

function Row({ titleKey, detailKey, isOn, isEnabled = true, onChange }: { titleKey: string; detailKey: string; isOn: boolean; isEnabled?: boolean; onChange: (isOn: boolean) => void }): JSX.Element {
  return <HubSettingsRow title={t(titleKey)} detail={t(detailKey)}><HubSwitch label={t(titleKey)} isOn={isOn} isEnabled={isEnabled} onChange={onChange} /></HubSettingsRow>;
}

function Line({ line, onRestart }: { line: StatusLine; onRestart: () => void }): JSX.Element {
  return <HubInlineStatus tone={line.tone} message={line.text} {...(line.canRestart ? { action: { title: t("settings.remote.status.retry"), onPress: onRestart } } : {})} />;
}

function WebSection({ settings, data, current, actions, onChange }: { settings: RemoteSettings; data: RemoteData; current: RemotePageProps["current"]; actions: RemoteActions; onChange: Change }): JSX.Element {
  const { modals } = useHub();
  const { speechPermission } = data;
  const line = webLine(settings, data);
  const pairing = pairingAvailability(settings, data);
  const trusts = offersTrustedNetwork(settings.entrance);
  // The way in can be chosen before the web app is on; the rest has nothing to show then.
  const waiting = settings.enabled ? {} : { inert: true };
  const pair = (): void => {
    actions.pairing.start();
    modals.present({ label: t("settings.remote.pair.title"), onWillDismiss: actions.pairing.close, content: () => <PairingSheet current={current} actions={actions.pairing} onClose={() => modals.dismiss()} /> });
  };
  return (
    <>
      <div>
        <HubSubsectionTitle title={t("settings.remote.web")} />
        <HubSettingsCard>
          <Row titleKey="settings.remote.toggle" detailKey="settings.remote.toggle.detail" isOn={settings.enabled} onChange={(isOn) => onChange("enabled", isOn)} />
          {speechPermission && (
            <HubSettingsRow title={t("settings.remote.speech")} detail={speechPermission === "ask" ? t("settings.remote.speech.detail") : t("settings.remote.speech.blocked")}>
              {speechPermission === "ask" ? <HubButton title={t("settings.remote.speech.request")} role="secondary" icon="mic" isBusy={data.isRequestingSpeech} onPress={actions.requestSpeech} /> : <HubButton title={t("settings.remote.speech.openSettings")} role="secondary" icon="gear" onPress={actions.openSpeechSettings} />}
            </HubSettingsRow>
          )}
        </HubSettingsCard>
      </div>
      {line && <Line line={line} onRestart={actions.restartGateway} />}
      <div class={classes(!settings.enabled && "hr-off")} {...waiting}>
        <HubSubsectionTitle title={t("settings.remote.thisMac")} />
        <HubSettingsCard>
          <HubSettingsRow title={t("settings.remote.openBrowser")} detail={t("settings.remote.openBrowser.detail")}><HubButton title={t("settings.remote.openBrowser")} icon="safari" isBusy={data.isOpeningBrowser} isEnabled={data.gateway.kind === "running" && data.isHubConnected} onPress={actions.openInBrowser} /></HubSettingsRow>
          <HubSettingsRow title={t("settings.remote.localOnly.address")} detail={t("settings.remote.localOnly.detail")}><Address url={data.localUrl} /></HubSettingsRow>
        </HubSettingsCard>
      </div>
      <div><HubSubsectionTitle title={t("settings.remote.remoteSection")} /><EntranceCard settings={settings} data={data} actions={actions} onChange={onChange} /></div>
      <div class={classes(!settings.enabled && "hr-off")} {...waiting}>
        <HubSubsectionTitle title={t("settings.remote.devices")} />
        <HubSettingsCard>
          <HubSettingsRow title={t("settings.remote.pair")} detail={t(pairing.detailKey)}><HubButton id="hub-remote-pair" title={t("settings.remote.pair.action")} icon="qrcode" isEnabled={pairing.isAvailable} onPress={pair} /></HubSettingsRow>
          <Row titleKey="settings.remote.trustedNetwork" detailKey={trusts ? "settings.remote.trustedNetwork.detail" : "settings.remote.trustedNetwork.cloudflare"} isOn={trusts && settings.trustedNetworkPairing} isEnabled={trusts} onChange={(isOn) => onChange("trustedNetworkPairing", isOn)} />
          <Row titleKey="settings.remote.vaultAlways" detailKey="settings.remote.vaultAlways.detail" isOn={settings.webVaultAlwaysAllow} onChange={(isOn) => onChange("webVaultAlwaysAllow", isOn)} />
          {data.devices.length === 0 ? <RowMessage tone="neutral" text={t("settings.remote.devices.empty")} /> : data.devices.map((device) => <DeviceRow key={device.id} device={device} onRevoke={actions.revokeDevice} />)}
        </HubSettingsCard>
      </div>
      <HubNotice text={t("settings.remote.notice")} />
    </>
  );
}

function Controls({ settings, data, current, actions }: { settings: RemoteSettings; data: RemoteData; current: RemotePageProps["current"]; actions: RemoteActions }): JSX.Element {
  const [error, setError] = useState<string>();
  const recheck = useRef(actions.recheckTools);
  recheck.current = actions.recheckTools;
  useEffect(() => {
    recheck.current();
    // Back from installing Tailscale or cloudflared, or from signing in: nobody should have to press "Check again".
    const again = (): void => recheck.current();
    addEventListener("focus", again);
    return () => removeEventListener("focus", again);
  }, []);
  const change: Change = (field, value, part) => void actions.change([{ path: part ? [part, field] : [field], value }]).then(setError);
  return (
    <div class="hs-section">
      <LockCard data={data} telegramOn={settings.telegram.enabled} actions={actions} />
      <Line line={overallLine(settings, data.gateway)} onRestart={actions.restartGateway} />
      {error && <HubInlineStatus tone="error" message={error} />}
      {/* Closing Picky does not close it any more: said where it is turned on. */}
      {needsGateway(settings) && data.isRunByBackgroundHost && <HubNotice text={t("settings.remote.backgroundNotice")} />}
      <HubSettingsCard><Row titleKey="settings.remote.keepAwake" detailKey="settings.remote.keepAwake.detail" isOn={settings.keepAwake} onChange={(isOn) => change("keepAwake", isOn)} /></HubSettingsCard>
      <WebSection settings={settings} data={data} current={current} actions={actions} onChange={change} />
      <TelegramSection settings={settings} data={data} actions={actions} onChange={change} />
      <ActivitySection data={data} actions={actions.activity} />
    </div>
  );
}

export function RemotePage({ settings, data, current, actions }: RemotePageProps): JSX.Element {
  return (
    <HubColumn>
      <HubPageHeader title={t("hub.nav.remote")} subtitle={t("hub.page.remote.subtitle")} />
      {data ? <Controls settings={settings} data={data} current={current} actions={actions} /> : <HubNotice text={t("settings.remote.unavailable")} />}
    </HubColumn>
  );
}
