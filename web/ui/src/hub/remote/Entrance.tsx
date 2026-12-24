/** The way a phone takes to this computer: Tailscale, a temporary Cloudflare address, or an address of one's own. */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { hubTokens } from "../../desktop/tokens/hub";
import { t } from "../../i18n";
import { HubButton, Spinner } from "../components/buttons";
import { HubSettingsCard, HubSettingsRow, HubSettingsRowContent } from "../components/cards";
import { HubTextField } from "../components/fields";
import { HubMenuPicker } from "../components/menus";
import { HubInlineStatus, type StatusTone } from "../components/states";
import { urlField } from "./model";
import type { RemoteActions, RemoteData, RemoteSettings } from "./types";

/** The picker's frame without the bezel its settings-page twin leaves room for. */
const MENU = hubTokens.remoteLayout.menuWidth + hubTokens.settingsLayout.nativeMenuBezelOutset * 2;

/** A line that belongs to the row above it, with a line of its own over it. */
export const RowMessage = ({ tone, text }: { tone: StatusTone; text: string }): JSX.Element => <HubSettingsRowContent><HubInlineStatus tone={tone} message={text} /></HubSettingsRowContent>;
export const Address = ({ url }: { url: string }): JSX.Element => <span class="hr-address hb-selectable" title={url}>{url}</span>;

function TailscaleRows({ state, actions }: { state: RemoteData["tailscale"]; actions: RemoteActions["tailscale"] }): JSX.Element {
  const name = t("settings.remote.tailscale.name");
  const recheck = <HubButton title={t("settings.remote.tailscale.recheck")} role="secondary" icon="arrow.clockwise" onPress={actions.recheck} />;
  return (
    <>
      {state.setup === "connected" && (
        <>
          <HubSettingsRow title={name} detail={t("settings.remote.tailscale.name.detail")}>{state.name ? <Address url={`https://${state.name}`} /> : recheck}</HubSettingsRow>
          <HubSettingsRow title={t("settings.remote.tailscale.serve")} detail={state.isServing ? t("settings.remote.tailscale.serving") : t("settings.remote.tailscale.notServing")}>
            <HubButton title={state.isServing ? t("settings.remote.tailscale.serve.off") : t("settings.remote.tailscale.serve.on")} role="secondary" isBusy={state.isBusy} onPress={() => actions.serve(!state.isServing)} />
          </HubSettingsRow>
        </>
      )}
      {state.setup === "notConnected" && <HubSettingsRow title={name} detail={state.canOpenApp ? t("settings.remote.tailscale.notConnected.detail") : t("settings.remote.tailscale.notConnected.cli.detail")}>{recheck}{state.canOpenApp && <HubButton title={t("settings.remote.tailscale.openApp")} onPress={actions.openApp} />}</HubSettingsRow>}
      {state.setup === "notInstalled" && <HubSettingsRow title={name} detail={t("settings.remote.tailscale.notInstalled.detail")}>{recheck}<HubButton title={t("settings.remote.tailscale.install")} icon="arrow.up.right.square" onPress={actions.openDownload} /></HubSettingsRow>}
      {state.error !== undefined && <RowMessage tone="error" text={state.error} />}
    </>
  );
}

function QuickTunnelRows({ tunnel, isOn, actions }: { tunnel: RemoteData["quickTunnel"]; isOn: boolean; actions: RemoteActions["quickTunnel"] }): JSX.Element {
  const title = t("settings.remote.cloudflare.quick.address");
  const { state, strangerStatus, isRechecking } = tunnel;
  const again = (titleKey: string): JSX.Element => <HubButton title={t(titleKey)} role="secondary" icon="arrow.clockwise" onPress={actions.restart} />;
  const row = (): JSX.Element => {
    switch (state.kind) {
      case "notInstalled": return <HubSettingsRow title={title} detail={t("settings.remote.cloudflare.quick.notInstalled")}>{again("settings.remote.tailscale.recheck")}</HubSettingsRow>;
      case "starting": return <HubSettingsRow title={title} detail={t("settings.remote.cloudflare.quick.starting")}><Spinner size={16} label={t("settings.remote.cloudflare.quick.starting")} /></HubSettingsRow>;
      case "stopped": return <HubSettingsRow title={title} detail={isOn ? t("settings.remote.cloudflare.quick.starting") : t("settings.remote.cloudflare.quick.off")} />;
      case "failed": return <><HubSettingsRow title={title} detail={t("settings.remote.cloudflare.quick.failed")}>{again("settings.remote.status.retry")}</HubSettingsRow><RowMessage tone="error" text={state.reason} /></>;
      case "running":
        if (strangerStatus === undefined) return <HubSettingsRow title={title} detail={t("settings.remote.cloudflare.quick.address.detail")}><Address url={state.url} /></HubSettingsRow>;
        // Not the address itself: a phone given it would only see an error page.
        return (
          <>
            <HubSettingsRow title={title} detail={t("settings.remote.cloudflare.quick.unreachable")}>
              <HubButton title={isRechecking ? t("settings.remote.cloudflare.quick.checking") : t("settings.remote.tailscale.recheck")} role="secondary" icon="arrow.clockwise" isEnabled={!isRechecking} onPress={actions.recheck} />
              <HubButton title={t("settings.remote.cloudflare.quick.newAddress")} role="secondary" isEnabled={!isRechecking} onPress={actions.restart} />
            </HubSettingsRow>
            <RowMessage tone="warning" text={t("settings.remote.cloudflare.quick.unreachable.answer", String(strangerStatus))} />
          </>
        );
    }
  };
  return <>{row()}{tunnel.addressChanged && <HubSettingsRowContent><HubInlineStatus tone="warning" message={t("settings.remote.cloudflare.quick.changed")} action={{ title: t("common.close"), onPress: actions.dismissChange }} /></HubSettingsRowContent>}</>;
}

