/**
 * "Connect a device" (`PickyHubRemotePairingSheet`): the code and its QR code, then in the same place the device that asks. Connect
 * is never the default: a Return pressed by habit lets nobody in.
 */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { hubTokens } from "../../desktop/tokens/hub";
import { t } from "../../i18n";
import { HubButton } from "../components/buttons";
import { HubCaption } from "../components/cards";
import { HubDialogBody, HubModalHeader } from "../components/modal";
import { HubInlineStatus, HubLoadingRow } from "../components/states";
import { countdown, formattedCode, pairingAddress, pairingEndText, pairingPayload, requestOrigin, trustHint, waitingText } from "./model";
import { qrCode, qrPath } from "./qr";
import type { ApprovalRequest, PairingSession, RemoteActions, RemoteData, RemoteSettings } from "./types";

/** Sharp cells on white, with a border of one cell as on the Mac. */
export function QrImage({ text, label }: { text: string; label: string }): JSX.Element | null {
  const code = qrCode(text);
  if (!code) return null;
  const { qrSide } = hubTokens.remoteLayout;
  return <svg class="hr-qr" role="img" aria-label={label} width={qrSide} height={qrSide} viewBox={`-1 -1 ${code.length + 2} ${code.length + 2}`} shape-rendering="crispEdges"><path d={qrPath(code)} /></svg>;
}

/** How long a code still works, each second. */
export function Countdown({ until }: { until: number }): JSX.Element {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return <p class="hr-countdown"><span>{t("settings.remote.pair.expiresIn")}</span><time>{countdown(until, now)}</time></p>;
}

function Waiting({ session, settings, data, onClose }: { session: PairingSession; settings: RemoteSettings; data: RemoteData; onClose: () => void }): JSX.Element {
  const payload = pairingPayload(session, settings, data);
  const isUnreachable = settings.entrance === "cloudflare" && settings.cloudflareMode === "quick" && data.quickTunnel.strangerStatus !== undefined;
  const steps = [t("settings.remote.pair.step1", pairingAddress(settings, data)), t("settings.remote.pair.step2"), t("settings.remote.pair.step3")];
  return (
    <>
      {/* The code still works, but the address stopped leading here while the sheet was open. */}
      {isUnreachable ? <HubInlineStatus tone="warning" message={t("settings.remote.pair.unreachable")} /> : (
        <>
          <div class="hr-code">
            {payload ? <QrImage text={payload} label={t("settings.remote.pair.qr.accessibility")} /> : <div class="hr-no-qr"><HubInlineStatus tone="warning" message={t("settings.remote.pair.qrUnavailable")} /></div>}
            <div><span class="hr-code-label">{t("settings.remote.pair.code")}</span><strong class="hb-selectable">{formattedCode(session.code)}</strong><Countdown until={session.expiresAt} /></div>
          </div>
          <ol class="hr-steps">{steps.map((step) => <li key={step} class="hb-selectable">{step}</li>)}</ol>
          <HubInlineStatus tone="neutral" message={waitingText(settings)} />
        </>
      )}
      <footer class="hr-sheet-buttons"><HubButton title={t("settings.remote.pair.cancel")} role="secondary" onPress={onClose} /></footer>
    </>
  );
}

function Approval({ request, hint, onDecide }: { request: ApprovalRequest; hint: string | undefined; onDecide: (connects: boolean) => void }): JSX.Element {
  return (
    <>
      {/* Whoever asks may be the one this question is there for: said before the details. */}
      {request.isContested && <HubInlineStatus tone="warning" message={t("settings.remote.pair.approval.contested")} />}
      <div role="alert"><h3 class="hr-question">{t("settings.remote.pair.approval.title")}</h3></div>
      <div class="hb-card hr-request">
        <div><strong title={request.deviceName}>{request.deviceName}</strong><span class="hb-cut" title={request.browser}>{request.browser}</span><span class="hb-cut">{requestOrigin(request.ingress, request.ip)}</span></div>
        <div class="hr-number"><span>{t("settings.remote.pair.approval.number")}</span><strong>{request.confirmCode}</strong></div>
      </div>
      <p class="hr-compare">{t("settings.remote.pair.approval.compare")}</p>
      {hint && <HubCaption text={hint} tone="tertiary" />}
      <footer class="hr-sheet-buttons"><HubButton title={t("settings.remote.pair.approval.decline")} role="secondary" onPress={() => onDecide(false)} /><HubButton title={t("settings.remote.pair.approval.connect")} onPress={() => onDecide(true)} /></footer>
    </>
  );
}

/** `current` is read on every drawing: the sheet stays while the gateway moves it on. */
export function PairingSheet({ current, actions, onClose }: { current: () => { data: RemoteData; settings: RemoteSettings }; actions: RemoteActions["pairing"]; onClose: () => void }): JSX.Element {
  const { data, settings } = current();
  const { pairing, pairingNotice } = data;
  // Why a new code stands here in a request's place.
  const notice = pairingNotice && <HubInlineStatus tone={pairingNotice === "rejected" ? "neutral" : "warning"} message={pairingEndText(pairingNotice)} />;
  const body = (): JSX.Element => {
    switch (pairing.kind) {
      case "idle": return <>{notice}<HubLoadingRow message={t("settings.remote.pair.creating")} /></>;
      case "waiting": return <>{notice}<Waiting session={pairing.session} settings={settings} data={data} onClose={onClose} /></>;
      case "approval": return <Approval request={pairing.request} hint={trustHint(pairing.request.ingress, settings)} onDecide={(connects) => actions.decide(pairing.request.requestId, connects)} />;
      case "connecting": return <><HubLoadingRow message={t("settings.remote.pair.approval.connecting")} /><HubCaption text={t("settings.remote.pair.approval.connectingHint")} tone="tertiary" /></>;
      case "ended": {
        if (pairing.reason === "paired") return <><HubInlineStatus tone="success" message={pairing.deviceName === undefined ? pairingEndText("paired") : t("settings.remote.pair.paired", pairing.deviceName)} /><footer class="hr-sheet-buttons"><HubButton title={t("common.close")} onPress={onClose} /></footer></>;
        return <><HubInlineStatus tone="warning" message={pairingEndText(pairing.reason)} /><footer class="hr-sheet-buttons"><HubButton title={t("common.close")} role="secondary" onPress={onClose} /><HubButton title={t("settings.remote.pair.retry")} onPress={actions.start} /></footer></>;
      }
    }
  };
  return <HubDialogBody><HubModalHeader title={t("settings.remote.pair.title")} onClose={onClose} />{body()}</HubDialogBody>;
}
