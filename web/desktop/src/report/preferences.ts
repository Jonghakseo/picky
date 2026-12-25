/** The reader's zoom and outline, one choice for every report (`fontScales.markdownReport` and `reportViewerOutlinePresented` of settings.json). */
import { computed, signal, type ReadonlySignal } from "@preact/signals";
import type { ReportPreferences } from "@ui/hud-panels/components/ReportViewer";
import { REPORT_ZOOM } from "@ui/hud-panels/model/report";
import type { SettingsState } from "../../../client-core/src/page/protocol";
import type { PageSource } from "../page/source";

const DEFAULTS: ReportPreferences = { zoom: 1, showsOutline: false };

export function readPreferences(settings: SettingsState | undefined): ReportPreferences {
  const { fontScales, reportViewerOutlinePresented } = settings?.app?.values ?? {};
  const zoom = (fontScales as { markdownReport?: unknown } | undefined)?.markdownReport;
  return {
    zoom: typeof zoom === "number" && Number.isFinite(zoom) ? Math.min(REPORT_ZOOM.maximum, Math.max(REPORT_ZOOM.minimum, zoom)) : DEFAULTS.zoom,
    showsOutline: reportViewerOutlinePresented === true,
  };
}

export interface PreferenceStore {
  value: ReadonlySignal<ReportPreferences>;
  set(next: ReportPreferences): void;
}

/** What was chosen here shows at once, until the settings say it as well; where nothing stores it, for as long as the page is open. */
export function preferenceStore(source: PageSource, settings: ReadonlySignal<SettingsState | undefined>): PreferenceStore {
  const chosen = signal<ReportPreferences | undefined>(undefined);
  let sent = 0;
  const value = computed(() => chosen.value ?? readPreferences(settings.value));
  return {
    value,
    set(next) {
      const before = value.peek();
      // At a limit of the zoom the same choice comes again.
      if (next.zoom === before.zoom && next.showsOutline === before.showsOutline) return;
      chosen.value = next;
      const order = (sent += 1);
      void source.command("settings.change", { changes: [
        ...(next.zoom === before.zoom ? [] : [{ path: ["fontScales", "markdownReport"], value: next.zoom }]),
        ...(next.showsOutline === before.showsOutline ? [] : [{ path: ["reportViewerOutlinePresented"], value: next.showsOutline }]),
      ] }).then((outcome) => { if (outcome.ok && order === sent) chosen.value = undefined; });
    },
  };
}
