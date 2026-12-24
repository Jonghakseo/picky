/**
 * What every phone and browser shows while remote access is locked (docs/remote-pwa-plan.md decision 26). It says only
 * that it is locked and where it is turned back on: who locked it and when stay on the Mac, since a locked device is not
 * trusted. Nothing else is drawn, saved conversations included; they and the drafts stay on the device for when the Mac
 * turns it back on, which the app notices on its own (main.tsx asks the gateway again on the reconnect schedule).
 */
import type { JSX } from "preact";
import { t } from "../app/i18n";
import "./remote-lock-strings";

/** SF Symbols `lock`, drawn here rather than in ui/icons.tsx so the first load does not carry it. */
function LockIcon(): JSX.Element {
  return (
    <svg width="24" height="24" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="3.5" y="7" width="9" height="7" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}

/** `notSaved`: this phone locked it and the Mac could not write it down, so a restart there could lift it. */
export function RemoteLockedScreen({ notSaved }: { notSaved: boolean }): JSX.Element {
  return (
    <div class="app-shell">
      <div class="app-scroll app-side-inset">
        <div class="preview-unsupported remote-locked" role="status">
          <LockIcon />
          <h1 class="preview-unsupported-title">{t("remoteLock.screen.title")}</h1>
          <p class="preview-unsupported-body">{t("remoteLock.screen.body")}</p>
          {notSaved && <p class="preview-unsupported-body">{t("remoteLock.screen.notSaved")}</p>}
        </div>
      </div>
    </div>
  );
}
