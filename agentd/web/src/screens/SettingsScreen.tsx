/**
 * Settings: this device, notifications, the Mac it is paired with, and
 * disconnecting. Everything else about remote access is decided on the Mac.
 */
import { useSignal } from "@preact/signals";
import { useEffect } from "preact/hooks";
import type { JSX } from "preact";
import { t } from "../app/i18n";
import { keyboardSheet, setSingleKeyShortcuts, singleKeyShortcuts } from "../app/keyboard-prefs";
import { goBack } from "../app/navigation";
import type { PlatformFacts } from "../app/platform";
import { disablePush, readPushAvailability, refreshPushSubscribed, turnOnPush } from "../app/push";
import { pushBlockedKey } from "../app/push-policy";
import type { AppStore } from "../app/store";
import { ConnectionChip } from "../ui/connection-chip";
import { BellIcon, ChevronLeftIcon, Spinner } from "../ui/icons";
import { DiagnosticsSection } from "./DiagnosticsSection";
import "./remote-lock-strings";
import "./push-kinds-strings";

export function SettingsScreen({
  store,
  platform,
  buildId,
  wide = false,
}: {
  store: AppStore;
  platform: PlatformFacts;
  buildId: string;
  /** Right pane of the wide layout: the list is beside it, so there is nothing to go back to. */
  wide?: boolean;
}): JSX.Element {
  const subscribed = store.pushSubscribed;
  const busy = useSignal(false);
  const message = useSignal<string | undefined>(undefined);
  const confirming = useSignal(false);
  const confirmingLock = useSignal(false);
  const locking = useSignal(false);
  const lockMessage = useSignal<string | undefined>(undefined);
  /** Pickle pushes also while someone uses the Mac; undefined until the gateway answered. */
  const whileMacInUse = useSignal<boolean | undefined>(undefined);
  /** Inbox and alarm pushes for this device; undefined until the gateway answered, and from an older gateway, which has none. */
  const kinds = useSignal<{ inbox: boolean; alarms: boolean } | undefined>(undefined);

  useEffect(() => {
    refreshPushSubscribed(store.pushSubscribed);
    void store.transport.pushPreferences().then(
      (preferences) => {
        whileMacInUse.value = preferences.whileMacInUse;
        if (preferences.inbox !== undefined && preferences.alarms !== undefined) kinds.value = { inbox: preferences.inbox, alarms: preferences.alarms };
      },
      () => {
        // Offline or an older gateway: the row stays hidden rather than showing a guess.
      },
    );
  }, []);

  const availability = readPushAvailability(platform, store.vapidPublicKey.value);
  const mac = store.mac.value;

  async function toggleNotifications(): Promise<void> {
    if (busy.value || !availability.available) return;
    busy.value = true;
    message.value = undefined;
    if (subscribed.value) {
      await disablePush(store.transport);
      subscribed.value = false;
    } else {
      const result = await turnOnPush(store.transport, store.vapidPublicKey.value, platform.ios);
      subscribed.value = result.enabled;
      if (result.messageKey) message.value = t(result.messageKey);
    }
    busy.value = false;
  }

  async function toggleWhileMacInUse(): Promise<void> {
    if (busy.value || whileMacInUse.value === undefined) return;
    busy.value = true;
    message.value = undefined;
    try {
      const saved = await store.transport.setPushPreferences({ whileMacInUse: !whileMacInUse.value });
      whileMacInUse.value = saved.whileMacInUse;
    } catch {
      message.value = t("remote.settings.notifications.failed");
    }
    busy.value = false;
  }

  /** This device's inbox or alarm pushes off or on; the gateway keeps the other kind as it was. */
  async function toggleKind(kind: "inbox" | "alarms"): Promise<void> {
    const current = kinds.value;
    if (busy.value || current === undefined || whileMacInUse.value === undefined) return;
    busy.value = true;
    message.value = undefined;
    try {
      const saved = await store.transport.setPushPreferences({ whileMacInUse: whileMacInUse.value, [kind]: !current[kind] });
      kinds.value = { inbox: saved.inbox ?? current.inbox, alarms: saved.alarms ?? current.alarms };
    } catch {
      message.value = t("remote.settings.notifications.failed");
    }
    busy.value = false;
  }

  async function sendTest(): Promise<void> {
    if (busy.value) return;
    busy.value = true;
    message.value = undefined;
    try {
      await store.transport.pushTest();
      message.value = t("remote.settings.notifications.testSent");
    } catch {
      message.value = t("remote.settings.notifications.failed");
    }
    busy.value = false;
  }

  async function unpair(): Promise<void> {
    const drafts = store.drafts;
    await store.transport.unpair();
    // The socket's revoke can arrive first and the user may already have paired again.
    if (store.drafts !== drafts) return;
    store.stop();
    store.markRevoked();
    confirming.value = false;
  }

  /** One confirmation, then every device (this one too) is locked out; `unavailable` while the Mac's app could not turn it back on. */
  async function lockRemote(): Promise<void> {
    if (locking.value) return;
    locking.value = true;
    lockMessage.value = undefined;
    const result = await store.transport.lockRemote();
    locking.value = false;
    confirmingLock.value = false;
    if (result === "locked" || result === "lockedUnsaved") store.markRemoteLocked(result === "lockedUnsaved");
    else lockMessage.value = t(result === "unavailable" ? "remoteLock.unavailable" : "remoteLock.failed");
  }

  return (
    <div class="app-shell">
      <div class="app-topbar bordered app-side-inset">
        {wide ? null : (
          <button class="icon-button" type="button" aria-label={t("remote.room.back")} onClick={() => goBack()}>
            <ChevronLeftIcon size={17} />
          </button>
        )}
        <h1 class="app-topbar-title">{t("remote.settings.title")}</h1>
        <ConnectionChip notice={store.connectionNotice.value} />
      </div>

      <div class="app-scroll app-side-inset">
        <div class="settings-section">
          <div class="settings-section-title">{t("remote.settings.device.section")}</div>
          <div class="settings-row">
            <span class="settings-label">{t("remote.settings.device.name")}</span>
            <span class="settings-value">{store.device.value?.name ?? platform.deviceName}</span>
          </div>
          <div class="settings-row">
            <span class="settings-label">{t("remote.settings.version")}</span>
            <span class="settings-value monospaced">{buildId}</span>
          </div>
        </div>

        <div class="settings-section">
          <div class="settings-section-title">{t("remote.settings.notifications.section")}</div>
          {availability.available ? (
            <>
              <button class="settings-row" type="button" onClick={() => void toggleNotifications()}>
                <span class="settings-label">{t("remote.settings.notifications.label")}</span>
                {busy.value ? <Spinner /> : <span class="settings-action">{t(subscribed.value ? "remote.settings.notifications.turnOff" : "remote.settings.notifications.turnOn")}</span>}
              </button>
              {subscribed.value && (
                <button class="settings-row" type="button" onClick={() => void sendTest()}>
                  <span class="settings-label">{t("remote.settings.notifications.test")}</span>
                  <span class="settings-action">
                    <BellIcon size={15} />
                  </span>
                </button>
              )}
              {subscribed.value && whileMacInUse.value !== undefined && (
                <>
                  <button class="settings-row" type="button" onClick={() => void toggleWhileMacInUse()}>
                    <span class="settings-label">{t("remote.settings.notifications.whileMacInUse")}</span>
                    <span class="settings-action">{t(whileMacInUse.value ? "remote.settings.notifications.turnOff" : "remote.settings.notifications.turnOn")}</span>
                  </button>
                  <div class="settings-note">{t("remote.settings.notifications.whileMacInUse.note")}</div>
                </>
              )}
              {subscribed.value && kinds.value !== undefined && (
                <>
                  <button class="settings-row push-kind-inbox" type="button" data-on={String(kinds.value.inbox)} onClick={() => void toggleKind("inbox")}>
                    <span class="settings-label">{t("pushKinds.inbox")}</span>
                    <span class="settings-action">{t(kinds.value.inbox ? "remote.settings.notifications.turnOff" : "remote.settings.notifications.turnOn")}</span>
                  </button>
                  <button class="settings-row push-kind-alarms" type="button" data-on={String(kinds.value.alarms)} onClick={() => void toggleKind("alarms")}>
                    <span class="settings-label">{t("pushKinds.alarms")}</span>
                    <span class="settings-action">{t(kinds.value.alarms ? "remote.settings.notifications.turnOff" : "remote.settings.notifications.turnOn")}</span>
                  </button>
                  <div class="settings-note">{t("pushKinds.note")}</div>
                </>
              )}
              {/* Chrome on Android judges notifications on the device and may hide one behind "Possible spam"; Picky cannot
                  turn that off, so the phone says how to show it. Other platforms have no such warning. */}
              {subscribed.value && platform.android && <div class="settings-note push-android-spam">{t("pushHelp.androidSpam")}</div>}
            </>
          ) : (
            <div class="settings-note">{t(pushBlockedKey(availability.reason, platform.ios))}</div>
          )}
          {message.value && <div class="settings-note">{message.value}</div>}
        </div>

        <div class="settings-section">
          <div class="settings-section-title">{t("remote.settings.mac.section")}</div>
          <div class="settings-row">
            <span class="settings-label">{t("remote.settings.mac.name")}</span>
            <span class="settings-value">{mac.name ?? t("remote.settings.mac.unknown")}</span>
          </div>
          <div class="settings-row">
            <span class="settings-label">{t("remote.settings.mac.connection")}</span>
            <span class={`settings-state ${mac.connected ? "is-completed" : "is-failed"}`}>{t(mac.connected ? "remote.settings.mac.connected" : "remote.settings.mac.disconnected")}</span>
          </div>
          {mac.connected && mac.app === false && (
            <>
              <div class="settings-row">
                <span class="settings-label">{t("remote.settings.mac.app")}</span>
                <span class="settings-value">{t("remote.settings.mac.app.closed")}</span>
              </div>
              <div class="settings-note">{t("remote.settings.mac.app.closed.note")}</div>
            </>
          )}
          {mac.appVersion && (
            <div class="settings-row">
              <span class="settings-label">{t("remote.settings.mac.version")}</span>
              <span class="settings-value monospaced">{mac.appVersion}</span>
            </div>
          )}
        </div>

        {/* A computer's keyboard: the shortcut list, and the single-key shortcuts that WCAG 2.1.4 asks to be able to turn off. */}
        {wide ? (
          <div class="settings-section">
            <div class="settings-section-title">{t("settings.section.shortcuts.title")}</div>
            <button class="settings-row" type="button" onClick={() => (keyboardSheet.value = "help")}>
              <span class="settings-label">{t("remote.shortcuts.help")}</span>
            </button>
            <button class="settings-row" type="button" aria-pressed={singleKeyShortcuts.value} onClick={() => setSingleKeyShortcuts(!singleKeyShortcuts.value)}>
              <span class="settings-label">{t("remote.settings.shortcuts.singleKey")}</span>
              <span class="settings-action">{t(singleKeyShortcuts.value ? "remote.settings.shortcuts.turnOff" : "remote.settings.shortcuts.turnOn")}</span>
            </button>
            <div class="settings-note">{t("remote.settings.shortcuts.singleKey.note")}</div>
          </div>
        ) : null}

        <DiagnosticsSection store={store} buildId={buildId} />

        {store.features.value.has("remoteLock") && (
          <div class="settings-section">
            <div class="settings-section-title">{t("remoteLock.section")}</div>
            <button class="settings-row" type="button" onClick={() => (confirmingLock.value = true)}>
              <span class="settings-label">{t("remoteLock.row")}</span>
              <span class="settings-action destructive">{t("remoteLock.action")}</span>
            </button>
            <div class="settings-note">{lockMessage.value ?? t("remoteLock.note")}</div>
          </div>
        )}

        <div class="settings-section">
          <button class="settings-row" type="button" onClick={() => (confirming.value = true)}>
            <span class="settings-label">{t("remote.settings.unpair")}</span>
            <span class="settings-action destructive">{t("remote.settings.unpair.action")}</span>
          </button>
          <div class="settings-note">{t("remote.settings.unpair.note")}</div>
        </div>
      </div>

      {confirmingLock.value && (
        <div class="sheet-scrim" onClick={() => (confirmingLock.value = false)}>
          <div class="sheet" role="alertdialog" aria-labelledby="remote-lock-title" onClick={(event) => event.stopPropagation()}>
            <div class="dialog">
              <span class="dialog-title" id="remote-lock-title">{t("remoteLock.confirm.title")}</span>
              <span class="dialog-body">{t("remoteLock.confirm.body")}</span>
              <div class="dialog-actions">
                <button class="secondary-button destructive" type="button" disabled={locking.value} onClick={() => void lockRemote()}>
                  {locking.value ? <Spinner /> : t("remoteLock.action")}
                </button>
                <button class="secondary-button" type="button" onClick={() => (confirmingLock.value = false)}>
                  {t("common.cancel")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {confirming.value && (
        <div class="sheet-scrim" onClick={() => (confirming.value = false)}>
          <div class="sheet" onClick={(event) => event.stopPropagation()}>
            <div class="dialog">
              <span class="dialog-title">{t("remote.settings.unpair.confirm.title")}</span>
              <span class="dialog-body">{t("remote.settings.unpair.confirm.body")}</span>
              <div class="dialog-actions">
                <button class="secondary-button destructive" type="button" onClick={() => void unpair()}>
                  {t("remote.settings.unpair.action")}
                </button>
                <button class="secondary-button" type="button" onClick={() => (confirming.value = false)}>
                  {t("common.cancel")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
