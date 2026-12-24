/**
 * What the room says about an automatic runtime restart.
 *
 * Source: Picky/HUD/Conversation/PickyRuntimeRecoveryBanner.swift. Restarting and restarted only inform; the one action is
 * duplicating a Pickle whose runtime could not be restarted.
 */
import { useState } from "preact/hooks";
import type { JSX } from "preact";

import type { RecoveryBanner } from "@ui/room/policy/runtime-recovery";
import { InfoCircleFill, Warning, Xmark } from "./icons";
import { t } from "@ui/room/i18n";

export interface RuntimeRecoveryBannerProps {
  banner: RecoveryBanner;
  onDismiss: () => void;
  /** Resolves when the duplicate request has been answered; the banner shows busy until then. */
  onDuplicate: () => Promise<void>;
}

export function RuntimeRecoveryBanner({ banner, onDismiss, onDuplicate }: RuntimeRecoveryBannerProps): JSX.Element {
  const [busy, setBusy] = useState(false);
  async function duplicate(): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      await onDuplicate();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div class={`recovery-banner is-${banner.tone}`} role={banner.tone === "warning" ? "alert" : "status"}>
      <span class="recovery-icon" aria-hidden="true">
        {banner.tone === "progress" ? <span class="recovery-spinner" /> : banner.tone === "warning" ? <Warning size={13} /> : <InfoCircleFill size={13} />}
      </span>
      <span class="recovery-text">
        <span class="recovery-title">{t(banner.titleKey)}</span>
        {banner.detailKey ? <span class="recovery-detail">{t(banner.detailKey)}</span> : null}
        {banner.offersDuplicate ? (
          <button class="q-btn is-primary recovery-action" type="button" disabled={busy} aria-busy={busy} onClick={() => void duplicate()}>
            {t("hud.runtimeRecovery.duplicate")}
          </button>
        ) : null}
      </span>
      {banner.dismissible ? (
        <button class="recovery-dismiss" type="button" onClick={onDismiss}>
          <Xmark size={9} />
          <span class="sr-only">{t("common.dismiss")}</span>
        </button>
      ) : null}
    </div>
  );
}
