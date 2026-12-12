/**
 * "Connection diagnostics" in settings: folded by default; open, it shows this device's numbers and the gateway's
 * (`app/diagnostics.ts`) as the plain text "Copy" puts on the clipboard. Nothing is sent anywhere from here: the
 * gateway's half is asked over the socket this page already holds, and the text leaves the phone only when pasted.
 */
import { useSignal } from "@preact/signals";
import type { JSX } from "preact";
import { formatDiagnostics, phoneDiagnostics } from "../app/diagnostics";
import { t } from "../app/i18n";
import type { AppStore } from "../app/store";
import { useCopyFeedback } from "../room/copy";
import type { RemoteGatewayDiagnostics } from "../../../src/remote/protocol";

/** The gateway answers from memory; a socket that does not answer this fast is the thing being diagnosed. */
const GATEWAY_WAIT_MS = 5_000;

async function askGateway(store: AppStore): Promise<RemoteGatewayDiagnostics | "unavailable"> {
  if (!store.features.value.has("diagnostics") || store.connection.value !== "open") return "unavailable";
  const answer = await Promise.race([
    store.query({ type: "gateway.diagnostics" }),
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), GATEWAY_WAIT_MS)),
  ]);
  return answer?.ok ? (answer.data as RemoteGatewayDiagnostics) : "unavailable";
}

export function DiagnosticsSection({ store, buildId }: { store: AppStore; buildId: string }): JSX.Element {
  const open = useSignal(false);
  const text = useSignal<string | undefined>(undefined);
  const loading = useSignal(false);
  const { copied, copy } = useCopyFeedback();

  async function refresh(): Promise<void> {
    loading.value = true;
    const gateway = await askGateway(store);
    text.value = formatDiagnostics(phoneDiagnostics.report(), { buildId, at: new Date().toISOString(), gateway });
    loading.value = false;
  }

  function toggle(): void {
    open.value = !open.value;
    if (open.value) void refresh();
  }

  return (
    <div class="settings-section">
      <div class="settings-section-title">{t("remote.settings.diagnostics.section")}</div>
      <button class="settings-row" type="button" aria-expanded={open.value} aria-controls="settings-diagnostics" onClick={toggle}>
        <span class="settings-label">{t("remote.settings.diagnostics.label")}</span>
        <span class="settings-action">{t(open.value ? "remote.settings.diagnostics.hide" : "remote.settings.diagnostics.show")}</span>
      </button>
      {open.value ? (
        <div id="settings-diagnostics">
          <div class="settings-note">{t("remote.settings.diagnostics.note")}</div>
          <pre class="settings-diagnostics" aria-busy={loading.value}>{text.value ?? ""}</pre>
          <div class="settings-diagnostics-actions">
            <button class="secondary-button" type="button" disabled={loading.value} onClick={() => void refresh()}>
              {t("remote.settings.diagnostics.refresh")}
            </button>
            <button class="secondary-button" type="button" disabled={!text.value} onClick={() => text.value && copy(text.value)}>
              {copied ? t("hud.report.copied") : t("remote.settings.diagnostics.copy")}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
