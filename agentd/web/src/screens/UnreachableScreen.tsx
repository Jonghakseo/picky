/**
 * A phone never paired here whose launch got no answer from the gateway (app/launch-pairing.ts). A room list would only
 * say "reconnecting" with no way to pair, so this says what to check on each side and asks again, by itself on the
 * reconnect schedule and at once on "Retry now". Once the gateway answers, the pairing screen (or the Home Screen guide)
 * follows. Part of the first load: on this screen the gateway that serves the other chunks is out of reach.
 * With no network on the phone (`navigator.onLine` false) it says so instead, as the connection banner does: the Mac and
 * the phone's settings are not the cause then, and the check goes again once the network is back (main.tsx).
 */
import type { JSX } from "preact";
import { t } from "../app/i18n";
import type { PlatformFacts } from "../app/platform";
import { PickyMark, Spinner } from "../ui/icons";

/** What the phone can check, in order: the Mac, Tailscale on this phone, then Safari's private relay. */
export function unreachableChecks(platform: Pick<PlatformFacts, "tailnet" | "iosSafari">): string[] {
  const checks = ["remote.unreachable.check.mac"];
  if (platform.tailnet) checks.push("remote.unreachable.check.tailscale");
  if (platform.tailnet && platform.iosSafari) checks.push("remote.connection.unreachable.privateRelay");
  return checks;
}

export function UnreachableScreen({
  platform,
  deviceOnline,
  checking,
  onRetry,
}: {
  platform: PlatformFacts;
  deviceOnline: boolean;
  checking: boolean;
  onRetry: () => void;
}): JSX.Element {
  return (
    <div class="app-shell">
      <div class="app-topbar app-side-inset" />
      <div class="app-scroll app-side-inset">
        <div class="page" role="status">
          <span class="page-brand">
            <PickyMark class="avatar-glyph" />
          </span>
          <h1 class="page-title">{t(deviceOnline ? "remote.connection.unreachable" : "remote.connection.deviceOffline")}</h1>
          <p class="page-body">{t(deviceOnline ? "remote.unreachable.body" : "remote.connection.deviceOffline.body")}</p>
          {deviceOnline && <UnreachableChecks platform={platform} checking={checking} onRetry={onRetry} />}
        </div>
      </div>
    </div>
  );
}

function UnreachableChecks({ platform, checking, onRetry }: { platform: PlatformFacts; checking: boolean; onRetry: () => void }): JSX.Element {
  return (
    <>
      <div class="steps">
        {unreachableChecks(platform).map((key, index) => (
          <div class="step" key={key}>
            <span class="step-index">{index + 1}</span>
            <span class="step-text">{t(key)}</span>
          </div>
        ))}
      </div>

      <button class="primary-button" type="button" disabled={checking} aria-busy={checking} onClick={onRetry}>
        {checking && <Spinner />}
        {t("remote.connection.retry")}
      </button>
      <p class="page-hint">{t("remote.unreachable.auto")}</p>
    </>
  );
}