function OwnAddressRow({ saved, onSave }: { saved: string; onSave: (url: string) => void }): JSX.Element {
  const [draft, setDraft] = useState(saved);
  // "Saved" follows only a save made here; an address that was there before says nothing.
  const [justSaved, setJustSaved] = useState<string>();
  const field = urlField(draft, saved);
  const commit = (): void => {
    // An address that cannot be used stays in the field to be corrected.
    if (field.next === undefined) return;
    setDraft(field.next);
    if (field.next === saved) return;
    onSave(field.next);
    setJustSaved(field.next);
  };
  return (
    <>
      <HubSettingsRow title={t("settings.remote.cloudflare.url")} detail={t("settings.remote.cloudflare.url.detail")} hasField>
        <HubTextField label={t("settings.remote.cloudflare.url")} placeholder={t("settings.remote.cloudflare.url.placeholder")} value={draft} isInvalid={field.isInvalid} onInput={setDraft} onSubmit={commit} onFocusChange={(focused) => { if (!focused) commit(); }} />
        {field.isUnsaved && <HubButton title={t("settings.remote.cloudflare.url.save")} isEnabled={!field.isInvalid} onPress={commit} />}
      </HubSettingsRow>
      {field.isInvalid ? <RowMessage tone="error" text={t("settings.remote.cloudflare.url.invalid")} /> : saved !== "" && !field.isUnsaved && justSaved === saved && <RowMessage tone="success" text={t("settings.remote.cloudflare.url.saved")} />}
    </>
  );
}

export function EntranceCard({ settings, data, actions, onChange }: { settings: RemoteSettings; data: RemoteData; actions: RemoteActions; onChange: (field: string, value: string | boolean) => void }): JSX.Element {
  const { entrance, cloudflareMode: mode } = settings;
  return (
    <HubSettingsCard>
      {/* Off comes first: another device is the choice, this computer is the default. */}
      <HubSettingsRow title={t("settings.remote.entrance")} detail={t("settings.remote.entrance.detail")}><HubMenuPicker label={t("settings.remote.entrance")} width={MENU} value={entrance} options={[{ value: "localOnly", title: t("settings.remote.entrance.localOnly") }, { value: "tailscale", title: t("settings.remote.entrance.tailscale") }, { value: "cloudflare", title: t("settings.remote.entrance.cloudflare") }]} onChange={(value) => onChange("entrance", value)} /></HubSettingsRow>
      {entrance === "tailscale" && <TailscaleRows state={data.tailscale} actions={actions.tailscale} />}
      {entrance === "cloudflare" && <HubSettingsRow title={t("settings.remote.cloudflare.mode")} detail={mode === "quick" ? t("settings.remote.cloudflare.mode.quick.detail") : t("settings.remote.cloudflare.mode.custom.detail")}><HubMenuPicker label={t("settings.remote.cloudflare.mode")} width={MENU} value={mode} options={[{ value: "quick", title: t("settings.remote.cloudflare.mode.quick") }, { value: "custom", title: t("settings.remote.cloudflare.mode.custom") }]} onChange={(value) => onChange("cloudflareMode", value)} /></HubSettingsRow>}
      {entrance === "cloudflare" && mode === "quick" && <QuickTunnelRows tunnel={data.quickTunnel} isOn={settings.enabled} actions={actions.quickTunnel} />}
      {entrance === "cloudflare" && mode === "custom" && <OwnAddressRow saved={settings.cloudflareURL} onSave={(url) => onChange("cloudflareURL", url)} />}
    </HubSettingsCard>
  );
}
