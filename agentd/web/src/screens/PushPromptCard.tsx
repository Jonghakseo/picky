/**
 * Above the room list until notifications are on or the user chose "Not now"
 * (app/push-prompt.ts). "Turn on" is the settings switch's own path
 * (`turnOnPush`); on iOS in Safari it leads to the Home Screen guide instead.
 */
import { useSignal } from "@preact/signals";
import { useEffect } from "preact/hooks";
import type { JSX } from "preact";
import { t } from "../app/i18n";
import type { PlatformFacts } from "../app/platform";
import { readPushEnvironment, refreshPushSubscribed, turnOnPush } from "../app/push";
import { pushBlockedKey } from "../app/push-policy";
import { pushPrompt, readPushPromptDismissed, rememberPushPromptDismissed } from "../app/push-prompt";
import type { AppStore } from "../app/store";
import { BellIcon, Spinner } from "../ui/icons";

export function PushPromptCard({
  store,
  platform,
  onShowInstallGuide,
}: {
  store: AppStore;
  platform: PlatformFacts;
  onShowInstallGuide: () => void;
}): JSX.Element | null {
  const subscribed = store.pushSubscribed;
  // Set here by "Later"; read from storage on every draw too, because turning notifications on in
  // settings spends the offer while this card stays mounted beside it in the wide layout.
  const dismissed = useSignal(false);
  const busy = useSignal(false);
  const message = useSignal<string | undefined>(undefined);

  useEffect(() => {
    refreshPushSubscribed(store.pushSubscribed);
  }, []);

  const prompt = pushPrompt({
    environment: readPushEnvironment(platform, store.vapidPublicKey.value),
    subscribed: subscribed.value,
    dismissed: dismissed.value || readPushPromptDismissed(globalThis.localStorage),
  });
  if (prompt === "hidden") return null;

  async function turnOn(): Promise<void> {
    if (busy.value) return;
    busy.value = true;
    message.value = undefined;
    const result = await turnOnPush(store.transport, store.vapidPublicKey.value, platform.ios);
    subscribed.value = result.enabled;
    if (result.messageKey) message.value = t(result.messageKey);
    busy.value = false;
  }

  function later(): void {
    rememberPushPromptDismissed(globalThis.localStorage);
    dismissed.value = true;
  }

  return (
    <section class="push-prompt" aria-labelledby="push-prompt-title">
      <span class="push-prompt-icon" aria-hidden="true">
        <BellIcon size={16} />
      </span>
      <div class="push-prompt-text">
        <h2 class="push-prompt-title" id="push-prompt-title">
          {t("remote.pushPrompt.title")}
        </h2>
        <p class="push-prompt-body">{t(prompt === "install" ? pushBlockedKey("iosNeedsHomeScreen") : "remote.pushPrompt.body")}</p>
        {message.value && (
          <p class="push-prompt-body" role="status">
            {message.value}
          </p>
        )}
        <div class="push-prompt-actions">
          {prompt === "install" ? (
            <button class="primary-button" type="button" onClick={onShowInstallGuide}>
              {t("remote.pushPrompt.install.action")}
            </button>
          ) : (
            <button
              class="primary-button"
              type="button"
              disabled={busy.value}
              // The spinner is hidden from assistive tech; the name stays while it turns.
              aria-label={t("remote.pushPrompt.turnOn")}
              onClick={() => void turnOn()}
            >
              {busy.value ? <Spinner /> : t("remote.pushPrompt.turnOn")}
            </button>
          )}
          <button class="secondary-button" type="button" onClick={later}>
            {t("common.later")}
          </button>
        </div>
      </div>
    </section>
  );
}
