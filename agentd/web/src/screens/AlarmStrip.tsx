/**
 * The alarms ringing on the Mac, on top of the room list: the Mac alarm card's line and buttons
 * (Picky/HUD/Toast/PickyHUDAlarmPanel.swift), so a phone that was told an alarm rang can stop it there.
 *
 * Both buttons change the Host's alarm list (`alarm.dismiss`, `alarm.snooze`); the Mac stops ringing when its list does. Nothing
 * here reaches the Mac's screen.
 */
import { useSignal } from "@preact/signals";
import type { JSX } from "preact";
import type { RemoteAlarm } from "../../../src/remote/protocol";
import { t } from "../app/i18n";
import type { AppStore } from "../app/store";
import { BellIcon } from "../ui/icons";

export function AlarmStrip({ store }: { store: AppStore }): JSX.Element | null {
  const alarms = store.alarms.value;
  if (alarms.length === 0) return null;
  // Commands go through the gateway to the Host: with either link down they could not.
  const disabled = store.connection.value !== "open" || !store.mac.value.connected;
  return (
    <div class="alarm-strip">
      {alarms.map((alarm) => <AlarmRow key={`${alarm.id}@${alarm.firedAt}`} alarm={alarm} store={store} disabled={disabled} />)}
    </div>
  );
}

function AlarmRow({ alarm, store, disabled }: { alarm: RemoteAlarm; store: AppStore; disabled: boolean }): JSX.Element {
  const busy = useSignal(false);
  const failed = useSignal(false);

  async function act(type: "alarm.dismiss" | "alarm.snooze"): Promise<void> {
    busy.value = true;
    failed.value = false;
    const result = await store.command({ type, alarmId: alarm.id });
    busy.value = false;
    // A success needs nothing here: the Host's new list takes the row away.
    failed.value = !result.ok;
  }

  const titleId = `alarm-${alarm.id}`;
  return (
    <section class="alarm-row" aria-labelledby={titleId} role="status">
      <span class="alarm-row-icon" aria-hidden="true">
        <BellIcon size={16} />
      </span>
      <div class="alarm-row-text">
        <h2 class="alarm-row-title" id={titleId}>
          {alarm.label ?? t("alarm.card.accessibility")}
        </h2>
        <p class="alarm-row-message">{alarm.message}</p>
        {failed.value && <p class="alarm-row-message is-error" role="alert">{t("remote.alarm.actionFailed")}</p>}
        <div class="alarm-row-actions">
          <button class="secondary-button" type="button" title={t("alarm.card.snooze.help")} disabled={disabled || busy.value} onClick={() => void act("alarm.snooze")}>
            {t("alarm.card.snooze")}
          </button>
          <button class="primary-button" type="button" disabled={disabled || busy.value} onClick={() => void act("alarm.dismiss")}>
            {t("alarm.card.dismiss")}
          </button>
        </div>
      </div>
    </section>
  );
}
