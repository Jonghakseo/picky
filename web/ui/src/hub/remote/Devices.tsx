/** Paired devices, and the card on top of the page while remote access is locked. */
import type { JSX } from "preact";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { HubButton } from "../components/buttons";
import { HubCaption } from "../components/cards";
import { classes, useHub } from "../components/environment";
import { confirm } from "../components/modal";
import { HubInlineStatus } from "../components/states";
import { daysToRevocation, deviceMeta, lockBody, lockDetail } from "./model";
import type { RemoteActions, RemoteData, RemoteDevice } from "./types";

export function DeviceRow({ device, onRevoke }: { device: RemoteDevice; onRevoke: (id: string) => void }): JSX.Element {
  const { modals } = useHub();
  const now = Date.now();
  const days = daysToRevocation(device, now);
  const meta = deviceMeta(device, now);
  const ending = days === undefined ? undefined : t("settings.remote.devices.autoRevoke", days);
  const ask = (): void => void confirm(modals, { title: t("settings.remote.devices.revoke.title", device.name), message: t("settings.remote.devices.revoke.message"), confirmTitle: t("settings.remote.devices.revoke.confirm"), onConfirm: () => onRevoke(device.id) });
  return (
    <div class="hb-device" role="group" aria-label={[device.name, meta, ending].filter(Boolean).join(", ")}>
      <span class="hr-device-icon"><Icon name={device.isLocal ? "laptopcomputer" : "iphone"} size={18} /></span>
      <div class="hr-device-text">
        <div class="hr-device-name"><i data-online={device.isOnline || undefined} /><span class="hb-cut" title={device.name}>{device.name}</span></div>
        <HubCaption text={meta} />
        {ending && <HubCaption text={ending} tone="warning" />}
      </div>
      <HubButton title={t("settings.remote.devices.revoke")} role="danger" onPress={ask} />
    </div>
  );
}

export function LockCard({ data, telegramOn, actions }: { data: RemoteData; telegramOn: boolean; actions: RemoteActions }): JSX.Element | null {
  const { lock, devices, releaseUnsaved, isReleasing, isHubConnected } = data;
  // Lifted, but not written down: a restart would lock it again.
  if (!lock?.isLocked) return releaseUnsaved ? <HubInlineStatus tone="warning" message={t("settings.remote.lock.releaseUnsaved")} /> : null;
  return (
    <section class="hb-card hr-lock" aria-labelledby="hub-remote-lock">
      <div class={classes("hr-lock-top", devices.length > 0 && "hr-lock-lined")}>
        <Icon name="lock.fill" size={18} class="hb-tone-warning" />
        <div>
          <h3 id="hub-remote-lock">{t("settings.remote.lock.title")}</h3>
          <HubCaption text={lockDetail(lock, Date.now())} />
          <p class="hr-lock-body">{lockBody(telegramOn, devices.length > 0)}</p>
          {lock.isUnsaved && <HubInlineStatus tone="warning" message={t("settings.remote.lock.unsaved")} />}
        </div>
        <HubButton title={t("settings.remote.lock.release")} icon="lock.open" isBusy={isReleasing} isEnabled={isHubConnected} onPress={actions.releaseLock} />
      </div>
      {devices.map((device) => <DeviceRow key={device.id} device={device} onRevoke={actions.revokeDevice} />)}
    </section>
  );
}
